import httpx
import pytest

from app.services import translation_service
from app.services.translation_service import (
    TranslationConfigurationError,
    TranslationProviderError,
    mock_translate,
    translate_lines,
)


def test_mock_translate_prefixes_target():
    assert mock_translate("こんにちは", "ja", "en").startswith("[EN]")


def test_translate_lines_mock():
    lines, provider, warnings = translate_lines(
        [{"region_id": "ocr_000", "text": "テスト"}],
        "ja",
        "en",
        provider="mock",
    )
    assert provider == "mock"
    assert lines[0]["translated_text"]
    assert warnings == []


def test_translate_lines_uses_groq_chat_completions(monkeypatch):
    requests = []

    class FakeResponse:
        def raise_for_status(self):
            pass

        def json(self):
            return {"choices": [{"message": {"content": "1. Hello"}}]}

    class FakeClient:
        def __init__(self, timeout):
            assert timeout == 90.0

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def post(self, url, headers, json):
            requests.append({"url": url, "headers": headers, "json": json})
            return FakeResponse()

    monkeypatch.setattr(translation_service, "GROQ_API_KEY", "test-key")
    monkeypatch.setattr(translation_service, "GROQ_BASE_URL", "https://groq.test/v1")
    monkeypatch.setattr(translation_service, "GROQ_MODEL", "test-model")
    monkeypatch.setattr(translation_service.httpx, "Client", FakeClient)

    lines, provider, warnings = translate_lines(
        [{"region_id": "ocr_000", "text": "こんにちは"}],
        "ja",
        "en",
        provider="groq",
    )

    assert provider == "groq"
    assert lines[0]["translated_text"] == "Hello"
    assert warnings == []
    assert requests[0]["url"] == "https://groq.test/v1/chat/completions"
    assert requests[0]["headers"]["Authorization"] == "Bearer test-key"
    assert requests[0]["json"]["model"] == "test-model"


def test_groq_requires_api_key(monkeypatch):
    monkeypatch.setattr(translation_service, "GROQ_API_KEY", "")

    with pytest.raises(TranslationConfigurationError, match="GROQ_API_KEY"):
        translate_lines(
            [{"region_id": "ocr_000", "text": "こんにちは"}],
            "ja",
            "en",
            provider="groq",
        )


def test_groq_provider_errors_do_not_fall_back_to_mock(monkeypatch):
    class FakeClient:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def post(self, *_args, **_kwargs):
            raise RuntimeError("request failed")

    monkeypatch.setattr(translation_service, "GROQ_API_KEY", "test-key")
    monkeypatch.setattr(translation_service.httpx, "Client", FakeClient)

    with pytest.raises(TranslationProviderError, match="Groq translation failed"):
        translate_lines(
            [{"region_id": "ocr_000", "text": "こんにちは"}],
            "ja",
            "en",
            provider="groq",
        )


def test_groq_http_errors_include_safe_provider_detail(monkeypatch):
    response = httpx.Response(
        404,
        json={"error": {"message": "model not found", "code": "model_not_found"}},
        request=httpx.Request("POST", "https://groq.test/v1/chat/completions"),
    )

    class FakeClient:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def post(self, *_args, **_kwargs):
            return response

    monkeypatch.setattr(translation_service, "GROQ_API_KEY", "test-key")
    monkeypatch.setattr(translation_service.httpx, "Client", FakeClient)

    with pytest.raises(TranslationProviderError, match="model not found"):
        translate_lines(
            [{"region_id": "ocr_000", "text": "こんにちは"}],
            "ja",
            "en",
            provider="groq",
        )


# --- Deep Translator (baseline Google provider) -------------------------------

class _FakeGoogleTranslator:
    """Records calls; class-level knobs drive failure/retry scenarios."""

    calls: list[dict] = []
    fail_texts: set[str] = set()
    flaky: dict[str, int] = {}
    delay: float = 0.0

    def __init__(self, source, target):
        self.source = source
        self.target = target

    def translate(self, text):
        type(self).calls.append({"source": self.source, "target": self.target, "text": text})
        if type(self).delay:
            # Event.wait (not time.sleep, which the fixture monkeypatches).
            import threading

            threading.Event().wait(type(self).delay)
        remaining = type(self).flaky.get(text, 0)
        if remaining > 0:
            type(self).flaky[text] = remaining - 1
            raise RuntimeError("temporary failure")
        if text in type(self).fail_texts:
            raise RuntimeError("429 Too Many Requests")
        return f"<{self.target}:{text}>"


@pytest.fixture()
def fake_google(monkeypatch):
    _FakeGoogleTranslator.calls = []
    _FakeGoogleTranslator.fail_texts = set()
    _FakeGoogleTranslator.flaky = {}
    _FakeGoogleTranslator.delay = 0.0
    monkeypatch.setattr(translation_service, "_make_google_translator", _FakeGoogleTranslator)
    monkeypatch.setattr(translation_service, "DEEP_TRANSLATOR_TIMEOUT_SECONDS", 5.0)
    monkeypatch.setattr(translation_service, "DEEP_TRANSLATOR_RETRIES", 0)
    monkeypatch.setattr(translation_service.time, "sleep", lambda *_: None)
    return _FakeGoogleTranslator


