"""Authenticated HTTP endpoints for the notebook copilot.

The only network dependency is the DeepSeek (OpenAI-compatible) chat
completions endpoint. Responses are streamed through to the browser as
server-sent events; the API key never leaves the Jupyter Server.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from typing import Any, Iterable, Optional

import httpx
import tornado.web
from jupyter_server.base.handlers import APIHandler
from jupyter_server.utils import url_path_join

from . import config as dsh_config
from ._version import __version__

LOGGER = logging.getLogger(__name__)
MAX_BODY_BYTES = 4 * 1024 * 1024
MAX_MESSAGES = 200
MAX_TOOLS = 40
MAX_TOTAL_TEXT = 2 * 1024 * 1024
VALID_EFFORTS = {"minimal", "low", "medium", "high", "max"}
MODEL_CACHE_TTL_SECONDS = 300
_MODEL_CACHE: dict[str, Any] = {"signature": None, "expires": 0.0, "payload": None}


class ConfigHandler(APIHandler):
    """Expose non-secret server configuration to the frontend."""

    @tornado.web.authenticated
    def get(self) -> None:
        data = dsh_config.public_config_dict()
        data["extension_version"] = __version__
        self.set_header("Cache-Control", "no-store")
        self.finish(json.dumps(data))


class HealthHandler(APIHandler):
    @tornado.web.authenticated
    def get(self) -> None:
        self.finish(json.dumps({"ok": True, "version": __version__}))


class ModelsHandler(APIHandler):
    """Expose the provider's model catalog and reasoning-effort metadata."""

    @tornado.web.authenticated
    async def get(self) -> None:
        payload = await _model_catalog()
        self.set_header("Cache-Control", "no-store")
        self.finish(json.dumps(payload, ensure_ascii=False))


