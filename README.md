# JupyterLab for DeepSeek Harness

English · [简体中文](README.zh-CN.md)

Connect DeepSeek Harness to one or more Jupyter servers. The agent runs code in a **persistent
remote kernel**: variables, imports and the working directory survive between tool calls. You also
get a notebook panel in the right sidebar, where every page runs on the server it is bound to.

Nothing runs on your machine: the plugin speaks Jupyter Server's REST API and kernel protocol
directly, with no Python and no extra dependencies.

## Install

From a checkout of this repository, in a DeepSeek Harness session:

```
plugin_manager { action: "install_bundle", target: "<path to this repository>" }
```

The bundle is installed into the current profile and activated. A **first** install needs one app
restart. After that, a page refresh picks up panel changes.

## Configure

`url` is the only field you need; everything else has a default. Pick one of three ways.

**1. Ask the agent.** Say "connect to `http://jupyter.example.com:9002/lab` with token XYZ" and it
calls `jupyter_connect`. Runtime-added connections are remembered across restarts.

**2. Use Jupyter Manager.** Open **Jupyter Manager** from the left sidebar and choose **Manage servers**.
The sliders icon beside the notebook server picker takes you there directly. Fill in **Add server** and click **Connect**.

- **Name** (optional) — what the picker shows instead of the address;
- **Server address** — the JupyterLab URL;
- **Authentication** — `Password` (default), `Token`, or `Proxy cookie only` for SSO gateways;
- **Credential** — the password, the token, or the browser cookie.

Choose **Edit** in the server list to rename a server or replace its credential, then select **Save**.
Blank fields keep their stored values. Choose **Forget** and confirm to remove a connection.
Notebooks bound to that server will show as disconnected. If verification fails, the previous connection and
kernel bindings remain available. A loopback server is shown as `localhost`.

**3. Write it into the profile.** Add a `config:` mapping to the plugin's row in
`$DSH_PROFILE_DIR/cordis.patch.yml`:

```yaml
- id: jupyterlab
  name: '@local/dsh-jupyterlab'
  config:
    name: local
    url: http://jupyter.example.com:9002/lab
    token: <your token>
    kernelName: python3
    # Optional: more connections. Credentials belong to the host they were entered for.
    servers:
      - name: GPU box
        url: http://gpu-box.example.com:9003/lab
        password: <the plaintext password>
```

### Credentials

Jupyter accepts a token or a password, and both are supported:

- **token** — the `?token=...` from `jupyter server list`, the server's console output, or the URL
  JupyterLab opens with.
- **password** — the plaintext password you type into the JupyterLab login page. A password *hash*
  from `jupyter_server_config.json` cannot be replayed and is rejected.
- **proxy cookie** — see the next section, for deployments behind a corporate access gateway.

Credentials belong to the host they were entered for. Connections added at run time are stored in
`$DSH_HOME/jupyterlab/servers.json` (mode `0600`, plaintext — the same as your profile config).

### Behind an SSO / access proxy

Some deployments put an SSO/access gateway in front of Jupyter. It redirects every unauthenticated
path — `/lab`, `/api/status`, even Jupyter's own `/login` — to its login page, so a token or password
never reaches Jupyter. Sign in through the browser and bring its cookie along:

1. Open the address in your browser and sign in as usual.
2. DevTools → **Network** → any request to that host → **Request Headers** → copy the `Cookie:` value.
3. In **Manage servers**, choose **Add server** → address → auth mode `Proxy cookie only` (or `Password`/`Token` when
   Jupyter itself also wants one) → paste into **Proxy cookie** → `Connect`.

The cookie is stored with the connection, so a restart keeps it until the gateway session expires;
when it does, `Edit` the connection and paste a fresh one. If a fresh cookie is still redirected, the
gateway is rejecting the replay — use a directly reachable address, or ask for a service token.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `url` | — | JupyterLab address. `/lab`, `/tree`, trailing slashes and `?token=...` are understood. |
| `name` | — | Label shown in the panel instead of the address. |
| `token` / `password` / `username` | — | Credentials; `token` wins. |
| `cookie` | — | Cookie header for an SSO/access proxy. |
| `servers` | — | Extra connections: `{url, name?, token?, password?, cookie?, kernelName?, workingDirectory?}`. |
| `kernelName` | `python3` | Kernelspec started for a new kernel. |
| `workingDirectory` | Per session | Default project path relative to the Jupyter root. Setting it can share a directory across sessions. |
| `requestTimeoutMs` | `20000` | Budget for one REST call. |
| `executeTimeoutMs` | `180000` | Budget for one execution before the kernel is interrupted. |
| `autoStartKernel` | `true` | Start a kernel on first execution. |
| `maxOutputChars` | `20000` | Streamed output kept per execution. |
| `artifactDirectory` | `$DSH_HOME/jupyterlab/artifacts` | Where image/PDF outputs are written. |