def test_deep_translator_multiple_regions_preserve_order_and_ids(fake_google):
    lines, provider, warnings = translate_lines(
        [
            {"region_id": "r2", "text": "二番目"},
            {"region_id": "r1", "text": "一番目"},
        ],
        "ja", "en", provider="deep_translator",
    )
    assert provider == "deep_translator"
    assert [line["region_id"] for line in lines] == ["r2", "r1"]
    assert lines[0]["translated_text"] == "<en:二番目>"
    assert lines[0]["status"] == "ok"
    assert lines[0]["target_lang"] == "en"
    assert lines[0]["source_text"] == "二番目"
    assert warnings == []


def test_deep_translator_alias_and_language_codes(fake_google):
    for src in ("ko", "zh"):
        lines, provider, _ = translate_lines(
            [{"region_id": "r", "text": "こんにちは"}], src, "en", provider="google",
        )
        assert provider == "deep_translator"
        assert lines[0]["status"] == "ok"
    sources = {c["source"] for c in fake_google.calls}
    assert "ko" in sources
    assert "zh-CN" in sources  # Google code for Chinese


def test_deep_translator_auto_source(fake_google):
    translate_lines([{"region_id": "r", "text": "hello"}], "auto", "en", provider="deep-translator")
    assert fake_google.calls[-1]["source"] == "auto"


def test_deep_translator_empty_text_skips_call(fake_google):
    lines, _, _ = translate_lines(
        [{"region_id": "r0", "text": ""}, {"region_id": "r1", "text": "  "}],
        "ja", "en", provider="deep_translator",
    )
    assert [line["status"] for line in lines] == ["empty", "empty"]
    assert [line["translated_text"] for line in lines] == ["", "  "]
    assert fake_google.calls == []


def test_deep_translator_long_text_is_chunked(fake_google, monkeypatch):
    monkeypatch.setattr(translation_service, "DEEP_TRANSLATOR_MAX_CHARS", 10)
    long_text = "これは長いセリフです。これは二番目の文です。"
    lines, _, _ = translate_lines(
        [{"region_id": "r", "text": long_text}], "ja", "en", provider="deep_translator",
    )
    assert lines[0]["status"] == "ok"
    assert len(fake_google.calls) >= 2
    assert all(len(c["text"]) <= 10 for c in fake_google.calls)


def test_deep_translator_region_failure_keeps_original_and_continues(fake_google):
    fake_google.fail_texts = {"壊れる行"}
    lines, provider, warnings = translate_lines(
        [
            {"region_id": "ok-1", "text": "良い行"},
            {"region_id": "bad", "text": "壊れる行"},
            {"region_id": "ok-2", "text": "別の良い行"},
        ],
        "ja", "en", provider="deep_translator",
    )
    assert provider == "deep_translator"
    assert [line["status"] for line in lines] == ["ok", "failed", "ok"]
    assert lines[1]["translated_text"] == "壊れる行"  # original preserved
    assert lines[2]["translated_text"] == "<en:別の良い行>"
    assert any("kept original" in w for w in warnings)


def test_deep_translator_retries_transient_failure(fake_google, monkeypatch):
    monkeypatch.setattr(translation_service, "DEEP_TRANSLATOR_RETRIES", 2)
    fake_google.flaky = {"揺れる行": 1}
    lines, _, warnings = translate_lines(
        [{"region_id": "r", "text": "揺れる行"}], "ja", "en", provider="deep_translator",
    )
    assert lines[0]["status"] == "ok"
    assert len(fake_google.calls) == 2  # preflight does not translate
    assert warnings == []


def test_deep_translator_timeout_marks_region_failed(fake_google, monkeypatch):
    monkeypatch.setattr(translation_service, "DEEP_TRANSLATOR_TIMEOUT_SECONDS", 0.01)
    fake_google.delay = 0.3
    lines, _, warnings = translate_lines(
        [{"region_id": "r", "text": "遅い行"}], "ja", "en", provider="deep_translator",
    )
    assert lines[0]["status"] == "failed"
    assert lines[0]["translated_text"] == "遅い行"
    assert warnings


def test_normalized_region_carries_translation_status():
    from app.services.region_normalization import normalized_region_metadata

    meta = normalized_region_metadata(
        {
            "region_id": "r1",
            "text": "こんにちは",
            "translated_text": "こんにちは",
            "translation_status": "failed",
            "bbox": [10, 20, 100, 40],
        },
        source_language="ja",
    )
    assert meta is not None
    assert meta["translation_status"] == "failed"
    assert meta["translated_text"] == "こんにちは"
    assert meta["x"] == 10 and meta["y"] == 20  # coordinates unchanged


def test_deep_translator_missing_library_is_configuration_error(monkeypatch):
    def _missing(source, target):
        raise ImportError("No module named 'deep_translator'")

    monkeypatch.setattr(translation_service, "_make_google_translator", _missing)
    with pytest.raises(TranslationConfigurationError, match="deep-translator is not installed"):
        translate_lines(
            [{"region_id": "r", "text": "こんにちは"}], "ja", "en", provider="deep_translator",
        )
