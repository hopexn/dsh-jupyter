"""End-to-end browser test for native editing + conversational notebook edits.

Run from the repository root:

    python tests/e2e/run_e2e.py

No external API key is used: a local deterministic DeepSeek-compatible server
drives real tool calls through the extension.
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import nbformat as nbf
from playwright.sync_api import Page, expect, sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))

from mock_deepseek import MockDeepSeek  # noqa: E402

TOKEN = "e2e-token"
SCREENSHOT_DIR = ROOT / "tests" / "e2e" / "artifacts"
SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def write_notebook(directory: Path) -> None:
    notebook = {
        "cells": [
            {
                "cell_type": "markdown",
                "id": "intro",
                "metadata": {},
                "source": "# E2E Notebook\n\n用于验证对话编辑和原生键盘编辑。",
            },
            {
                "cell_type": "code",
                "id": "code1",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": "print('native baseline')",
            },
            {
                "cell_type": "markdown",
                "id": "notes",
                "metadata": {},
                "source": "## Notes\n\n下面用手动方式改一个单元格。",
            },
            {
                "cell_type": "code",
                "id": "code2",
                "execution_count": None,
                "metadata": {},
                "outputs": [],
                "source": "answer = 40 + 2\nanswer",
            },
        ],
        "metadata": {
            "kernelspec": {
                "display_name": "Python 3",
                "language": "python",
                "name": "python3",
            },
            "language_info": {"name": "python", "version": "3.12"},
        },
        "nbformat": 4,
        "nbformat_minor": 5,
    }
    nbf.write(nbf.from_dict(notebook), directory / "playground.ipynb")


def wait_for_server(url: str, timeout: float = 60) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status < 500:
                    return
        except OSError:
            time.sleep(0.25)
    raise RuntimeError(f"JupyterLab did not start: {url}")


def start_jupyter(root: Path, port: int, mock_url: str) -> subprocess.Popen:
    env = os.environ.copy()
    env.update(
        {
            "DEEPSEEK_API_KEY": "mock-key",
            "DEEPSEEK_API_BASE": mock_url,
            "DEEPSEEK_MODEL": "mock-deepseek",
            "DSH_JUPYTERLAB_USE_DSH_CREDENTIALS": "0",
            "PYTHONUNBUFFERED": "1",
        }
    )
    command = [
        sys.executable,
        "-m",
        "jupyterlab",
        "--no-browser",
        "--ip=127.0.0.1",
        f"--port={port}",
        f"--ServerApp.token={TOKEN}",
        "--ServerApp.password=",
        f"--ServerApp.root_dir={root}",
        "--LabApp.news_url=None",
        "--ServerApp.open_browser=False",
        "--ServerApp.log_level=WARN",
    ]
    return subprocess.Popen(
        command,
        cwd=ROOT,
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )


def mode_text(page: Page) -> str:
    status = page.locator('#jp-main-statusbar [title*="Notebook is in"]')
    return status.inner_text() if status.count() else ""


def ensure_command_mode(page: Page) -> None:
    if "Edit" in mode_text(page):
        page.keyboard.press("Escape")
        page.wait_for_timeout(250)


def open_chat(page: Page) -> None:
    if not page.locator(".dsh-chat").is_visible():
        page.locator(".dsh-toolbar-button:visible").first.click()
    page.wait_for_selector(".dsh-composer-input", state="visible", timeout=15000)
    page.wait_for_function(
        """() => {
          const trigger = document.querySelector('[data-testid="model-trigger"]');
          return !!trigger && trigger.textContent.trim().length > 0;
        }""",
        timeout=20000,
    )


def cell_editor(cell):
    return cell.locator(".jp-InputArea-editor")


def enter_cell_edit(page: Page, cell) -> None:
    box = cell_editor(cell).bounding_box()
    assert box, "cell editor has no bounding box"
    page.mouse.dblclick(box["x"] + 30, box["y"] + 16)
    page.wait_for_timeout(350)
    assert "Edit" in mode_text(page), f"could not enter edit mode: {mode_text(page)}"


def replace_cell_source(page: Page, cell, source: str) -> None:
    enter_cell_edit(page, cell)
    page.keyboard.press("Meta+A")
    page.keyboard.insert_text(source)
    page.keyboard.press("Escape")
    page.wait_for_timeout(250)
    assert "Command" in mode_text(page), f"Escape did not leave edit mode: {mode_text(page)}"


def run_cell(page: Page, cell, expected_text: str) -> None:
    page.keyboard.press("Shift+Enter")
    expect(cell).to_contain_text(expected_text, timeout=30000)
    page.wait_for_timeout(400)


def send_prompt(page: Page, prompt: str) -> None:
    ensure_command_mode(page)
    input_el = page.locator(".dsh-composer-input")
    input_el.click()
    input_el.fill(prompt)
    input_el.press("Enter")


def wait_for_chat_idle(page: Page, timeout: int = 120000) -> None:
    page.wait_for_function(
        """() => {
          return !document.querySelector('.dsh-status-line')
            && document.querySelectorAll('.dsh-tool-running').length === 0;
        }""",
        timeout=timeout,
    )


def test_native_and_ai_editing(
    page: Page, mock: MockDeepSeek, port: int
) -> None:
    page.goto(
        f"http://127.0.0.1:{port}/lab/tree/playground.ipynb?token={TOKEN}",
        wait_until="domcontentloaded",
        timeout=120000,
    )
    page.wait_for_selector(".jp-Notebook:visible", timeout=120000)
    page.wait_for_selector(".jp-Notebook:visible .jp-Cell", timeout=120000)
    page.wait_for_timeout(2500)

    cells = page.locator(".jp-Notebook:visible .jp-Cell")
    expect(cells).to_have_count(4)
    expect(page.locator(".jp-Notebook:visible")).to_contain_text("E2E Notebook")

    no = page.locator(".Toastify__toast button", has_text="No")
    if no.count():
        no.first.click()

    first_code = page.locator(".jp-Notebook:visible .jp-CodeCell").first
    replace_cell_source(
        page,
        first_code,
        "print('native baseline')\nprint('manual edit works')",
    )
    run_cell(page, first_code, "manual edit works")
    assert "native baseline" in first_code.inner_text()
    print("PASS native double-click → Esc → Shift+Enter")

    open_chat(page)
    expect(page.locator(".dsh-thread-title")).to_have_text("新对话")

    # Model + reasoning effort use the DSH seat: model / effort are drill-down
    # rows that reveal a second card with the choices.
    page.locator("[data-testid=model-trigger]").click()
    page.locator('[role="menuitem"]', has_text="模型").first.click()
    model_item = page.locator('[role="menuitem"]', has_text="Mock V4 Pro").last
    expect(model_item).to_be_visible(timeout=10000)
    model_item.click()
    expect(page.locator("[data-testid=model-trigger]")).to_contain_text(
        "Mock V4 Pro", timeout=10000
    )
    page.locator("[data-testid=model-trigger]").click()
    page.locator('[role="menuitem"]', has_text="推理等级").first.click()
    effort_item = page.locator('[role="menuitem"]', has_text="深入").last
    expect(effort_item).to_be_visible(timeout=10000)
    effort_item.click()
    expect(page.locator("[data-testid=model-trigger]")).to_contain_text("深入")
    print("PASS DSH composer model + effort drill-down seat")

    send_prompt(
        page,
        "E2E_INSERT_RUN 请插入一个代码单元格并执行它，验证对话编辑。",
    )
    wait_for_chat_idle(page)
    cells = page.locator(".jp-Notebook:visible .jp-Cell")
    expect(cells).to_have_count(5, timeout=30000)
    last_cell = cells.last
    expect(last_cell).to_contain_text("print('hello from mock')")
    expect(last_cell).to_contain_text("hello from mock", timeout=30000)
    expect(page.locator(".dsh-tool-card.dsh-tool-ok")).to_have_count(2)
    usage = page.locator("[data-testid=usage-bar]")
    expect(usage).to_be_visible()
    expect(usage).to_contain_text("轮")
    expect(usage).to_contain_text("步")
    expect(usage).to_contain_text("缓存命中")
    assert (
        "Command" in mode_text(page)
    ), f"assistant execution left edit mode: {mode_text(page)}"
    insert_requests = [
        request
        for request in mock.requests
        if any(
            message.get("role") == "user"
            and "E2E_INSERT_RUN" in (message.get("content") or "")
            for message in request.get("messages", [])
        )
    ]
    assert insert_requests, "no request for the insertion prompt"
    for request in insert_requests:
        assert request.get("model") == "mock-pro", request.get("model")
        assert request.get("reasoning_effort") == "max", request.get(
            "reasoning_effort"
        )
    page.wait_for_timeout(800)
    page.screenshot(path=str(SCREENSHOT_DIR / "ai-edit.png"), full_page=True)
    print("PASS chat inserted and executed a live cell with mock-pro/max")

    # Focus awareness: start editing a cell, then send a text-only prompt while
    # the notebook is still in edit mode. The request system prompt must carry
    # the focused cell id and edit mode.
    first_code = page.locator(".jp-Notebook:visible .jp-CodeCell").first
    enter_cell_edit(page, first_code)
    expect(page.locator(".dsh-focus-pill")).to_contain_text("正在编辑")
    input_el = page.locator(".dsh-composer-input")
    input_el.click()
    input_el.fill("E2E_FOCUS 只回复一句：我已读取当前焦点。")
    input_el.press("Enter")
    wait_for_chat_idle(page)
    focus_requests = [
        request
        for request in mock.requests
        if any(
            message.get("role") == "user"
            and "E2E_FOCUS" in (message.get("content") or "")
            for message in request.get("messages", [])
        )
    ]
    assert focus_requests, "no request for the focus prompt"
    system_prompt = next(
        (
            message.get("content") or ""
            for message in focus_requests[-1].get("messages", [])
            if message.get("role") == "system"
        ),
        "",
    )
    assert "<user_focus>" in system_prompt
    assert "recently_edited_cell: code1" in system_prompt, system_prompt[-1200:]
    assert "The user recently edited a cell" in system_prompt, system_prompt[-1200:]
    expect(page.locator(".dsh-focus-pill")).to_contain_text("编辑")
    print("PASS focus/editing state delivered to the model")

    # Return to command mode, then keep this conversation and start a second one.
    first_code.click()
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)

    # Manual editing still works after the assistant moved the notebook.
    ensure_command_mode(page)
    replace_cell_source(
        page,
        first_code,
        "print('native baseline')\nprint('manual edit works')\nprint('manual after ai')",
    )
    run_cell(page, first_code, "manual after ai")
    print("PASS manual edit after AI edit")

    # Attach a text file to the next message and make sure its contents reach
    # the model and the transcript.
    page.locator("[data-testid=file-input]").set_input_files(
        {
            "name": "notes.md",
            "mimeType": "text/markdown",
            "buffer": b"# Attached notes\n\nATTACHMENT_MARKER_42\n",
        }
    )
    expect(page.locator(".dsh-composer .dsh-attachment-chip")).to_contain_text(
        "notes.md"
    )
    expect(page.locator("[data-testid=send-button]")).to_be_enabled()
    input_el = page.locator(".dsh-composer-input")
    input_el.fill("E2E_ATTACH 请读取我附加的文件并只回复一句确认。")
    input_el.press("Enter")
    wait_for_chat_idle(page)
    last_user = page.locator(".dsh-message-user").last
    expect(last_user.locator(".dsh-attachment-chip")).to_contain_text("notes.md")
    attach_requests = [
        request
        for request in mock.requests
        if any(
            message.get("role") == "user"
            and "E2E_ATTACH" in (message.get("content") or "")
            and "ATTACHMENT_MARKER_42" in (message.get("content") or "")
            for message in request.get("messages", [])
        )
    ]
    assert attach_requests, "attachment content never reached the model"
    page.wait_for_timeout(500)
    page.screenshot(path=str(SCREENSHOT_DIR / "attachments.png"), full_page=True)
    print("PASS composer file attachment reaches the model and transcript")

    page.locator("[data-testid=new-chat]").click()
    page.wait_for_timeout(500)
    expect(page.locator(".dsh-thread-title")).to_have_text("新对话")
    expect(page.locator(".dsh-message")).to_have_count(0)
    send_prompt(page, "E2E_TEXT 第二个对话：只回复一句简短的话。")
    wait_for_chat_idle(page)
    expect(page.locator(".dsh-message-assistant")).to_have_count(1)
    page.wait_for_timeout(900)

    # Conversation manager: both conversations are here and switchable.
    page.locator("[data-testid=conversation-trigger]").click()
    rows = page.locator("[data-testid=conversation-row]")
    expect(rows).to_have_count(2, timeout=15000)
    expect(rows.filter(has_text="E2E_INSERT_RUN")).to_have_count(1)
    expect(rows.filter(has_text="E2E_TEXT")).to_have_count(1)

    # The search control must keep its designed 32px height and inner padding;
    # row actions are overlaid so they do not reserve title width.
    chrome = page.evaluate(
        """() => {
          const field = document.querySelector('.dsh-conversation-search-input');
          const row = document.querySelector('[data-testid=conversation-row]');
          const main = row.querySelector('.dsh-conversation-main');
          const actions = row.querySelector('.dsh-conversation-actions');
          return {
            fieldHeight: field.getBoundingClientRect().height,
            fieldPadding: getComputedStyle(field).padding,
            rowWidth: row.getBoundingClientRect().width,
            mainWidth: main.getBoundingClientRect().width,
            actionsPosition: getComputedStyle(actions).position
          };
        }"""
    )
    assert 30 <= chrome["fieldHeight"] <= 34, chrome
    assert chrome["fieldPadding"] == "0px 8px", chrome
    assert chrome["mainWidth"] >= chrome["rowWidth"] - 6, chrome
    assert chrome["actionsPosition"] == "absolute", chrome

    # Focus belongs to the rounded field, not to the bare input inside it.
    search = page.locator(".dsh-conversation-search input")
    search.click()
    focus = page.evaluate(
        """() => {
          const field = document.querySelector('.dsh-conversation-search-input');
          const input = field.querySelector('input');
          return {
            outline: getComputedStyle(input).outlineStyle,
            shadow: getComputedStyle(field).boxShadow,
            border: getComputedStyle(field).borderColor
          };
        }"""
    )
    assert focus["outline"] == "none", focus
    assert focus["shadow"] != "none", focus
    assert focus["border"] != "rgba(0, 0, 0, 0.16)", focus

    # Actions appear below the title line rather than on top of it.
    active_row = rows.filter(has_text="E2E_TEXT")
    active_row.hover()
    page.wait_for_timeout(250)
    action_layout = page.evaluate(
        """() => {
          const row = [...document.querySelectorAll('[data-testid=conversation-row]')]
            .find(node => node.textContent.includes('E2E_TEXT'));
          const title = row.querySelector('.dsh-conversation-title').getBoundingClientRect();
          const actions = row.querySelector('.dsh-conversation-actions');
          const actionBox = actions.getBoundingClientRect();
          return {
            titleBottom: title.bottom,
            actionsTop: actionBox.top,
            opacity: getComputedStyle(actions).opacity
          };
        }"""
    )
    assert action_layout["opacity"] == "1", action_layout
    assert action_layout["actionsTop"] >= action_layout["titleBottom"], action_layout

    # Search keeps a long conversation list manageable.
    search.fill("E2E_INSERT")
    expect(rows).to_have_count(1)
    search.fill("TEXT")
    expect(rows).to_have_count(1)
    expect(rows).to_contain_text("E2E_TEXT")
    search.fill("")

    # Rename the active conversation inline, using a title long enough to
    # exercise the row's ellipsis and flex sizing.
    renamed_title = (
        "第二个对话（已重命名）"
        + "，这是一段很长的标题，用来验证对话列表不会把文字挤到对话框外面"
        * 8
    )
    active_row = rows.filter(has_text="E2E_TEXT")
    active_row.hover()
    active_row.locator('[aria-label="重命名对话"]').click()
    inline = page.locator(".dsh-conversation-edit textarea")
    expect(inline).to_be_visible(timeout=5000)
    inline.fill(renamed_title)
    inline.press("Enter")
    expect(rows.filter(has_text="第二个对话（已重命名）")).to_have_count(1)
    layout = page.evaluate(
        """() => {
          const dialog = document.querySelector('.dsh-conversations-modal');
          const row = [...document.querySelectorAll('[data-testid=conversation-row]')]
            .find(node => node.textContent.includes('第二个对话（已重命名）'));
          const title = row.querySelector('.dsh-conversation-title');
          const dialogRect = dialog.getBoundingClientRect();
          const titleRect = title.getBoundingClientRect();
          return {
            dialogRight: dialogRect.right,
            titleRight: titleRect.right,
            titleWidth: titleRect.width,
            scrollWidth: title.scrollWidth,
            rowHeight: row.getBoundingClientRect().height
          };
        }"""
    )
    assert layout["titleRight"] <= layout["dialogRight"] - 20, layout
    assert layout["scrollWidth"] > layout["titleWidth"], layout
    assert layout["rowHeight"] >= 52, layout
    page.screenshot(path=str(SCREENSHOT_DIR / "conversations.png"), full_page=True)
    print("PASS conversation search, inline rename and long-title containment")
    first_row = page.locator("[data-testid=conversation-row]", has_text="E2E_INSERT_RUN")
    first_row.locator(".dsh-conversation-main").click()
    page.wait_for_timeout(1200)
    expect(page.locator(".dsh-messages")).to_contain_text("hello from mock")
    expect(page.locator("[data-testid=model-trigger]")).to_contain_text(
        "Mock V4 Pro"
    )
    expect(page.locator("[data-testid=model-trigger]")).to_contain_text("深入")
    print("PASS multiple conversations and per-thread model/effort switching")

    # Reload restores the active conversation and all threads from IndexedDB.
    page.wait_for_timeout(900)
    page.reload(wait_until="domcontentloaded")
    page.wait_for_selector(".jp-Notebook:visible", timeout=120000)
    page.wait_for_timeout(3500)
    open_chat(page)
    expect(page.locator(".dsh-messages")).to_contain_text("hello from mock", timeout=20000)
    expect(page.locator(".dsh-thread-title")).to_contain_text("E2E_INSERT_RUN")
    expect(page.locator(".dsh-message-attachments")).to_contain_text("notes.md")
    expect(page.locator("[data-testid=model-trigger]")).to_contain_text("Mock V4 Pro")
    expect(page.locator("[data-testid=model-trigger]")).to_contain_text("深入")
    expect(page.locator("[data-testid=usage-bar]")).to_contain_text("缓存命中")
    page.locator("[data-testid=conversation-trigger]").click()
    rows = page.locator("[data-testid=conversation-row]")
    expect(rows).to_have_count(2, timeout=15000)
    expect(rows.filter(has_text="第二个对话（已重命名）")).to_have_count(1)
    second_row = page.locator(
        "[data-testid=conversation-row]", has_text="第二个对话（已重命名）"
    )
    second_row.locator(".dsh-conversation-main").click()
    page.wait_for_timeout(1000)
    expect(page.locator(".dsh-messages")).to_contain_text(
        "这是一个 E2E 文本回复。", timeout=15000
    )
    print("PASS conversation history survives a full page reload")

    # Delete the active conversation; the previous one becomes current.
    page.locator("[data-testid=conversation-trigger]").click()
    rows = page.locator("[data-testid=conversation-row]")
    expect(rows).to_have_count(2, timeout=10000)
    active_row = rows.filter(has_text="第二个对话（已重命名）")
    active_row.hover()
    active_row.locator('[aria-label="删除对话"]').click()
    page.locator(".dsh-conversation-confirm button", has_text="删除").click()
    expect(rows).to_have_count(1, timeout=15000)
    expect(page.locator("[data-testid=conversation-row]")).to_contain_text(
        "E2E_INSERT_RUN"
    )
    page.keyboard.press("Escape")
    page.wait_for_timeout(700)
    print("PASS conversation deletion")

    # Stale write protection still works after all conversation features.
    ensure_command_mode(page)
    first_code = page.locator(".jp-Notebook:visible .jp-CodeCell").first
    send_prompt(page, "E2E_CONFLICT 请把 code1 改成打印 OVERWRITTEN BY AI。")
    page.wait_for_timeout(700)
    replace_cell_source(
        page,
        first_code,
        "print('native baseline')\nprint('manual edit works')\nprint('USER MANUAL EDIT')",
    )
    wait_for_chat_idle(page)
    expect(page.locator(".dsh-tool-card.dsh-tool-error")).to_have_count(
        1, timeout=30000
    )
    expect(first_code).to_contain_text("USER MANUAL EDIT")
    expect(first_code).not_to_contain_text("OVERWRITTEN BY AI")
    assistant_text = page.locator(".dsh-message-assistant").last.inner_text()
    assert "没有覆盖" in assistant_text or "手动" in assistant_text, assistant_text
    page.wait_for_timeout(700)
    page.screenshot(
        path=str(SCREENSHOT_DIR / "stale-write-protected.png"), full_page=True
    )
    print("PASS stale write rejected; manual edit preserved")

    # Renaming an open notebook changes context.path. Conversations must
    # follow the document instead of remaining under the old path.
    file_item = page.locator(
        "#filebrowser .jp-DirListing-item", has_text="playground.ipynb"
    ).first
    expect(file_item).to_be_visible(timeout=10000)
    file_item.click(button="right")
    page.locator(".lm-Menu-item", has_text="Rename").first.click()
    editor = page.locator(".jp-DirListing-editor").first
    expect(editor).to_be_visible(timeout=5000)
    editor.fill("renamed-playground.ipynb")
    editor.press("Enter")
    page.wait_for_timeout(2500)
    expect(page.locator(".dsh-thread-title")).to_contain_text("E2E_INSERT_RUN")
    expect(page.locator(".dsh-messages")).to_contain_text("hello from mock")
    page.screenshot(
        path=str(SCREENSHOT_DIR / "rename-migration.png"), full_page=True
    )

    page.goto(
        f"http://127.0.0.1:{port}/lab/tree/renamed-playground.ipynb?token={TOKEN}",
        wait_until="domcontentloaded",
        timeout=120000,
    )
    page.wait_for_selector(".jp-Notebook:visible", timeout=120000)
    page.wait_for_timeout(3500)
    open_chat(page)
    expect(page.locator(".dsh-messages")).to_contain_text(
        "hello from mock", timeout=20000
    )
    expect(page.locator(".dsh-thread-title")).to_contain_text("E2E_INSERT_RUN")
    print("PASS notebook rename keeps conversation association")

    send_prompt(page, "E2E_EMPTY")
    assistant = page.locator(".dsh-message-assistant").last
    expect(assistant).to_contain_text("模型没有返回文字或操作")
    expect(page.get_by_test_id("send-button")).to_be_visible()
    send_prompt(page, "请再试一次")
    expect(assistant).to_contain_text("这是一个 E2E 文本回复。")
    assert all("E2E_EMPTY" not in (msg.get("content") or "")
               for msg in mock.requests[-1]["messages"])
    print("PASS failed turn rolls back history and accepts a retry")

    print(f"PASS mock model request count: {len(mock.requests)}")


def main() -> int:
    mock = MockDeepSeek(delay_seconds=4.0)
    mock.start()
    temp_dir = tempfile.TemporaryDirectory(prefix="dsh-jupyterlab-e2e-")
    root = Path(temp_dir.name)
    write_notebook(root)
    port = free_port()
    jupyter = start_jupyter(root, port, mock.base_url)
    failed = False
    try:
        wait_for_server(
            f"http://127.0.0.1:{port}/lab?token={TOKEN}"
        )
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(
                viewport={"width": 1440, "height": 980},
                device_scale_factor=2,
            )
            page.set_default_timeout(20000)
            page_errors: list[str] = []
            console_errors: list[str] = []
            page.on(
                "pageerror",
                lambda error: page_errors.append(error.stack or str(error)),
            )
            page.on(
                "console",
                lambda message: (
                    console_errors.append(message.text)
                    if (
                        message.type == "error"
                        # favicon/static asset 404s can happen during a cold
                        # JupyterLab startup and are not extension failures.
                        and not message.text.startswith("Failed to load resource")
                    )
                    else None
                ),
            )
            test_native_and_ai_editing(page, mock, port)
            # JupyterLab 4.5 has a known notebook content-visibility observer
            # error when an open notebook is renamed (jlab_core, not the
            # extension). Keep any other page error fatal.
            unexpected_page_errors = [
                error
                for error in page_errors
                if "reading 'observe'" not in error
            ]
            assert not unexpected_page_errors, (
                f"page errors: {unexpected_page_errors}"
            )
            assert not console_errors, f"console errors: {console_errors}"
            print("PASS no browser page/console errors")
    except Exception:
        failed = True
        print("\nE2E FAILED", file=sys.stderr)
        raise
    finally:
        jupyter.terminate()
        try:
            output, _ = jupyter.communicate(timeout=12)
        except subprocess.TimeoutExpired:
            jupyter.kill()
            output, _ = jupyter.communicate()
        if failed and output:
            print("\n--- JupyterLab output ---", file=sys.stderr)
            print(output[-6000:], file=sys.stderr)
        mock.stop()
        temp_dir.cleanup()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
