# JupyterLab for DeepSeek Harness

English · [简体中文](README.zh-CN.md)

Connect DeepSeek Harness to a Jupyter server and share a kernel with the agent. Edit code and inspect charts in **Notebook**, then check files in the **remote terminal** below it. Python runs on the server, so you don’t need a local Python installation.

<img src="docs/images/notebook-en.png" width="640" alt="A daily traffic chart in Notebook and a remote terminal showing the first rows of the CSV">

## Quick start

1. Download or clone this repository. In a DeepSeek Harness session, install the plugin using the path to the repository root.

   ```text
   plugin_manager { action: "install_bundle", target: "<path to repository>" }
   ```

2. Restart the app after the first install. In the left sidebar, open **Jupyter Manager → Manage servers**.
3. Enter your JupyterLab URL (for example, `https://lab.example.com/lab`), choose a password, token or proxy cookie, and click **Connect**.
4. Click **Notebook** beside the composer and select a server. Enter `print(2 + 3)` and press `Shift+Enter`. You should see `5`.

You can also ask the agent to use a connected server. For example:

> Read `data/raw/traffic.csv` in this project. Plot daily visits and leave the code and chart in the current notebook.

## Using Notebook

Pages on the same server in one conversation share a kernel and project directory. Variables remain available when you switch pages.

| Task | How |
| --- | --- |
| Edit and run | `Shift+Enter` runs and exits editing. `Ctrl/Cmd+Enter` runs in place. `Ctrl/Cmd+S` saves. **Run all** saves drafts on the current page first. |
| Review agent edits | Agent runs appear as cells. Click **Changed** to compare lines, then **Keep** or **Undo** the edit. |
| Manage pages | Click the page name to switch or reopen a notebook. Use **⋯** to rename, close or delete it. Open up to 12 pages per conversation. |
| Open and save | ↑ imports and ↓ exports `.ipynb` files. Click the folder at the bottom to select a remote project, open a copy or save now. |
| Control context | Click **Context sync** to preview or remove queued items. Smart includes code and output excerpts. Compact sends status and errors. Off stops automatic updates. |

### Remote terminal

Click **`>_`** at the bottom left to open the first terminal or create one if none exist. Click **+** for another shell. Drag the divider to resize the pane.

- **Hide** keeps the connection open and output flowing. After a reload, reconnect to resume. Earlier output may be incomplete.
- **× immediately ends the remote shell** for everyone sharing it. The panel does not automatically sync terminal content. During an agent command, output from the shared shell goes back to the conversation.
- The server must enable Jupyter terminals and allow WebSocket connections. The shell environment and working directory may differ from the kernel’s.

### Ask the agent to run remote commands

Try “List connected Jupyter servers”, then “Run `pwd` and `nvidia-smi` on the GPU server and keep the shell open.” The agent uses `jupyter_status` to find addresses and `jupyter_terminal` to run commands. The current notebook connection takes precedence over the default server.

- `list` shows terminals. Use `create` or `exec` without a name to start one. Reuse the server and name to keep the directory and environment. The agent can control only live terminals it created in this conversation.
- Use `exec` for noninteractive commands in a POSIX-compatible shell. Commands continue after the default 10-second wait. Use `read` for the latest output tail and exit code. The `interrupt` action sends Ctrl+C. If completion is uncertain, inspect the panel or use `close` to end the shell.
- Refresh the terminal list on that server and select the name to watch or take over. Avoid simultaneous input and secrets in shared terminals. After a disconnect or restart, the shell may still be running. You can close it from the panel.

### Jupyter Manager

In the left sidebar, find notebooks by server, project or conversation. Click a name to preview code and output, or return to the original chat to edit. Runs started here use saved code and exclude drafts.

![Notebook tasks, run status and server kernels in Jupyter Manager](docs/images/manager-en.png)

Kernels keep running after a conversation ends. Use **Server kernels** to interrupt, restart or shut down a kernel. Restarting or shutting down clears variables for all attached clients.

## Connections and data

- **Network** — DeepSeek Harness needs direct access to the server. The plugin provides no SSH tunnel or port forwarding.
- **Credentials** — Connections survive restarts. Credentials added at runtime are stored in plaintext in `$DSH_HOME/jupyterlab/servers.json` (mode `0600`). Profile credentials are also plaintext.
- **Remote saves** — The first save or run creates `DSH/projects/session-<id>/` by default. Saved edits and completed runs sync to `notebooks/`. Drafts stay local. Save a copy if the remote file changes. Deleting a panel page leaves remote files intact.

<details>
<summary>Authentication, SSO and multiple servers</summary>

Find your token in the URL from `jupyter server list`. For password authentication, use the password you type on the login page. A password hash won’t work.

For SSO, sign in through your browser. In DevTools → Network, copy the `Cookie` request header value for that host into **Proxy cookie**. Add a token or password if Jupyter also requires one. When the cookie expires, update it under **Manage servers → Edit**.

You can also configure multiple servers in the plugin entry in `$DSH_PROFILE_DIR/cordis.patch.yml`.

```yaml
- id: jupyterlab
  name: '@local/dsh-jupyterlab'
  config:
    name: Data Lab
    url: https://lab.example.com/lab
    token: <token>
    servers:
      - name: GPU
        url: https://gpu.example.com/lab
        password: <password>
```

| Option | Default or purpose |
| --- | --- |
| `url`, `name`, `servers` | Server URL, optional label and additional connections |
| `token`, `password`, `username`, `cookie` | Per-server credentials. A token takes precedence over a password. |
| `kernelName`, `autoStartKernel` | Start `python3` on first execution by default |
| `workingDirectory` | Project path relative to the Jupyter root. Defaults to a separate folder per conversation. |
| `requestTimeoutMs`, `executeTimeoutMs` | Request and execution timeouts of `20000` and `180000` ms |
| `maxOutputChars` | `20000` characters retained per execution |
| `artifactDirectory` | Images and PDFs go to `$DSH_HOME/jupyterlab/artifacts` |

</details>

<details>
<summary>Agent tools and limitations</summary>

The agent starts with `jupyter_status`, `jupyter_execute`, `jupyter_notebook` and `jupyter_terminal`. Ask it to add a server or manage a kernel and it can use `jupyter_status` to enable `jupyter_connect` or `jupyter_kernel` for the next step. Turning off context sync leaves tool access unchanged.

- Remote saves require writable Contents API access and a filesystem shared with the kernel. Python kernels change directories when you switch projects. Other kernels receive the path only at startup.
- Importing or exporting `.ipynb` may drop content. The panel reports losses. HTML is sanitized and widgets render statically. LaTeX and JSON rich output, code completion and debugging are unavailable.

</details>

Want DeepSeek inside JupyterLab? Install the separate [JupyterLab extension](jupyterlab/README.md).