class ChatHandler(APIHandler):
    """Stream an OpenAI-compatible chat completion without leaking the key."""

    _upstream: Optional[httpx.Response] = None
    _client_disconnected = False

    def on_connection_close(self) -> None:
        self._client_disconnected = True
        super().on_connection_close()

    @tornado.web.authenticated
    async def post(self) -> None:
        if len(self.request.body or b"") > MAX_BODY_BYTES:
            self.set_status(413)
            self.finish(json.dumps({"error": "请求内容过大（上限 4 MB）。"}))
            return

        try:
            payload = self.get_json_body()
            request_body = self._build_upstream_body(payload)
        except ValueError as exc:
            self.set_status(400)
            self.finish(json.dumps({"error": str(exc)}))
            return

        api_key, source = dsh_config.resolve_api_key()
        if not api_key:
            self.set_status(503)
            self.finish(
                json.dumps(
                    {
                        "error": "未配置 DeepSeek API Key。",
                        "hint": "在启动 JupyterLab 的环境中设置 DEEPSEEK_API_KEY，"
                        "或先登录 DeepSeek Harness，使 ~/.dsh/.credentials.yaml 中存在该 key。",
                    }
                )
            )
            return

        url = dsh_config.completion_url()
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "User-Agent": f"dsh-jupyterlab/{__version__}",
        }
        timeout = httpx.Timeout(connect=20.0, read=600.0, write=60.0, pool=60.0)

        self.set_header("Content-Type", "text/event-stream; charset=utf-8")
        self.set_header("Cache-Control", "no-cache, no-transform")
        self.set_header("X-Accel-Buffering", "no")
        self.set_header("Connection", "keep-alive")

        try:
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
                async with client.stream(
                    "POST", url, headers=headers, json=request_body
                ) as upstream:
                    self._upstream = upstream
                    if upstream.status_code >= 400:
                        body = await upstream.aread()
                        message = _upstream_error_message(body, upstream.status_code)
                        LOGGER.warning(
                            "DeepSeek API returned %s (%s credentials): %s",
                            upstream.status_code,
                            source,
                            message,
                        )
                        # The response headers are already committed to SSE;
                        # signal a typed error that the client can render.
                        self.write(_sse({"dsh_error": {"message": message}}))
                        await self.flush()
                        return

                    async for chunk in upstream.aiter_bytes():
                        if self._client_disconnected:
                            break
                        if chunk:
                            self.write(chunk)
                            await self.flush()
        except httpx.HTTPError as exc:
            LOGGER.warning("DeepSeek proxy request failed: %s", exc)
            if not self._client_disconnected:
                try:
                    self.write(
                        _sse(
                            {
                                "dsh_error": {
                                    "message": f"无法连接 DeepSeek API：{exc.__class__.__name__}。"
                                    "请检查网络、DEEPSEEK_API_BASE 或代理设置。"
                                }
                            }
                        )
                    )
                    await self.flush()
                except (ConnectionError, tornado.web.HTTPError):
                    pass
        except Exception as exc:  # pragma: no cover - defensive boundary
            LOGGER.exception("Unexpected error in DeepSeek proxy")
            if not self._client_disconnected:
                try:
                    self.write(_sse({"dsh_error": {"message": f"代理异常：{exc}"}}))
                    await self.flush()
                except (ConnectionError, tornado.web.HTTPError):
                    pass
        finally:
            self._upstream = None
            if not self._client_disconnected:
                try:
                    self.finish()
                except Exception:
                    pass

    def _build_upstream_body(self, payload: Any) -> dict:
        if not isinstance(payload, dict):
            raise ValueError("请求体必须是 JSON 对象。")

        messages = payload.get("messages")
        if not isinstance(messages, list) or not messages:
            raise ValueError("messages 必须是非空数组。")
        if len(messages) > MAX_MESSAGES:
            raise ValueError(f"messages 数量超过上限 {MAX_MESSAGES}。")

        clean_messages = []
        text_total = 0
        for raw in messages:
            message = _clean_message(raw)
            text_total += len(message.get("content") or "")
            text_total += sum(
                len(str(part.get("function", {}).get("arguments", "")))
                for part in message.get("tool_calls") or []
            )
            clean_messages.append(message)
        if text_total > MAX_TOTAL_TEXT:
            raise ValueError("对话上下文超过 2 MB，请开始新对话。")

        tools = payload.get("tools")
        if tools is not None:
            if not isinstance(tools, list) or len(tools) > MAX_TOOLS:
                raise ValueError(f"tools 必须是最多 {MAX_TOOLS} 项的数组。")
            for tool in tools:
                if (
                    not isinstance(tool, dict)
                    or tool.get("type") != "function"
                    or not isinstance(tool.get("function"), dict)
                    or not isinstance(tool["function"].get("name"), str)
                ):
                    raise ValueError("tools 中包含无效的 function 定义。")
        else:
            tools = []

        model = payload.get("model") or dsh_config.model_name()
        if not isinstance(model, str) or not 0 < len(model) <= 160:
            raise ValueError("model 必须是最多 160 个字符的字符串。")
        if not all(ch.isalnum() or ch in "._:/-" for ch in model):
            raise ValueError("model 包含不支持的字符。")

        effort = payload.get("reasoning_effort")
        if effort is not None:
            if not isinstance(effort, str) or effort not in VALID_EFFORTS:
                raise ValueError(
                    "reasoning_effort 必须是 minimal、low、medium、high 或 max 之一。"
                )

        body: dict[str, Any] = {
            "model": model,
            "messages": clean_messages,
            "stream": True,
            "stream_options": {"include_usage": True},
            "temperature": dsh_config.temperature(),
            "max_tokens": dsh_config.max_tokens(),
        }
        if effort:
            body["reasoning_effort"] = effort
        if tools:
            body["tools"] = tools
            body["tool_choice"] = "auto"
        return body


def _clean_message(raw: Any) -> dict:
    if not isinstance(raw, dict):
        raise ValueError("messages 中每一项都必须是对象。")
    role = raw.get("role")
    if role not in {"system", "user", "assistant", "tool"}:
        raise ValueError(f"不支持的消息角色：{role!r}。")

    content = raw.get("content", "")
    if content is None:
        content = ""
    if not isinstance(content, str):
        raise ValueError("消息 content 必须是字符串。")

    message: dict[str, Any] = {"role": role, "content": content}
    if role == "tool":
        call_id = raw.get("tool_call_id")
        if not isinstance(call_id, str) or not call_id:
            raise ValueError("tool 消息需要 tool_call_id。")
        message["tool_call_id"] = call_id
        return message

    if role == "assistant":
        tool_calls = raw.get("tool_calls")
        if tool_calls:
            if not isinstance(tool_calls, list):
                raise ValueError("assistant.tool_calls 必须是数组。")
            cleaned_calls = []
            for call in tool_calls:
                if not isinstance(call, dict):
                    raise ValueError("无效的 tool_call。")
                function = call.get("function")
                if not isinstance(function, dict) or not isinstance(
                    function.get("name"), str
                ):
                    raise ValueError("无效的 tool_call.function。")
                arguments = function.get("arguments", "{}")
                if not isinstance(arguments, str):
                    arguments = json.dumps(arguments, ensure_ascii=False)
                cleaned_calls.append(
                    {
                        "id": str(call.get("id") or ""),
                        "type": "function",
                        "function": {"name": function["name"], "arguments": arguments},
                    }
                )
            message["tool_calls"] = cleaned_calls
            if not content:
                message["content"] = None
    return message


