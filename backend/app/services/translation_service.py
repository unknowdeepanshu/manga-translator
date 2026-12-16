from __future__ import annotations

import os
import re
import time
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from typing import Any

import httpx

from app.config import (
    DEEP_TRANSLATOR_MAX_CHARS,
    DEEP_TRANSLATOR_RETRIES,
    DEEP_TRANSLATOR_TIMEOUT_SECONDS,
    LIBRETRANSLATE_API_KEY,
    LIBRETRANSLATE_URL,
    GROQ_API_KEY,
    GROQ_BASE_URL,
    GROQ_MODEL,
    OPENAI_API_KEY,
    OPENAI_BASE_URL,
    OPENAI_MODEL,
    TRANSLATE_PROVIDER,
)
from app.utils.language_utils import translate_codes

LIBRE_LANG = {"ja": "ja", "ko": "ko", "zh": "zh", "en": "en"}

# Accepted spellings for the (keyless) Deep Translator / Google provider.
DEEP_TRANSLATOR_ALIASES = {
    "deep_translator",
    "deep-translator",
    "deep translator",
    "google",
    "google_translator",
    "googletranslator",
    "google-translate",
}

_GOOGLE_LANG = {"zh": "zh-CN", "zh-tw": "zh-TW", "zh-hk": "zh-TW", "zh-hant": "zh-TW"}
_AUTO_SOURCE = {"", "auto", "unknown", "und", "detect"}


class TranslationProviderError(RuntimeError):
    pass


class TranslationConfigurationError(TranslationProviderError):
    pass


def apply_glossary(text: str, glossary: list[dict[str, str]]) -> str:
    out = text
    for item in glossary:
        src, tgt = item.get("source"), item.get("target")
        if src and tgt:
            out = out.replace(src, tgt)
    return out


def mock_translate(text: str, source: str, target: str) -> str:
    if not text.strip():
        return text
    if source == "en" and target == "en":
        return text
    compact = re.sub(r"\s+", " ", text).strip()
    return f"[{target.upper()}] {compact}"


def translate_lines(
    lines: list[dict[str, Any]],
    source_lang: str,
    target_lang: str,
    provider: str | None = None,
    glossary: list[dict[str, str]] | None = None,
    context: str | None = None,
) -> tuple[list[dict[str, Any]], str, list[str]]:
    src, tgt = translate_codes(source_lang, target_lang)
    chosen = (provider or TRANSLATE_PROVIDER or "mock").strip().lower()
    if chosen in DEEP_TRANSLATOR_ALIASES:
        chosen = "deep_translator"
    glossary = glossary or []
    warnings: list[str] = []
    out: list[dict[str, Any]] = []

    if chosen == "libre" and not LIBRETRANSLATE_URL:
        warnings.append("LIBRETRANSLATE_URL is not set. Using mock provider.")
        chosen = "mock"
    if chosen in ("openai", "llm") and not OPENAI_API_KEY:
        warnings.append("OPENAI_API_KEY is not set. Using mock provider.")
        chosen = "mock"
    if chosen == "groq" and not GROQ_API_KEY:
        raise TranslationConfigurationError(
            "GROQ_API_KEY is not set. Add it to backend/.env and restart the backend."
        )

    batch_texts = [apply_glossary(item.get("text") or item.get("source_text") or "", glossary) for item in lines]
    statuses: list[str] | None = None

    if chosen == "libre":
        translated = _libre_batch(batch_texts, src, tgt, warnings)
    elif chosen == "groq":
        translated = _chat_completion_batch(
            batch_texts,
            src,
            tgt,
            context,
            glossary,
            provider="Groq",
            api_key=GROQ_API_KEY,
            base_url=GROQ_BASE_URL,
            model=GROQ_MODEL,
            warnings=warnings,
            fallback_to_mock=False,
        )
    elif chosen in ("openai", "llm"):
        translated = _openai_batch(batch_texts, src, tgt, context, glossary, warnings)
    elif chosen == "deep_translator":
        # Baseline per-region provider: failures keep the original text and
        # are reported per region instead of failing the whole batch/job.
        translated, statuses = _deep_translator_batch(batch_texts, src, tgt, warnings)
    else:
        translated = [mock_translate(t, src, tgt) for t in batch_texts]
        chosen = "mock"

    if statuses is None:
        statuses = ["empty" if not t.strip() else "ok" for t in batch_texts]

    for item, src_text, dst, status in zip(lines, batch_texts, translated, statuses):
        out.append(
            {
                "region_id": item["region_id"],
                "source_text": item.get("text") or item.get("source_text") or "",
                "translated_text": dst,
                "provider": chosen,
                "status": status,
                "target_lang": tgt,
                "edited": False,
            }
        )
    return out, chosen, warnings


