# DeepSeek Harness for JupyterLab

[English](README.md) | [中文](README.zh-CN.md)

A JupyterLab 4 extension that puts DeepSeek in the right sidebar. Ask in natural
language and the assistant reads, inserts, updates and runs **live cells**
through JupyterLab's own notebook model — not a detached copy of the notebook.

Most importantly, the notebook stays a notebook: double-click to edit, `Esc` to
leave edit mode, `Shift+Enter` to run, and every native JupyterLab shortcut
keeps working exactly as before.

This README covers the extension, which lives in `jupyterlab/` of the
[repository](https://github.com/hopexn/dsh-jupyter/tree/main/jupyterlab). The
repository root holds the reverse plugin — a DeepSeek Harness plugin that works
on notebooks from inside dsh. See
[the other direction](#the-other-direction-jupyter-inside-deepseek-harness).

![DeepSeek chat sidebar editing a live notebook](docs/images/hero.png)

*A conversation can read and execute live cells. The UI reuses DeepSeek
Harness's own buttons, menus, modals, inputs, logo, markdown renderer and design
tokens.*

![DSH-style welcome hero](docs/images/welcome.png)

*The sidebar follows the DSH hero: a fish mark, one starting action, and one
blue rail marking the active turn.*

![Composer with model menu, effort menu and attached file](docs/images/composer.png)

*The composer mirrors DSH's model seat: attachment `+` on the left, model + effort
on the right, a circular send action, and usage/cache/context telemetry below
the card. Long attachments and menus reuse DSH `Button`, `Menu`, `Input` and
token styles.*

<details>
<summary>Model / effort drill-down</summary>

![DSH-style model and effort menu](docs/images/model-menu.png)

The root menu has two rows. Clicking `模型` or `推理等级` replaces the same card
with that list instead of opening a right-hand submenu.

</details>

## Highlights

- **Native editing, not a takeover.** The extension only adds a side panel and a
  notebook toolbar button. It installs no notebook keybindings and never mounts
  an editor over JupyterLab's cells.
- **Conversations per notebook.** Each notebook keeps multiple conversations,
  shown in a DSH-styled conversation manager. Switch, search, rename, or delete
  them at any time; conversation content, titles, model and effort are persisted
  in IndexedDB and restored after a page refresh. Long titles stay inside the
  conversation sheet, and long lists scroll without moving the dialog header or
  footer.
- **Conversations follow renames.** Renaming an open notebook re-keys its
  threads in IndexedDB and migrates the active conversation, so the chat
  survives the path change and a reload.
- **Composer-first model selection.** The input footer carries one DSH-style
  seat. Clicking `模型` opens the model choices in place; clicking `推理等级`
  opens `轻量 / 标准 / 深入` — no side-opening submenu. Both are
  per-conversation and persisted; the catalog comes from `/models`.
- **Usage telemetry.** After each model round the composer footer shows rounds,
  tool steps, output tokens/s, cumulative tokens, cache hit rate and the last
  prompt size. The numbers are stored with the conversation and restored after
  refresh.
- **Attach extra context.** The `+` button in the composer accepts local
  text/code files (`.md`, `.py`, `.csv`, `.json`, `.ipynb`, etc.) and sends
  their contents with the next message. Attachments appear as chips in both the
  composer and the saved transcript.
- **Chinese-first typography.** DSH's system sans is extended with PingFang,
  Source Han / Noto CJK and YaHei fallbacks; body copy is 13.5px/1.72, helper
  text stays at 10px or larger, and prose uses strict CJK line breaking. No
  external webfont is loaded.
- **DSH-native UI components.** The panel is built from
  [`@deepseek-ai/dsh-client-ui-primitives`](https://www.npmjs.com/package/@deepseek-ai/dsh-client-ui-primitives):
  `FishLogo`, `Button`, `Menu`, `Modal`, `Input`, `InlineEditor`, `Tooltip`,
  `MarkdownText`, `DisclosureRow`, `StateDot`, `Tag`, `TextShimmer`, and the
  `--dsw-*` design tokens from `dsh-client-ui-theme`.
- **Focus-aware assistant.** DeepSeek receives the notebook mode, the focused
  cell id/index, cursor position, selected text and a recently-edited-cell
  hint. The context bar shows `正在编辑 #N` / `最近编辑 #N`; the model is told
  not to overwrite or execute the cell the user is working in.
- **Surgical edits, stale-write protection.** Tools use stable cell ids:
  `read_notebook`, `read_cell`, `insert_cell`, `update_cell`, `delete_cell`,
  `move_cell`, `execute_cell`. If a cell changed after the assistant last read
  it, the write is rejected instead of overwriting the user's work.
- **Secrets stay server-side.** The browser talks to an authenticated Jupyter
  Server proxy. The DeepSeek API key never enters the page, IndexedDB or
  localStorage.

## The other direction: Jupyter inside DeepSeek Harness

The repository root ships the reverse plugin: a DeepSeek Harness plugin that
opens notebooks in dsh's right sidebar and gives the agent `jupyter_*` tools to
read, edit and execute cells through an existing Jupyter Server. It is a separate
package with its own install path, configuration and test suite. The two
directions do not depend on each other and share no live session — only the
product semantics: real `.ipynb` files, stable cell ids, revision checks, edits
under user protection, and the Jupyter token staying on the host.

That half is documented at the repository root, not here:

- [Root README](../README.md) — install, configuration, tools and limitations
- [Root README (Chinese)](../README.zh-CN.md) — Chinese version
- [Root AGENTS.md](../AGENTS.md) — rules for that package and how to verify it
- [Root design doc](../docs/design.md) — how it is built

## A closer look

![Multiple conversations](docs/images/conversations.png)

*Conversations belong to the open notebook. Search, rename, switch, or delete
them from the DSH conversation sheet. They survive a full page refresh.*

![Live editor focus](docs/images/focus.png)

*While a cell is being edited, the chip shows `正在编辑 #N`; the next model
request carries the focused cell, cursor and selection. When focus moves to the
chat, it becomes a recent-edit guard.*

<details>
<summary>Connection and settings</summary>

![DeepSeek connection settings](docs/images/settings.png)

</details>

## Requirements

- Python ≥ 3.10 and JupyterLab 4.5+
- Node.js only when building from source
- A DeepSeek API key (or a logged-in DeepSeek Harness installation)

## Install the prebuilt wheel

```bash
cd jupyterlab                       # from the repository root
pip install dist/dsh_jupyterlab-0.4.3-py3-none-any.whl
jupyter lab
```

The wheel includes the compiled frontend, DSH design tokens and the
auto-enabled server extension. Node.js is not needed.

## Install from source

```bash
cd jupyterlab                       # from the repository root

python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -U pip
pip install "jupyterlab>=4.5"
pip install -e .
npm install
npm run build:prod

# Write the Jupyter Server config and link the prebuilt frontend
dsh-jupyterlab-setup
```

Configure credentials:

```bash
export DEEPSEEK_API_KEY=sk-...
jupyter lab
```

Open a notebook; click **DeepSeek** in the notebook toolbar (or the right
sidebar tab). The command palette also exposes `DeepSeek：打开对话面板`.

### DeepSeek Harness credentials

If `DEEPSEEK_API_KEY` is unset, the server reads only the DeepSeek key reference
from the local DeepSeek Harness credential file:

```text
$DSH_HOME/.credentials.yaml      # defaults to ~/.dsh/.credentials.yaml
```

Disable the fallback with:

```bash
export DSH_JUPYTERLAB_USE_DSH_CREDENTIALS=0
```

The key is read on the server, never returned by the config endpoint, and never
logged. You can use any OpenAI-compatible endpoint via `DEEPSEEK_API_BASE`.

## Configuration

| Environment variable | Default | Purpose |
|---|---|---|
| `DEEPSEEK_API_KEY` | — | Preferred API key source |
| `DEEPSEEK_MODEL` | `deepseek-flash` | Default model; the UI allows per-conversation switching |
| `DEEPSEEK_API_BASE` | `https://api.deepseek.com` | OpenAI-compatible API base |
| `DSH_JUPYTERLAB_MAX_TOKENS` | `8192` | Max output tokens per model step |
| `DSH_JUPYTERLAB_TEMPERATURE` | `0.2` | Sampling temperature |
| `DSH_JUPYTERLAB_USE_DSH_CREDENTIALS` | `1` | Read DSH's stored key if env is unset |

The runtime model catalog and per-model effort levels come from
`GET {api_base}/models`. If that endpoint is unavailable, the configured default
model remains usable without effort controls.

## Working with a notebook

1. Double-click a code cell and type — the normal JupyterLab editor.
2. Press `Esc` to return to command mode.
3. Press `Shift+Enter` to run the cell.
4. Ask in the sidebar, for example:
   - “读取当前 notebook，总结数据流”
   - “在最后一个单元格后面加一个 markdown 小节，说明结论”
   - “把第 3 个代码单元格改成读取 CSV，然后执行验证”
5. Click a conversation's title bar to switch conversations. The header `+`
   starts a new one. In the conversation sheet, use the search field to filter,
   the pencil to rename inline, and the trash icon to delete.
6. Use the composer footer to switch the model/effort or the `+` button to
   attach a text/code file. The keyboard hints for native editing are hidden in
   the composer; `Enter` sends and `Shift+Enter` inserts a newline.

### Focus semantics

The `<user_focus>` block sent to the model includes:

```text
mode: edit | command
editor_focused: true | false
active_cell: <cell id> (cell N)
editing_cell: <cell id> (cell N)
cursor: line L, column C
selection: ... chars + <selected_text>...
recently_edited_cell: <cell id>, Ns ago
```

If the notebook stays in edit mode, AI execution is refused rather than
silently pressing `Esc` for you. If you just left a cell to type in chat, your
recent edit is still surfaced so the assistant treats that cell as user-owned.

## Architecture

```text
JupyterLab browser
  ├─ DSH primitives UI (sidebar, menus, modals, markdown, tokens)
  ├─ Agent loop + tool executor
  │    ├─ NotebookBridge → JupyterLab shared cell model (live editor)
  │    └─ focus tracker → mode / cell / cursor / selection / recent edits
  ├─ IndexedDB: per-notebook conversations + model/effort + transcripts
  └─ fetch /dsh-jupyterlab/api/{config,models,chat} (authenticated)
            │
      Jupyter Server extension (Tornado)
            ├─ DeepSeek /models (model + effort catalog)
            └─ DeepSeek /chat/completions (streaming SSE, key injected)
```

The frontend owns the tool loop because only the browser has the live notebook
model, selection, editor mode and kernel session. The server owns credentials,
the model catalog and the streaming proxy. Conversations are local to the
browser origin (IndexedDB), scoped by notebook path.

The composer mirrors the DSH conversation input layout and the
`dsh-client-ui-model-selection` seat contract (model + effort + chevron, with a
single menu for both), implemented with the DSH primitives and design tokens.
The upstream conversation package is Cordis/session-bound and cannot be mounted
standalone in JupyterLab, so the extension reuses its visual contract rather
than importing the application plugin wholesale.

## Documentation

This extension:

- [Architecture](docs/ARCHITECTURE.md) — runtime flow, persistence, focus, security, DSH reuse
- [Components](docs/COMPONENTS.md) — component tree, state ownership, APIs, modification map
- [Design](docs/DESIGN.md) — Notebook Margin visual direction and UI guardrails
- [DSH Web link](docs/DSH_WEB_LINK.md) — what can and cannot be shared with DSH Web
- [Testing](docs/TESTING.md) — pytest, E2E, mock, packaging and UI checklist
- [Agent constraints](AGENTS.md) — this extension's rules and modification map

The other direction (repository root):

- [Root README](../README.md) — install and use the DeepSeek Harness plugin
- [Root README (Chinese)](../README.zh-CN.md) — Chinese version
- [Root AGENTS.md](../AGENTS.md) — its rules and verification commands
- [Root design doc](../docs/design.md) — its architecture

## Development

Project constraints for contributors and coding agents are documented in
[AGENTS.md](AGENTS.md). The repository root is the reverse plugin; its docs are
in [../README.md](../README.md) and [../AGENTS.md](../AGENTS.md).

All commands below run in `jupyterlab/` (start with `cd jupyterlab` from the
repository root):

```bash
source .venv/bin/activate   # the .venv from the install step; the build calls its jupyterlab
npm install
dsh-jupyterlab-setup
npm run build
jupyter lab
```

Open [examples/try-it.ipynb](examples/try-it.ipynb) for a small notebook to
experiment with.

Run the Python tests:

```bash
pip install -e ".[test]"
pytest
```

Run the browser E2E test (uses a deterministic local mock DeepSeek server; no
API key or network model call required):

```bash
npm install
python tests/e2e/run_e2e.py
```

The E2E suite verifies:

1. double-click → `Esc` → `Shift+Enter` still edits and executes cells;
2. the composer model/effort seat selects both and the request carries them;
3. chat inserts and executes a live cell; notebook stays in command mode;
4. focused/recently-edited cell state reaches the model's `<user_focus>` block;
5. a local text file attached in the composer reaches the model `<attached_files>`
   block and survives in the transcript;
6. usage statistics update after model rounds and survive a page reload;
7. multiple conversations can be created, searched, renamed, switched,
   restored after a full page reload, and deleted;
8. manual edits win over a stale assistant write.

## Status & limitations

- JupyterLab 4.5+.
- Conversations are stored in this browser's IndexedDB; clearing site data
  removes them. They are not synced between browsers or machines.
- Renaming an open notebook migrates its conversations; a rename performed while
  the notebook is closed is not detected automatically. Jupyter conversations
  are also not DSH Web sessions — see [DSH Web link](docs/DSH_WEB_LINK.md).
- The model/effort catalog requires an OpenAI-compatible `/models` endpoint; the
  configured default model is still usable if the catalog cannot be fetched.
- The frontend agent loop is intentional: it keeps notebook edits bound to the
  live shared cell model. This is not a background DeepSeek Harness agent
  process.
- Attachments are limited to local text/code files: up to 5 files, 512 KB each,
  1 MB total, and 120k characters per file. Image, PDF and binary attachments
  are not supported yet.
- Token/cache statistics come from the provider's streaming `usage` payload. If
  a compatible provider does not report usage, rounds/steps still update but
  token figures stay hidden.

## Third-party UI

The extension reuses MIT-licensed DeepSeek Harness packages and design tokens:
`@deepseek-ai/dsh-client-ui-primitives` and the `--dsw-*` tokens derived from
`@deepseek-ai/dsh-client-ui-theme`. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Brand icons from the
primitives package are used as-is; `simple-icons` is stubbed because this
surface does not render external site favicons.

## License

MIT
