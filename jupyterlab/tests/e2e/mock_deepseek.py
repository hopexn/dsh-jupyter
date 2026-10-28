"""Deterministic DeepSeek-compatible streaming server for browser E2E tests.

The mock supports three scripted conversations, all of which exercise real tool
calls from the extension:

- E2E_INSERT_RUN: insert a cell, then execute it in a second model round.
- E2E_CONFLICT: wait for the user to edit a cell manually, then try to update
  that same cell. The extension must reject the stale write.
- Anything else: answer with a short text response.

It deliberately uses only the standard library so the E2E test has no extra
service dependencies.
"""

from __future__ import annotations

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


class MockDeepSeek:
    def __init__(self, delay_seconds: float = 4.0) -> None:
        self.delay_seconds = delay_seconds
        self.requests: list[dict[str, Any]] = []
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), self._handler())
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def port(self) -> int:
        return int(self._server.server_address[1])

    @property
    def base_url(self) -> str:
        return f"http://127.0.0.1:{self.port}"

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._server.shutdown()
        self._server.server_close()

    def _handler(self):
        mock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"

            def log_message(self, fmt: str, *args: Any) -> None:
                return

            def do_GET(self) -> None:  # noqa: N802
                if self.path == "/models":
                    body = json.dumps(
                        {
                            "object": "list",
                            "data": [
                                {
                                    "id": "mock-deepseek",
                                    "name": "Mock DeepSeek",
                                    "effort": {
                                        "supported_levels": ["low", "high", "max"],
                                        "default_level": "high",
                                    },
                                },
                                {
                                    "id": "mock-pro",
                                    "name": "Mock V4 Pro",
                                    "effort": {
                                        "supported_levels": ["low", "high", "max"],
                                        "default_level": "high",
                                    },
                                },
                            ],
                        }
                    ).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                self.send_error(404)

            def do_POST(self) -> None:  # noqa: N802
                if self.path != "/chat/completions":
                    self.send_error(404)
                    return
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length) or b"{}")
                mock.requests.append(body)
                messages = body.get("messages") or []
                user_text = _last_user_text(messages)
                try:
                    if "E2E_INSERT_RUN" in user_text:
                        mock._handle_insert_run(self, messages)
                    elif "E2E_CONFLICT" in user_text:
                        mock._handle_conflict(self, messages)
                    else:
                        mock._stream(
                            self,
                            [{"content": "这是一个 E2E 文本回复。"}],
                            finish_reason="stop",
                        )
                except (BrokenPipeError, ConnectionResetError):
                    return

        return Handler

    def _handle_insert_run(self, handler: BaseHTTPRequestHandler, messages: list[dict]) -> None:
        tool_messages = _tool_messages_after_last_user(messages)
        if not tool_messages:
            self._stream(
                handler,
                [
                    {"reasoning_content": "先插入一个单元格，拿到 id 后再执行。"},
                    {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_insert_mock",
                                "type": "function",
                                "function": {
                                    "name": "insert_cell",
                                    "arguments": json.dumps(
                                        {
                                            "cell_type": "code",
                                            "source": "print('hello from mock')",
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ]
                    },
                ],
                finish_reason="tool_calls",
            )
            return

        if len(tool_messages) == 1:
            payload = _parse_tool_payload(tool_messages[0])
            cell_id = payload.get("cell_id")
            self._stream(
                handler,
                [
                    {"content": f"单元格 `{cell_id}` 已插入，现在执行它。"},
                    {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_execute_mock",
                                "type": "function",
                                "function": {
                                    "name": "execute_cell",
                                    "arguments": json.dumps(
                                        {"cell_id": cell_id}, ensure_ascii=False
                                    ),
                                },
                            }
                        ]
                    },
                ],
                finish_reason="tool_calls",
            )
            return

        execute_result = _parse_tool_payload(tool_messages[-1])
        status = "成功" if execute_result.get("ok") else "失败"
        self._stream(
            handler,
            [
                {
                    "content": (
                        f"已经在 notebook 末尾插入并执行了单元格，执行{status}。\n\n"
                        "输出：`hello from mock`\n\n"
                        "你可以双击这个单元格继续手动修改，或按 `Shift+Enter` 重新运行。"
                    )
                }
            ],
            finish_reason="stop",
        )

    def _handle_conflict(self, handler: BaseHTTPRequestHandler, messages: list[dict]) -> None:
        tool_messages = _tool_messages_after_last_user(messages)
        if not tool_messages:
            # Give the human time to change the target cell, then try to
            # overwrite it. The extension's revision guard must win.
            self._stream(
                handler,
                [
                    {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_update_mock",
                                "type": "function",
                                "function": {
                                    "name": "update_cell",
                                    "arguments": json.dumps(
                                        {
                                            "cell_id": "code1",
                                            "source": "print('OVERWRITTEN BY AI')",
                                        },
                                        ensure_ascii=False,
                                    ),
                                },
                            }
                        ]
                    }
                ],
                finish_reason="tool_calls",
                delay=self.delay_seconds,
            )
            return

        result = _parse_tool_payload(tool_messages[-1])
        if result.get("ok"):
            content = "修改成功。"
        else:
            content = (
                "我检测到这个单元格在你读取后被手动改过，所以没有覆盖你的内容。"
                "你的手动修改保留在 notebook 中。"
            )
        self._stream(handler, [{"content": content}], finish_reason="stop")

    def _stream(
        self,
        handler: BaseHTTPRequestHandler,
        deltas: list[dict],
        finish_reason: str | None,
        delay: float = 0.0,
    ) -> None:
        if delay:
            time.sleep(delay)
        handler.send_response(200)
        handler.send_header("Content-Type", "text/event-stream; charset=utf-8")
        handler.send_header("Cache-Control", "no-cache")
        handler.end_headers()
        try:
            for delta in deltas:
                event = {
                    "id": "chatcmpl-mock",
                    "object": "chat.completion.chunk",
                    "choices": [
                        {
                            "index": 0,
                            "delta": {"role": "assistant", **delta},
                            "finish_reason": None,
                        }
                    ],
                }
                handler.wfile.write(f"data: {json.dumps(event, ensure_ascii=False)}\n\n".encode())
                handler.wfile.flush()
            final = {
                "id": "chatcmpl-mock",
                "object": "chat.completion.chunk",
                "choices": [{"index": 0, "delta": {}, "finish_reason": finish_reason}],
            }
            handler.wfile.write(f"data: {json.dumps(final)}\n\n".encode())
            usage = {
                "id": "chatcmpl-mock",
                "object": "chat.completion.chunk",
                "choices": [],
                "usage": {
                    "prompt_tokens": 100,
                    "completion_tokens": 20,
                    "total_tokens": 120,
                    "prompt_cache_hit_tokens": 80,
                    "prompt_cache_miss_tokens": 20,
                },
            }
            handler.wfile.write(f"data: {json.dumps(usage)}\n\n".encode())
            handler.wfile.write(b"data: [DONE]\n\n")
            handler.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


def _last_user_text(messages: list[dict]) -> str:
    for message in reversed(messages):
        if message.get("role") == "user":
            return str(message.get("content") or "")
    return ""


def _tool_messages_after_last_user(messages: list[dict]) -> list[dict]:
    result: list[dict] = []
    for message in reversed(messages):
        if message.get("role") == "user":
            break
        if message.get("role") == "tool":
            result.append(message)
    result.reverse()
    return result


def _parse_tool_payload(message: dict) -> dict:
    content = message.get("content")
    if not isinstance(content, str):
        return {}
    try:
        parsed = json.loads(content)
    except ValueError:
        return {}
    return parsed if isinstance(parsed, dict) else {}
