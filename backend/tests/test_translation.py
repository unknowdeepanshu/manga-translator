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