## What you get

The agent has five tools:

| Tool | Purpose |
| --- | --- |
| `jupyter_connect` | Add a connection and verify its credentials. Other connections stay connected. |
| `jupyter_status` | Connected servers, their kernels, and the kernel this conversation uses. |
| `jupyter_execute` | Run code in the panel page's kernel; returns output, errors and saved image/PDF paths. The run appears as an `Agent` cell. |
| `jupyter_notebook` | Read, add, update, delete or run a cell in the panel's notebook. An update leaves a reviewable diff. |
| `jupyter_kernel` | List, start, restart, interrupt, shutdown or attach kernels. |

### Jupyter Manager

Open Jupyter Manager in the left sidebar, select a server and search by project, conversation, notebook, file path or kernel. The list refreshes every five seconds. Click the project and conversation below a notebook name to return to its chat. Ungrouped tasks and untitled conversations show a fallback label or a short session ID.

Click a notebook name or the eye icon to preview code, Markdown, tables, images and errors. Running previews refresh automatically and can jump to the executing cell. Expand the preview, page through cells or press Esc to dismiss it. Details lets you copy project and remote paths. Open notebook takes you to the editor in the original conversation.

Previews read the current DSH snapshot or local mirror, exclude unsaved drafts and shorten long content. They never start a kernel, execute code or switch conversations. Refresh a synced preview to check for remote changes while keeping your DSH copy intact.

- **Notebook tasks** lists open notebooks across local DSH conversations. Running a notebook selects that page and executes saved, nonempty code cells in order until an error occurs. Unsaved drafts are excluded. Stopping a run cancels subsequent cells and interrupts the shared kernel.
- **Server kernels** lists visible kernels, including those used by other Jupyter clients. Start a standalone kernel or interrupt, restart or shut down a specific kernel. Restart and shutdown clear variables for all attached clients.

### Remote terminals

Click **Terminal** (`>_`) at the bottom left of Notebook to reveal the terminal below the cells.
If the current page’s server has no terminals, opening the pane creates and connects to one.
Otherwise, the first terminal opens automatically. Select another tab to switch or click **+** (New).
Drag the divider to resize the pane. Click the down chevron (Hide) or toggle `>_` to hide it without
disconnecting. Output continues to arrive while hidden.

Anyone attached to that shell shares its input and output. The server must enable Jupyter terminals
and allow WebSocket connections. The shell runs in the Jupyter Server environment, which may differ
from your kernel or project directory.

Switching tabs, closing Notebook or reloading the page leaves the remote shell
running until it exits or the server reclaims it. Select its tab to reconnect. Earlier output may
be incomplete. Clicking **×** on a tab immediately ends that remote shell for everyone, without confirmation.
The plugin keeps terminal input and output out of the agent conversation.

### Notebook panel

The notebook stays collapsed on startup. Open it with the Notebook button beside the composer.

- **Cells** — add, delete, insert below, reorder, clear output; code and markdown; syntax
  highlighting in the kernel's own language.
- **Editing** — `Shift+Enter` runs and leaves, `Ctrl/Cmd+Enter` runs in place, `Ctrl/Cmd+S` saves,
  `Tab`/`Shift+Tab` indent, `Esc` leaves; IME composition is left to the IME.
- **Running** — `Run` answers immediately and streams the output as it is produced. `Run all` runs
  the code cells in order, and the button becomes `Stop`.
- **Output** — images, `text/html` (sanitized), markdown, plain text; long output folds.
- **Agent edits** — a rewritten cell gets a `Changed` chip with a line diff; `Keep` accepts, `Undo`
  restores your version.
- **Notebooks** — Open up to twelve per session. Use **⋯** next to **+ New** to rename, close or
  delete the current notebook. Select a closed notebook in the picker to reopen it. Closing or
  deleting the last open notebook opens a blank one. Confirming deletion permanently removes the
  panel copy and its drafts. Remote files and kernels stay intact.