def _upstream_error_message(body: bytes, status: int) -> str:
    try:
        parsed = json.loads(body.decode("utf-8", "replace"))
        error = parsed.get("error", parsed)
        if isinstance(error, dict):
            detail = error.get("message") or error.get("type")
        else:
            detail = str(error)
        if detail:
            return f"DeepSeek API 返回 {status}：{detail}"
    except (ValueError, AttributeError):
        pass
    text = body.decode("utf-8", "replace").strip()
    if text:
        return f"DeepSeek API 返回 {status}：{text[:400]}"
    return f"DeepSeek API 返回 {status}。"


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


async def _model_catalog() -> dict[str, Any]:
    """Fetch and normalize the provider model list with a short-lived cache."""
    default_model = dsh_config.model_name()
    fallback = {
        "models": [
            {
                "id": default_model,
                "label": default_model,
                "supports_effort": False,
                "effort_levels": [],
                "default_effort": None,
            }
        ],
        "default_model": default_model,
        "catalog_available": False,
        "provider": "deepseek",
        "fetched_at": None,
        "error": None,
    }
    key, _source = dsh_config.resolve_api_key()
    if not key:
        fallback["error"] = "未配置 API Key，无法读取模型目录。"
        return fallback

    signature = hashlib.sha256(
        f"{dsh_config.api_base_url()}|{key[-8:]}".encode("utf-8")
    ).hexdigest()[:16]
    now = time.time()
    cached = _MODEL_CACHE.get("payload")
    if (
        cached is not None
        and _MODEL_CACHE.get("signature") == signature
        and now < float(_MODEL_CACHE.get("expires") or 0)
    ):
        return cached

    headers = {
        "Authorization": f"Bearer {key}",
        "Accept": "application/json",
        "User-Agent": "dsh-jupyterlab",
    }
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=20.0, write=10.0, pool=10.0)
        ) as client:
            response = await client.get(dsh_config.models_url(), headers=headers)
            response.raise_for_status()
            raw = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        LOGGER.info("Could not load DeepSeek model catalog: %s", exc)
        fallback["error"] = "模型目录暂时不可用，已使用默认模型。"
        return fallback

    entries = raw.get("data") if isinstance(raw, dict) else None
    models = []
    if isinstance(entries, list):
        for entry in entries:
            if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
                continue
            model_id = entry["id"]
            effort = entry.get("effort") if isinstance(entry.get("effort"), dict) else {}
            levels = [
                level
                for level in effort.get("supported_levels", [])
                if isinstance(level, str) and level in VALID_EFFORTS
            ] if isinstance(effort.get("supported_levels"), list) else []
            default_effort = effort.get("default_level")
            if default_effort not in levels:
                default_effort = levels[0] if levels else None
            models.append(
                {
                    "id": model_id,
                    "label": entry.get("name") or model_id,
                    "supports_effort": bool(levels),
                    "effort_levels": levels,
                    "default_effort": default_effort,
                }
            )
    if not models:
        fallback["error"] = "模型目录为空，已使用默认模型。"
        return fallback

    if default_model not in {model["id"] for model in models}:
        models.insert(
            0,
            {
                "id": default_model,
                "label": default_model,
                "supports_effort": False,
                "effort_levels": [],
                "default_effort": None,
            },
        )
    payload = {
        "models": models,
        "default_model": default_model if any(m["id"] == default_model for m in models) else models[0]["id"],
        "catalog_available": True,
        "provider": "deepseek",
        "fetched_at": int(now * 1000),
        "error": None,
    }
    _MODEL_CACHE.update(
        {"signature": signature, "expires": now + MODEL_CACHE_TTL_SECONDS, "payload": payload}
    )
    return payload


def load_handlers(server_app) -> None:
    base_url = server_app.web_app.settings.get("base_url", "/")
    handlers: Iterable[tuple[str, type]] = (
        (url_path_join(base_url, "dsh-jupyterlab", "api", "config"), ConfigHandler),
        (url_path_join(base_url, "dsh-jupyterlab", "api", "health"), HealthHandler),
        (url_path_join(base_url, "dsh-jupyterlab", "api", "models"), ModelsHandler),
        (url_path_join(base_url, "dsh-jupyterlab", "api", "chat"), ChatHandler),
    )
    server_app.web_app.add_handlers(".*$", handlers)