def _libre_batch(texts: list[str], src: str, tgt: str, warnings: list[str]) -> list[str]:
    results: list[str] = []
    headers = {}
    if LIBRETRANSLATE_API_KEY:
        headers["Authorization"] = f"Bearer {LIBRETRANSLATE_API_KEY}"
    try:
        with httpx.Client(timeout=60.0) as client:
            for text in texts:
                if not text:
                    results.append("")
                    continue
                resp = client.post(
                    f"{LIBRETRANSLATE_URL}/translate",
                    json={"q": text, "source": LIBRE_LANG.get(src, src), "target": LIBRE_LANG.get(tgt, tgt), "format": "text"},
                    headers=headers,
                )
                resp.raise_for_status()
                results.append(resp.json().get("translatedText", text))
    except Exception as exc:  # noqa: BLE001
        warnings.append(f"LibreTranslate failed ({exc}); falling back to mock.")
        return [mock_translate(t, src, tgt) for t in texts]
    return results


def _google_lang_code(code: str) -> str:
    key = (code or "").strip().lower()
    return _GOOGLE_LANG.get(key, code)


def _make_google_translator(source: str, target: str):
    """Factory seam for tests; the real translator is built per attempt
    because a timed-out attempt may still be holding its instance."""
    from deep_translator import GoogleTranslator

    return GoogleTranslator(source=source, target=target)


def _is_rate_limit_error(exc: BaseException) -> bool:
    message = str(exc).lower()
    return (
        exc.__class__.__name__ == "TooManyRequests"
        or "429" in message
        or "too many requests" in message
        or "rate limit" in message
    )


def _deep_translate_chunk(text: str, source: str, target: str) -> str:
    """One attempt, time-boxed: GoogleTranslator's transport takes no
    timeout, so run it on a single worker and abandon it on expiry."""
    translator = _make_google_translator(source, target)
    executor = ThreadPoolExecutor(max_workers=1)
    future = executor.submit(translator.translate, text)
    try:
        return future.result(timeout=DEEP_TRANSLATOR_TIMEOUT_SECONDS)
    finally:
        executor.shutdown(wait=False, cancel_futures=True)


def _deep_translate_with_retries(text: str, source: str, target: str) -> str:
    last_exc: BaseException | None = None
    for attempt in range(DEEP_TRANSLATOR_RETRIES + 1):
        try:
            return _deep_translate_chunk(text, source, target)
        except Exception as exc:  # noqa: BLE001 - retried, then reported per region
            last_exc = exc
            if attempt < DEEP_TRANSLATOR_RETRIES:
                backoff = min(8.0, 0.5 * (2 ** attempt))
                if _is_rate_limit_error(exc):
                    backoff *= 2
                time.sleep(backoff)
    assert last_exc is not None
    raise last_exc


_SENTENCE_SPLIT = re.compile(r"\n+|(?<=[.!?。！？])\s+|(?<=[。！？])")


def _split_text_for_translation(text: str, max_chars: int) -> list[str]:
    """Split long dialogue on sentence/paragraph boundaries (hard-splitting
    only single over-long units) so no request exceeds the provider limit.
    Region-internal line breaks are preserved by the unit boundaries."""
    if len(text) <= max_chars:
        return [text]
    units: list[str] = []
    for unit in _SENTENCE_SPLIT.split(text):
        if not unit:
            continue
        while len(unit) > max_chars:
            units.append(unit[:max_chars])
            unit = unit[max_chars:]
        units.append(unit)
    chunks: list[str] = []
    current = ""
    for unit in units:
        candidate = unit if not current else current + unit
        if len(candidate) <= max_chars:
            current = candidate
        else:
            chunks.append(current)
            current = unit
    if current:
        chunks.append(current)
    return chunks or [text[:max_chars]]