- **Servers** — Choose the server for each notebook from the server picker.
- **Drafts** — Esc and page reloads preserve drafts. Run all saves drafts on the current page before executing nonempty code cells. “Modified · not run” marks changes made since execution.
- **Import and export** — Use the up arrow to import an `.ipynb` file and the down arrow to export the current notebook.
- **Status** — Check the kernel and cell count at the bottom. Each cell shows its last run time when space permits.
- **Live** — agent runs appear as `Agent` cells. Click Context sync or the queued count in the footer to preview the next message, remove an item or clear the queue. Removal leaves execution intact and cannot recall delivered messages.
- **Context sync** — Smart (default) includes changes, code and output excerpts. Compact sends execution status and errors, which may contain code or data. Off stops automatic panel updates. The agent can still use notebook tools. Switching modes clears the queue and saves your choice for that session.
- **Scope** — Only actions inside the DSH panel are tracked. Repeated runs of a cell are combined. The queue holds up to 8 items and the message fits within 6,000 characters. Pending items disappear on host restart.

## Remote projects

Click the folder in the footer to select or create a project, check save status, save now, or enter a Jupyter-relative `.ipynb` path to open a copy. All pages on the same server in one session share a kernel and project.

- First save or run creates `DSH/projects/session-<id>/` with `notebooks/`, `data/raw/`, `data/processed/`, `outputs/figures/`, `outputs/reports/`, `scripts/` and `tmp/`.
- Python kernels verify and enter the folder on first use and after a project change. Other kernels receive the path only at startup. The server needs writable Contents API access and a filesystem shared with the kernel.
- Committed edits and completed runs automatically save the whole page including outputs to `notebooks/`. Drafts stay local. Use Save now for existing pages. Context sync controls agent notifications independently.
- The folder panel shows the file path to open in JupyterLab. DSH checks the remote modification time before writing. Save a copy on conflict and avoid simultaneous saves from both applications. Opening a remote file makes a separate page and preserves the original.
- A local mirror survives save failures. Retry with Save now after reconnecting. Renaming or deleting a panel page leaves existing remote files intact.

## Limitations

- **The panel is a notebook, not JupyterLab.** No completion, variable inspector or debugger.
- **Output support is a subset.** `application/json`, LaTeX and arbitrary MIME types show a
  placeholder; HTML is sanitized, so interactive widgets render statically.
- **The remote server must be reachable from the harness machine.** There is no SSH tunnel or port
  forwarding: a Jupyter listening only on another machine's `127.0.0.1` cannot be reached by name.
- **`.ipynb` import and export are lossy.** Every dropped item is reported.
- **Credentials are plaintext files** (`servers.json`, mode `0600`); there is no keychain.
- **Panel notes arrive at the next step** — they are context for the next request, not chat messages.
- Kernels keep running when a conversation ends; shut them down with `jupyter_kernel`.

## The other direction: a JupyterLab extension

This repository also contains a **JupyterLab 4 extension** in [`jupyterlab/`](jupyterlab/README.md).
It goes the opposite way: instead of bringing Jupyter into DeepSeek Harness, it puts a DeepSeek
assistant in JupyterLab's right sidebar. The agent reads, inserts, edits and runs **the notebook you
are actually looking at**, through JupyterLab's own cell model, so native editing stays untouched —
double-click to edit, `Esc` to leave, `Shift+Enter` to run. Conversations, attachments,
model/effort choice and usage are kept per notebook and survive a page refresh. The DeepSeek API key
lives only on the Jupyter server, never in the browser.

Shortest install, from the `jupyterlab/` package (Python ≥ 3.10, JupyterLab 4.5+; Node.js for the
build):

```bash
cd jupyterlab
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install "jupyterlab>=4.5" -e .
npm install && npm run build:prod
dsh-jupyterlab-setup
```

Then set `DEEPSEEK_API_KEY`, start JupyterLab, and open **DeepSeek** from the notebook toolbar or the
right sidebar. The prebuilt-wheel install, configuration and limitations are in
[`jupyterlab/README.md`](jupyterlab/README.md).

The two products are independent: this plugin does not need the extension, the extension does not
need this plugin, and neither installs the other. Architecture and constraints for the extension are
in [`jupyterlab/docs/ARCHITECTURE.md`](jupyterlab/docs/ARCHITECTURE.md) and
[`jupyterlab/AGENTS.md`](jupyterlab/AGENTS.md).

## For developers

Design notes, repository layout, development constraints and the verification commands live in
[`AGENTS.md`](AGENTS.md) and [`docs/design.md`](docs/design.md). The README stays user-facing on
purpose.
