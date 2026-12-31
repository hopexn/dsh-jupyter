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
3. Under **Add server**, choose how to connect.
   - **Local server** — Find the port, click **Use details**, review the name and authentication method, then click **Verify and add**. Leave the token field blank to use an available local token. If you change the address, enter credentials for the new address.
   - **Manual entry** — Enter your JupyterLab URL (for example, `https://lab.example.com/lab`), choose a password, token or proxy cookie, and click **Connect**.
4. Click **Notebook** beside the composer and select a server. Enter `print(2 + 3)` and press `Shift+Enter`. You should see `5`.

You can also ask the agent to use a connected server. For example:

> Read `data/raw/traffic.csv` in this project. Plot daily visits and leave the code and chart in the current notebook.

## Using Notebook

All chats in a DSH project share the notebook list, active page, saved cells and run history. Switching, closing, renaming or deleting a page affects the other chats in that project. On first use, pages from older chats are merged and duplicate names are numbered. Chats outside a project stay separate.

- **Create a file** with **+ New**. Enter a name in the dialog. The extension `.ipynb` is added automatically. Browse folders, click a breadcrumb to go back, or select **Enter folder path** to type a project-relative directory. Check the preview and click **Create**. Missing directories are created. Existing files are protected. The initial scratch page and older pages still work without creating project files.
- **Save edits** or run a cell to update the local file. If another chat changes the same cell, compare the saved version and choose whether to keep your draft. If the file changes outside DSH or disappears, writes pause. Export your edits separately. Renaming or deleting a page leaves the files on disk untouched.
- **Continue in a new chat** by opening **Notebook**. Ask the agent to list, switch or edit project notebooks. Click or focus a cell before sending a message. Smart sync includes its number, type, saved source and output excerpts. Compact includes only its identity and status. The agent sees a warning about unsaved edits. Draft text stays in the tab.
- **Tool descriptions and new notebook context** are available only while the notebook panel is visible in that chat. Hiding it pauses delivery. Previous messages remain in the conversation. With sync off, you can still use tools and manually quote cells.

Pages on one server share a kernel within a conversation. Each chat has its own kernel by default. To recreate variables behind saved results, rerun the relevant cells or attach to the existing kernel.

| Task | How |
| --- | --- |
| Edit and run | `Shift+Enter` runs and exits editing. `Ctrl/Cmd+Enter` runs in place. `Ctrl/Cmd+S` saves. **Run all** saves drafts on the current page first. |
| Review agent edits | Agent runs appear as cells. Click **Changed** to compare lines, then **Keep** or **Undo** the edit. |
| Manage pages | Click the page name to switch or reopen a notebook. Use **⋯** to rename, close or delete it. Open up to 12 pages per project. |
| Open and save | ↑ imports and ↓ exports `.ipynb` files. Click the folder at the bottom to select a remote project, open a copy or save now. |
| Control context | Click **Context sync** to preview or remove queued items. Smart includes code and output excerpts. Compact sends status and errors. Off stops automatic updates. |
| Quote a cell | Click the quotation marks to include saved code or Markdown. Save drafts first. Use **Quote output** or **Quote error** below a result to include that run. |

### Choose cells to run and manage the queue

Click a cell, then open the arrow beside **Run all**. Choose **Through** or **From** to include the focused cell and the code above or below it. You can also clear the selection and check individual cells. Confirm to save only the checked drafts and execute them in page order. The list skips Markdown and blank cells.

**Stop on error** is on by default in this dialog. Uncheck it to continue after errors. Clicking **Run all** directly saves all drafts on the page and continues after errors. If a pending cell in a reviewed selection changes, moves or disappears, the sequence stops so you can review it again.

- Expand **Run queue** to see progress. **Skip** removes a pending step from the batch. **Stop after this cell** lets the current step finish.
- **Cancel queued run** withdraws a waiting panel request while earlier jobs continue. Withdrawing the current step of a batch also stops the remaining steps. **Interrupt** stops running code and can affect other users of a shared kernel.

### Check progress and revisit a run

You can submit several different cells in succession. **Preparing** covers connection and project setup. **Queued** means another request is ahead of this one. **Running** means the request has been sent to the kernel. The result shows execution time, server and kernel ID. Wait time includes preparation and queueing. Waits under 100 ms are visible in history. After switching servers or kernels, check the original environment shown next to older results.

Click **History** below the code and select a run to inspect its source and results or quote an error. Save your draft before confirming **Restore code**. This replaces only the saved source. It never runs the code or rolls back outputs, variables or files.