def _deep_translator_batch(
    texts: list[str], src: str, tgt: str, warnings: list[str]
) -> tuple[list[str], list[str]]:
    """Translate region by region, in reading order, without merging
    bubbles. This is a baseline (non-context-aware) provider: each region
    keeps its own status and its original text when translation fails."""
    google_src = "auto" if src.strip().lower() in _AUTO_SOURCE else _google_lang_code(src)
    google_tgt = _google_lang_code(tgt)
    try:
        _make_google_translator(google_src, google_tgt)
    except ImportError as exc:
        raise TranslationConfigurationError(
            "deep-translator is not installed. Run: pip install deep-translator"
        ) from exc
    except Exception:  # noqa: BLE001 - invalid language etc. surfaces per region below
        pass

    same_language = google_src != "auto" and google_src.lower() == google_tgt.lower()
    results: list[str] = []
    statuses: list[str] = []
    failures = 0
    for index, text in enumerate(texts):
        if not text.strip():
            results.append(text)
            statuses.append("empty")
            continue
        if same_language:
            results.append(text)
            statuses.append("ok")
            continue
        try:
            parts = [
                _deep_translate_with_retries(chunk, google_src, google_tgt)
                for chunk in _split_text_for_translation(text, DEEP_TRANSLATOR_MAX_CHARS)
            ]
            joined = " ".join(part.strip() for part in parts if part and part.strip())
            results.append(joined or text)
            statuses.append("ok")
        except Exception as exc:  # noqa: BLE001 - one region must not fail the job
            failures += 1
            results.append(text)
            statuses.append("failed")
            if failures <= 5:
                warnings.append(
                    f"Deep Translator failed for region {index + 1} ({exc}); kept original text."
                )
    if failures > 5:
        warnings.append(
            f"Deep Translator failed for {failures} region(s); original text was kept for those regions."
        )
    return results, statuses


def _openai_batch(
    texts: list[str],
    src: str,
    tgt: str,
    context: str | None,
    glossary: list[dict[str, str]],
    warnings: list[str],
) -> list[str]:
    return _chat_completion_batch(
        texts,
        src,
        tgt,
        context,
        glossary,
        provider="OpenAI-compatible",
        api_key=OPENAI_API_KEY,
        base_url=OPENAI_BASE_URL,
        model=OPENAI_MODEL,
        warnings=warnings,
        fallback_to_mock=True,
    )



def _chat_completion_batch(
    texts: list[str],
    src: str,
    tgt: str,
    context: str | None,
    glossary: list[dict[str, str]],
    provider: str,
    api_key: str,
    base_url: str,
    model: str,
    warnings: list[str],
    fallback_to_mock: bool,
) -> list[str]:

    names = ", ".join(
        f"{g['source']} => {g['target']}"
        for g in glossary
        if g.get("source") and g.get("target")
    )

    # Automatic source-language detection
    if src.lower() in ("auto", "unknown", "und", "detect"):
        source_instruction = (
            "Automatically identify the source language from the complete "
            "dialogue batch. Do not assume a particular language."
        )
    else:
        source_instruction = f"The source language is {src}."

    prompt = f"""
You are a professional manga and manhwa translator.

YOUR TASK:
Translate the supplied dialogue into natural, fluent {tgt}.

LANGUAGE:
{source_instruction}
Target language: {tgt}.

IMPORTANT TRANSLATION RULES:

1. TRANSLATE MEANING, NOT INDIVIDUAL WORDS
- Understand the complete sentence before translating.
- Avoid literal dictionary translations when they produce unnatural meaning.
- Consider grammar, expressions and the intended meaning.
- Use natural dialogue that sounds like a real conversation.

2. UNDERSTAND THE CONTEXT
- Read all supplied dialogue together.
- Consider how different speech bubbles relate to each other.
- Use previous dialogue and story information when provided.
- Consider character relationships and the situation.
- Understand emotions, sarcasm, jokes and implied meanings.
- Use visual or scene information only if it is explicitly provided.

3. CHARACTER CONSISTENCY
- Preserve established character names.
- Keep character names consistent throughout the dialogue.
- Preserve established relationships and terminology.
- Maintain each character's speaking style when known.
- Never invent a character's name, identity, gender or relationship.

4. AMBIGUOUS WORDS
- Check the complete sentence before choosing a translation.
- Do not blindly select the first dictionary meaning.
- Use the supplied story context to resolve ambiguous expressions.
- If the meaning is uncertain, choose a conservative natural translation.
- Never invent missing story information.

5. MANGA DIALOGUE STYLE
- Preserve the original emotional tone.
- Keep dialogue concise and natural.
- Maintain honorifics when they are meaningful.
- Avoid unnecessary explanations.
- Make translations suitable for fitting inside speech bubbles.

6. STRICT OUTPUT RULES
- Return exactly one translation for each numbered input.
- Preserve the original order and numbering.
- Never merge separate speech bubbles.
- Never skip a dialogue.
- Do not include explanations or translation notes.
- Do not include the original dialogue in your output.
- Return only numbered translated lines.

GLOSSARY:
{names if names else "No established glossary provided."}

STORY AND CHARACTER CONTEXT:
{context if context else "No previous story context is available. Use only the supplied dialogue and do not assume missing information."}
"""

    numbered = "\n".join(
        f"{i + 1}. {text}"
        for i, text in enumerate(texts)
    )

    if not texts:
        return []

    try:
        with httpx.Client(timeout=90.0) as client:
            resp = client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}"
                },
                json={
                    "model": model,
                    "messages": [
                        {
                            "role": "system",
                            "content": prompt
                        },
                        {
                            "role": "user",
                            "content": numbered
                        },
                    ],
                    "temperature": 0.2,
                },
            )

            try:
                resp.raise_for_status()
            except httpx.HTTPStatusError as exc:
                detail = _provider_error_detail(
                    exc.response,
                    api_key
                )
                raise RuntimeError(
                    f"HTTP {exc.response.status_code}: {detail}"
                ) from exc

            content = resp.json()["choices"][0]["message"]["content"]

        parsed = _parse_numbered(content, len(texts))

        return parsed

    except Exception as exc:  # noqa: BLE001
        message = f"{provider} translation failed: {exc}"

        if not fallback_to_mock:
            raise TranslationProviderError(message) from exc

        warnings.append(
            f"{message}; falling back to mock."
        )

        return [
            mock_translate(text, src, tgt)
            for text in texts
        ]


