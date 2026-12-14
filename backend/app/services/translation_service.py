from __future__ import annotations

import os
import re
from typing import Any

import httpx

from app.config import (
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
    chosen = (provider or TRANSLATE_PROVIDER or "mock").lower()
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
    else:
        translated = [mock_translate(t, src, tgt) for t in batch_texts]
        chosen = "mock"

    for item, src_text, dst in zip(lines, batch_texts, translated):
        out.append(
            {
                "region_id": item["region_id"],
                "source_text": item.get("text") or item.get("source_text") or "",
                "translated_text": dst,
                "provider": chosen,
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