History stays on this machine. Each cell retains up to five runs within a 1 MiB budget per page. The oldest entries expire first. Long entries show excerpts, and incomplete code cannot be restored. Clearing outputs preserves history. **Clear history** removes the cell’s saved runs. Remove any queued references separately. Exported `.ipynb` files exclude history.

### Enlarge and compare charts

Click an output image to enlarge it. Use the toolbar or `+` and `-` to zoom, `0` to fit and `Esc` to close. Click **Pin image**, rerun the cell and pin the new plot. Click the pin at the bottom to compare them. You can also pin an image from history.

On supported Harness versions, right-click a stored image or use **Image actions** to copy or download it. Open an image in a task preview to see it full size.

Pin up to four distinct static images across pages in the same conversation. Pins survive reloads in this tab. A chart may become unavailable if its image leaves the cache.

### Use variables from JupyterLab

1. In JupyterLab, run a notebook and leave the kernel running.
2. In the DSH Notebook panel, select the same server. Click the kernel status at the bottom, choose the file path, review the affected pages and click **Connect**. The target kernel must be idle.
3. When **Shared kernel** appears, try asking “List the Python variables, identify the DataFrames and show me the column names and types in df.”

All pages on that server in this conversation use the selected kernel. They share variables and the kernel’s working directory. The documents and unsaved edits remain separate. DSH saves panel copies in the DSH project. If the save target is the selected JupyterLab file, autosave pauses. Save a copy to continue. An interrupt affects other clients. Click the kernel status and choose **Disconnect** to leave the JupyterLab kernel running. Switching also leaves the previous DSH kernel running. If a shared kernel disappears, reconnect or disconnect before running again.

The agent can inspect an existing idle Python kernel without adding cells. The list includes names, types and shapes. A named DataFrame also returns names and types for its first eight columns. Request a preview of a specific variable for up to five rows and eight columns. Variable names, column names and requested samples enter the conversation.

### Browse variables and DataFrames

Click **Variables** at the bottom of the notebook to search public variables by name or type. The list shows names, types and shapes. Select an item to request a small sample. Browsing requires a connected, idle Python kernel. It never starts a kernel, inserts a cell or automatically sends samples to the agent.

Click a pandas DataFrame to open a read-only table. After running a single name such as `df` and getting a table, you can also click **Open live table** below the output. The table reads the **current value** in the kernel, which may differ from the saved output. Refresh after changing the variable in JupyterLab.

- Click a column name to cycle through ascending, descending and original order. Search matches literal text across all rows in the visible columns, ignoring case. Click the funnel beside a column name to limit the search to that column.
- Page through rows and columns independently. Expand the table or copy the visible page with headers and index. Sorting and filtering preserve the original index and leave the variable unchanged.
- Long values are shortened and large pages may shrink. Sorting and filtering together can scan up to 100,000 values, subject to a text limit. If you hit the limit, remove sorting, filter just one column or page through the original table.

### Check data quality

In **Variables**, open a pandas DataFrame and click **Data quality** at the top right of the table. This inspects the original frame in the kernel, independent of the table filter and sort order. Closing the dialog preserves the table view. Inspection leaves the frame and execution counter unchanged and keeps results out of automatic agent context.

- **Columns** shows the missing percentage, distinct non-missing count and distribution for each column. Expand a numeric column for its mean, median, quartiles, histogram and outlier count. Values below Q1 − 1.5 × IQR or above Q3 + 1.5 × IQR are flagged, where IQR is the difference between the upper and lower quartiles. Expand a categorical column for up to five frequent values and their counts.
- **Correlations** ranks column pairs by the absolute value of Pearson’s r. Each pair uses only rows with two finite values. The paired count appears as `n`. A dash indicates fewer than two pairs or a constant column. Use **Compare with** to keep one column selected as you page through other numeric columns.

For frames over 10,000 rows, all statistics use an evenly spaced sample of 10,000 rows. Wide frames show up to 10 columns per page. Infinite values are counted separately and excluded from numeric summaries. Unsupported objects are flagged. Very large text columns may exceed the analysis limit. Click **Refresh analysis** after editing data in another client.

### Trace cell dependencies

Click **Dependencies** at the bottom of the notebook. Choose a cell number to see its inputs, direct consumers and indirectly affected cells. Click a linked number to jump to its source. Orange dots mark cells worth checking before rerunning.