def _provider_error_detail(response: httpx.Response, api_key: str) -> str:
    try:
        payload = response.json()
    except ValueError:
        return "The provider returned an error without a JSON detail."

    error = payload.get("error") if isinstance(payload, dict) else None
    if isinstance(error, dict):
        detail = error.get("message") or error.get("code") or "Provider request rejected."
    elif isinstance(error, str):
        detail = error
    else:
        detail = "Provider request rejected."
    return str(detail).replace(api_key, "[redacted]")[:500]


def _parse_numbered(content: str, n: int) -> list[str]:
    """Parse a numbered translation response without truncating long entries.

    A single speech bubble may contain several wrapped lines.  The previous
    parser treated every non-empty line as a separate translation and then cut
    the list at ``n``, which silently dropped text.  Here, continuation lines
    are joined back into their numbered block.
    """

    if n <= 0:
        return []
    items: list[dict[str, object]] = []
    current: dict[str, object] | None = None
    numbered_pattern = re.compile(r"^\s*(\d+)\s*[\).:\-]\s*(.*)$")
    for raw_line in content.splitlines():
        line = raw_line.strip()
        if not line:
            if current is not None:
                lines = current["lines"]
                if isinstance(lines, list):
                    lines.append("")
            continue
        match = numbered_pattern.match(raw_line)
        if match:
            current = {"number": int(match.group(1)), "lines": [match.group(2)]}
            items.append(current)
        elif current is None:
            current = {"number": len(items) + 1, "lines": [line]}
            items.append(current)
        else:
            lines = current["lines"]
            if isinstance(lines, list):
                lines.append(line)

    def text_of(item: dict[str, object]) -> str:
        lines = item.get("lines")
        if not isinstance(lines, list):
            return ""
        return "\n".join(str(line) for line in lines).strip()

    if not items:
        return [""] * n

    if len(items) == 1 and n > 1:
        # The provider ignored numbering. Keep the old line-oriented fallback,
        # but only after trying to use the single block as the first answer.
        lines = [line.strip() for line in content.splitlines() if line.strip()]
        if len(lines) >= n:
            return lines[:n]

    by_number = {int(item["number"]): text_of(item) for item in items}
    if all(index in by_number for index in range(1, n + 1)):
        return [by_number[index] for index in range(1, n + 1)]

    texts = [text_of(item) for item in items]
    if len(texts) < n:
        texts += [""] * (n - len(texts))
    return texts[:n]
