from __future__ import annotations

import pytest

from dsh_jupyterlab.handlers import (
    ChatHandler,
    _clean_message,
    _upstream_error_message,
)


def test_clean_message_keeps_tool_call_and_drops_unknown_fields():
    message = _clean_message(
        {
            "role": "assistant",
            "content": "",
            "reasoning_content": "private chain of thought",
            "tool_calls": [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {"name": "read_notebook", "arguments": "{}"},
                    "extra": "drop me",
                }
            ],
            "unexpected": True,
        }
    )
    assert "unexpected" not in message
    assert "reasoning_content" not in message
    assert message["content"] is None
    assert message["tool_calls"][0]["id"] == "call-1"
    assert message["tool_calls"][0]["function"]["name"] == "read_notebook"


@pytest.mark.parametrize("role", ["developer", [], {}])
def test_clean_message_rejects_unknown_role(role):
    with pytest.raises(ValueError):
        _clean_message({"role": role, "content": "hi"})


def test_clean_tool_message_requires_call_id():
    with pytest.raises(ValueError):
        _clean_message({"role": "tool", "content": "result"})
    cleaned = _clean_message(
        {"role": "tool", "content": "result", "tool_call_id": "call-1"}
    )
    assert cleaned == {
        "role": "tool",
        "content": "result",
        "tool_call_id": "call-1",
    }


def test_clean_message_serializes_object_arguments():
    cleaned = _clean_message(
        {
            "role": "assistant",
            "content": "x",
            "tool_calls": [
                {
                    "id": "c",
                    "type": "function",
                    "function": {"name": "x", "arguments": {"a": 1}},
                }
            ],
        }
    )
    assert cleaned["tool_calls"][0]["function"]["arguments"] == '{"a": 1}'


def test_upstream_error_message_extracts_message():
    body = b'{"error":{"message":"Invalid API key","type":"authentication_error"}}'
    message = _upstream_error_message(body, 401)
    assert "401" in message
    assert "Invalid API key" in message


def test_upstream_error_message_handles_plain_text():
    message = _upstream_error_message(b"bad gateway", 502)
    assert "502" in message
    assert "bad gateway" in message


def test_build_body_forwards_model_and_effort(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_MODEL", "deepseek-flash")
    body = ChatHandler._build_upstream_body(
        {
            "messages": [{"role": "user", "content": "hi"}],
            "model": "deepseek-v4-pro",
            "reasoning_effort": "max",
        }
    )
    assert body["model"] == "deepseek-v4-pro"
    assert body["reasoning_effort"] == "max"
    assert body["stream"] is True
    assert body["stream_options"] == {"include_usage": True}


def test_build_body_rejects_unsupported_effort():
    with pytest.raises(ValueError):
        ChatHandler._build_upstream_body(
            {
                "messages": [{"role": "user", "content": "hi"}],
                "reasoning_effort": "ultra",
            }
        )


def test_build_body_rejects_unsafe_model_id():
    with pytest.raises(ValueError):
        ChatHandler._build_upstream_body(
            {
                "messages": [{"role": "user", "content": "hi"}],
                "model": "bad model",
            }
        )


@pytest.mark.asyncio
async def test_model_catalog_fallback_without_key(monkeypatch, tmp_path):
    from dsh_jupyterlab import config, handlers

    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    monkeypatch.setenv("DSH_HOME", str(tmp_path))
    monkeypatch.setenv("DSH_JUPYTERLAB_USE_DSH_CREDENTIALS", "0")
    handlers._MODEL_CACHE.update(
        {"signature": None, "expires": 0.0, "payload": None}
    )
    payload = await handlers._model_catalog()
    assert payload["catalog_available"] is False
    assert payload["default_model"] == config.model_name()
    assert payload["models"][0]["id"] == config.model_name()
    assert "API Key" in payload["error"]
