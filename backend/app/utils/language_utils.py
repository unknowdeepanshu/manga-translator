from __future__ import annotations

PADDLE_LANG = {
    "ja": "japan",
    "jp": "japan",
    "japan": "japan",
    "japanese": "japan",
    "ko": "korean",
    "kr": "korean",
    "korean": "korean",
    "zh": "ch",
    "zh-cn": "ch",
    "zh-hans": "ch",
    "chinese": "ch",
    "ch": "ch",
    "zh-tw": "chinese_cht",
    "zh-hant": "chinese_cht",
    "en": "en",
    "english": "en",
}

SOURCE_LABELS = {
    "ja": "Japanese",
    "ko": "Korean",
    "zh": "Chinese",
    "en": "English",
}


def normalize_source_lang(lang: str | None) -> str:
    if not lang:
        return "ja"
    key = lang.strip().lower()
    if key in ("ja", "jp", "japan", "japanese"):
        return "ja"
    if key in ("ko", "kr", "korean"):
        return "ko"
    if key.startswith("zh") or key in ("ch", "chinese"):
        return "zh"
    if key in ("en", "english"):
        return "en"
    return key


def paddle_lang_code(lang: str | None) -> str:
    key = (lang or "ja").strip().lower()
    return PADDLE_LANG.get(key, PADDLE_LANG.get(normalize_source_lang(key), "japan"))


def translate_codes(source: str, target: str) -> tuple[str, str]:
    src = normalize_source_lang(source)
    tgt = (target or "en").strip().lower()
    if tgt in ("english",):
        tgt = "en"
    return src, tgt