Click **Rerun with dependents** to preselect this cell and its direct and indirect consumers. Review the checked cells, especially any that write files or have other side effects. Check additional cells if you need to set up upstream variables, then click **Run selected**.

Analysis runs locally on the current page’s Python code in document order, including unsaved drafts. It never runs cells automatically. Dynamic code, variables from other pages and out-of-order execution can make the result incomplete.

### Recover variables and diagnose errors

Open **Notebook tools → Recovery & diagnosis** next to Export, or choose **Review upstream run** in Dependencies. Select the target cell to see its upstream chain, past durations, results from other kernels and possible side effects. Review the selection before running. Code may write files or train a model again.

An idle Python kernel can check up to 100 names and show types, shapes and the first eight DataFrame column names. Missing names may be local. Without a running kernel you can still plan from saved source. Check dynamic code, cross-page state and external files manually.

Click **Diagnose** below an error for suggestions. **Quote for repair in next message** queues the run source, error and diagnostic summary. Preview or remove the reference before asking the agent to fix the error in your next message.

### Review agent edits and restore source

In **Notebook tools → Review**, expand additions, edits and deletions on this page. Accept or undo individual changes or a whole turn. Acceptance removes the review record. Later edits block undo of the affected changes. Review retains up to eight groups per page within 2 MiB, dropping the oldest first.

Enter a name and click **Save checkpoint** to keep sources and cell order. Confirming **Replace page** saves the current source before restoring the selected checkpoint. The newest five snapshots share a 2 MiB limit. Both undo and restore update linked notebook files. Rebuilt cells lose displayed outputs. Variables and file operations performed by running code remain unchanged.

### Generate pandas code and compare profiles

Click **Transform** in a DataFrame and add up to 20 ordered steps using visible text column names. Filter, sort, deduplicate, handle missing values, rename, convert or drop columns, group, pivot or plot. Steps start from the complete live frame, independently of grid filters and sorting. Use unique column names and correct shortened or non-text labels manually.

Click **Insert code** and review the steps, labels and target before running. The code copies the original, assigns to `result` (or `result_copy` for a frame named `result`) and previews 20 rows. Charts require a pandas plotting backend.

In **Data quality**, click **Set baseline**. Refresh after cleaning or inspect another frame on the same page and kernel. Compare shape, missing rates, unique counts, outliers, medians and means by column name. The baseline stays in panel memory. Each profile uses its own column window and sample.

### Track experiments, inspect resources and export reports

- Select a run in cell **History** and click **Save experiment**. Leave fields blank, enter JSON objects, or enter comma-separated variable names and click **Read current scalars**. Each field supports up to 20 entries. Live capture reads finite numbers and booleans from the current idle Python kernel. Values may differ from those at run time.
- **Notebook tools → Experiments** compares runs, shows snapshots, inserts complete source as a new cell and lets you quote parameters and metrics for the agent. Each page holds up to 30 records within 2 MiB independently of run history. Excerpts may be shortened and images depend on the local cache. Experiments, reviews and checkpoints stay in the local project mirror and are excluded from `.ipynb`.
- **Resources** shows CPU and memory (requires `psutil`), working volume usage and memory for up to 16 NVIDIA GPUs (requires `pynvml`) on the kernel host. Optional 10-second refresh samples only while this tab is open and Python is idle.
- **Export report** lets you select saved cells, hide code and download HTML or Markdown. Static results can embed up to 24 MiB of PNG, JPEG, GIF and WebP images. Check stale or sensitive results before sharing. Hiding code leaves output visible.

### Browse and transfer remote files

Click the folder at the bottom and browse **Project files** on the active server. Click a filename to preview UTF-8 text or open a separate copy of a `.ipynb` notebook. Right-click a file or click **⋯** to download it. To upload, enter the destination folder and click **Upload file**. Existing files are protected. Use the toolbar’s import action for `.ipynb` files.

For example, open `data/raw`, upload `traffic.csv` and choose **⋯ → Insert Python code**. This adds a pandas reader at the end of the notebook. Review the path, dependencies and variable names before running it. Adjust the project-relative path if you changed the working directory manually. This action is hidden for shared and non-Python kernels.

Each directory shows up to 500 entries and omits hidden paths. Upload, download and text preview support files up to 8 MiB. Text previews show the first 16 KiB and stay out of automatic agent context.

### Quote a run

Select references across pages, then ask a question in chat. Click a reference at the bottom to preview it or **×** to remove it. References go to the agent at its next step and never start a conversation. They work with automatic sync off and survive changes to the sync mode.

