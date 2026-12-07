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
    names = ", ".join(f"{g['source']}=>{g['target']}" for g in glossary if g.get("source") and g.get("target"))
    prompt = (
        f"Translate comic dialogue from {src} to {tgt}. "
        "Keep speaker tone, honorifics when useful, and do not merge separate balloons. "
        "Return one translation per numbered line, same count and order.\n"
    )
    if names:
        prompt += f"Preserve these names: {names}\n"
    if context:
        prompt += f"Context: {context}\n"
    numbered = "\n".join(f"{i+1}. {t}" for i, t in enumerate(texts))
    try:
        with httpx.Client(timeout=90.0) as client:
            resp = client.post(
                f"{base_url.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={
                    "model": model,
                    "messages": [
                        {"role": "system", "content": prompt},
                        {"role": "user", "content": numbered},
                    ],
                    "temperature": 0.2,
                },
            )
            try:
                resp.raise_for_status()
            except httpx.HTTPStatusError as exc:
                detail = _provider_error_detail(exc.response, api_key)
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
        warnings.append(f"{message}; falling back to mock.")
        return [mock_translate(t, src, tgt) for t in texts]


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
    lines = [re.sub(r"^\s*\d+[\).\s-]+", "", ln).strip() for ln in content.splitlines() if ln.strip()]
    if len(lines) < n:
        lines += [""] * (n - len(lines))
    return lines[:n]
