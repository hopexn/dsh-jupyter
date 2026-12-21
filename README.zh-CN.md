# JupyterLab for DeepSeek Harness

[English](README.md) · 简体中文

在 DeepSeek Harness 里连接 Jupyter 服务器，和模型共用一个内核。你可以在 **Notebook** 中修改代码、查看图表，也可以在下方的**远程终端**里检查文件。运行环境在服务器上，本地无需安装 Python。

<img src="docs/images/notebook-zh.png" width="640" alt="Notebook 中的访问量趋势图和下方查看 CSV 数据的远程终端">

## 快速开始

1. 下载或克隆本仓库，在 DeepSeek Harness 会话中安装插件，把路径替换为仓库根目录。

   ```text
   plugin_manager { action: "install_bundle", target: "<仓库路径>" }
   ```

2. 首次安装后重启应用，打开左栏 **Jupyter 管理 → 管理服务器**。
3. 填入 JupyterLab 地址（如 `https://lab.example.com/lab`），选择密码、令牌或代理 Cookie，点击**连接**。
4. 点击输入框旁的 **Notebook**，选择服务器。输入 `print(2 + 3)`，按 `Shift+Enter`，看到 `5` 即可开始。

也可以直接让模型使用已连接的服务器。例如：

> 读取项目里的 `data/raw/traffic.csv`，按天画出访问量趋势，把代码和图表留在当前 Notebook。

## 使用 Notebook

同一会话中，连接到同一服务器的页面共享内核和项目目录。切换页面后，已定义的变量仍然可用。

| 操作 | 用法 |
| --- | --- |
| 编辑与运行 | `Shift+Enter` 运行并退出编辑，`Ctrl/Cmd+Enter` 原地运行，`Ctrl/Cmd+S` 保存。**全部运行**会先保存当前页草稿。 |
| 审阅模型改动 | 模型执行的代码会出现在单元格中。点击改动标记查看逐行差异，选择保留或撤销。 |
| 管理页面 | 点击页名切换或重新打开页面，点 **⋯** 重命名、关闭或删除。每个会话最多同时打开 12 页。 |
| 打开与保存 | ↑ 导入、↓ 导出 `.ipynb`。点击底部文件夹选择远程项目、打开文件副本或立即保存。 |
| 控制上下文 | 点击底部**上下文同步**，预览或移除待发送内容。智能模式包含代码和输出摘录，精简模式发送状态和错误，关闭后停止自动同步。 |

### 远程终端

点击左下角 **`>_`** 展开终端。已有终端时激活第一个，没有时自动创建。点击 **＋** 新建，拖动分隔条调整高度。

- **隐藏**会保持连接，后台输出继续更新。刷新后可重新连接，历史输出可能不完整。
- **× 会立即结束远程 Shell**，所有共享该终端的人都会断开。面板不会自动同步终端内容。模型执行命令时，命令期间的输出会返回对话，包括共享终端中同时出现的内容。
- 服务器需启用 Jupyter 终端并允许 WebSocket 连接。Shell 所在环境和工作目录可能与内核不同。

### 让模型运行远程命令

可以直接说「列出已连接的 Jupyter 服务器」，再说「在 GPU 服务器上运行 `pwd` 和 `nvidia-smi`，保留终端」。模型通过 `jupyter_status` 查地址，通过 `jupyter_terminal` 运行命令。未指定服务器时优先使用当前 Notebook 的连接，其次使用默认连接。

- `list` 列出终端。`create` 或不带名称的 `exec` 新建终端。指定同一服务器和终端名可保留目录和环境变量。模型只能操作本次对话创建且仍连接的终端。
- `exec` 适用于 POSIX 兼容 Shell 的非交互命令。默认等待 10 秒，超时后命令继续运行。`read` 查看最近一次命令的输出末尾和退出码。`interrupt` 发送 Ctrl+C，若无法确认结束，请检查面板或用 `close` 结束该终端。
- 在对应服务器的终端面板刷新列表，按名称选择即可查看和接管。避免同时输入命令或在共享终端中输入密钥。断线或重启后，远程终端可能仍在运行，可从面板关闭。

### Jupyter 管理

在左栏按服务器、项目或对话查找 Notebook。点击名称预览代码和输出，或返回原对话继续编辑。管理页运行的是已保存的代码，不包含草稿。

![Jupyter 管理中的 Notebook 任务、运行状态和服务器内核](docs/images/manager-zh.png)

结束对话后内核仍会运行。可以在**服务器内核**中中断、重启或关闭内核。重启和关闭会清空变量，影响所有连接到该内核的客户端。

## 连接与数据

- **网络**：DeepSeek Harness 必须能直接访问服务器。插件不提供 SSH 隧道或端口转发。
- **凭据**：连接会跨重启保留。运行时添加的凭据以明文存入 `$DSH_HOME/jupyterlab/servers.json`（权限 `0600`）。配置文件中的凭据也是明文。
- **远程保存**：首次保存或运行时，默认创建 `DSH/projects/session-<id>/`。保存的代码和运行结果会同步到 `notebooks/`，草稿保留在本地。遇到远程冲突时请另存副本。删除面板页面不会删除远程文件。

<details>
<summary>认证、SSO 与多服务器配置</summary>

令牌可从 `jupyter server list` 的 URL 中取得。密码应使用登录页输入的原始密码，不能使用哈希值。

使用 SSO 时，先在浏览器登录，再从开发者工具的网络请求头中复制该站点的 `Cookie` 值，填入**代理 Cookie**。若 Jupyter 还要求认证，可同时填写令牌或密码。Cookie 过期后，在**管理服务器 → 编辑**中更新。

也可以在 `$DSH_PROFILE_DIR/cordis.patch.yml` 的插件条目中配置多台服务器：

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

| 配置项 | 默认值或说明 |
| --- | --- |
| `url`、`name`、`servers` | 服务器地址、可选显示名称、其他服务器列表 |
| `token`、`password`、`username`、`cookie` | 按服务器配置，令牌优先于密码 |
| `kernelName`、`autoStartKernel` | 默认首次执行时启动 `python3` 内核 |
| `workingDirectory` | 相对 Jupyter 根目录的项目路径，默认按会话隔离 |
| `requestTimeoutMs`、`executeTimeoutMs` | 请求和执行超时分别为 `20000`、`180000` 毫秒 |
| `maxOutputChars` | 每次执行保留 `20000` 个字符 |
| `artifactDirectory` | 图片和 PDF 默认保存到 `$DSH_HOME/jupyterlab/artifacts` |

</details>

<details>
<summary>模型工具与使用限制</summary>

默认提供查看状态（`jupyter_status`）、执行代码（`jupyter_execute`）、读写单元格（`jupyter_notebook`）和远程终端（`jupyter_terminal`）。需要添加服务器或管理内核时，直接告诉模型即可。模型通过 `jupyter_status` 按需启用 `jupyter_connect` 或 `jupyter_kernel`，下一步即可调用。关闭上下文同步不影响工具使用。

- 自动保存需要可写的 Contents API，服务器和内核需共享文件系统。Python 内核会在切换项目时更新工作目录，其他内核只在启动时接收路径。
- `.ipynb` 导入导出可能丢失部分内容，面板会提示。HTML 会经过清洗，交互组件仅显示静态内容。暂不支持 LaTeX、JSON 富输出、代码补全和调试。

</details>

想在 JupyterLab 内使用 DeepSeek？请安装独立的 [JupyterLab 扩展](jupyterlab/README.zh-CN.md)。