References capture excerpts at the time you click. Outputs and errors include the code that produced them when available, even after edits. Older files with missing execution details are marked accordingly. Images are described by type only. You can quote multiple runs of the same cell.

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

In the left sidebar, find notebooks by server, project or conversation. Click a name to preview code and output, or edit in any chat in the same project. Runs started here use saved code and exclude drafts.

![Notebook tasks, run status and server kernels in Jupyter Manager](docs/images/manager-en.png)

Kernels keep running after a conversation ends. Use **Server kernels** to interrupt, restart or shut down a kernel. Restarting or shutting down clears variables for all attached clients.

Opening **Manage servers** checks for Jupyter servers running under your account on the DeepSeek Harness machine and reachable at `127.0.0.1`. Discovery and **Use details** leave saved connections unchanged. Click **Check again** if you start Jupyter later. Enter the address manually if Jupyter uses a different runtime directory or listens only on another address. If a saved server's token changes after a restart, update it under **Edit**.

## Connections and data

- **Network** — DeepSeek Harness needs direct access to the server. The plugin provides no SSH tunnel or port forwarding.
- **Credentials** — Connections survive restarts. Credentials added at runtime are stored in plaintext in `$DSH_HOME/jupyterlab/servers.json` (mode `0600`). Profile credentials are also plaintext.
- **Remote saves** — New project files connected to Jupyter keep a copy under `DSH/projects/workspace-<id>/notebooks/` on the server, independent of the kernel working directory. Click the folder at the bottom to see its path and sync status. Chats without a project use `DSH/projects/session-<id>/`. Save a copy if the remote file changes. Deleting a panel page leaves remote files intact.

<details>
<summary>Authentication, SSO and multiple servers</summary>

Find your token in the URL from `jupyter server list`. For password authentication, use the password you type on the login page. A password hash won’t work.

For SSO, enter the Jupyter address and select **Proxy cookie only**. If Jupyter also requires a password or token, select that method and expand **How do I get the cookie?**

1. Click **Open Jupyter in your browser**, sign in and wait for the workspace to load.
2. In Chrome or Edge, press F12 (⌘⌥I on Mac) to open DevTools. Select **Network** and reload Jupyter.
3. Select a successful request to your Jupyter site, such as `api/sessions`. Find `Cookie` under **Headers → Request Headers**.
4. Paste the full value (e.g. `a=…; b=…`) into **Proxy cookie**, check the address and optionally click **Check cookie** to test access with the cookie alone. This does not save the connection. Omit the `Cookie:` prefix and avoid the response header `Set-Cookie`.

5. Click **Connect** or **Save**. If the server also requires a password or token, the cookie check may fail. You can still connect with both credentials.

Cookies grant access. Keep them out of chats and screenshots. When the cookie expires, replace it under **Manage servers → Edit** and save.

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
| `workingDirectory` | Project path relative to the Jupyter root. Defaults to a separate folder per DSH project. |
| `requestTimeoutMs`, `executeTimeoutMs` | Request and execution timeouts of `20000` and `180000` ms |
| `maxOutputChars` | `20000` characters retained per execution |
| `artifactDirectory` | Images and PDFs go to `$DSH_HOME/jupyterlab/artifacts` |

</details>

<details>
<summary>Agent tools and limitations</summary>

While the panel is visible the agent starts with `jupyter_status`, `jupyter_execute`, `jupyter_notebook` and `jupyter_terminal`. Ask it to add a server or manage a kernel and it can use `jupyter_status` to enable `jupyter_connect` or `jupyter_kernel` for the next step. Use `jupyter_notebook` with `list` to see project pages, `switch` with `name` to activate one or `create` to start a new one. The agent chooses a descriptive filename and supplies the project-relative `path` itself. It follows existing notebook locations or uses `notebooks/` by default. You can specify a name or folder in your request.

- Remote saves require writable Contents API access. Kernels started by DSH need a filesystem shared with the server. DSH changes the Python working directory when you switch projects. Other kernels receive the path only at startup. Attaching to an existing kernel preserves its working directory.
- Importing or exporting `.ipynb` may drop content. The panel reports losses. HTML is sanitized and widgets render statically. LaTeX and JSON rich output, code completion and debugging are unavailable.

</details>

Want DeepSeek inside JupyterLab? Install the separate [JupyterLab extension](jupyterlab/README.md).
