# 测试与验收说明

本文档说明测试分层、现有覆盖、mock 约束以及新增功能应补充哪些验证。
测试代码约束见 [tests/e2e/AGENTS.md](../tests/e2e/AGENTS.md)。

## 1. 测试分层

```text
pytest（dsh_jupyterlab/tests/）
  ├─ config 解析 / API base / models url
  ├─ ChatHandler 请求体校验 / model + effort / stream_options
  └─ 不访问真实网络

Playwright E2E（tests/e2e/run_e2e.py）
  ├─ 真实 JupyterLab + 浏览器
  ├─ 确定性 mock DeepSeek（SSE + tool calls + usage）
  └─ 验证原生编辑、工具、焦点、对话、附件、usage

Wheel/打包检查
  ├─ dist 版本与静态资源
  └─ 干净环境安装/浏览器冒烟（发布前）
```

## 2. 常用命令

在仓库的 `jupyterlab/` 目录执行（从仓库根目录先 `cd jupyterlab`）：

```bash
source .venv/bin/activate   # 必须：本目录 .venv（jupyterlab 4.5.x），不要用系统 jupyter

npx tsc --noEmit
npm run build:prod
pytest -q
python tests/e2e/run_e2e.py

# 构建（DNS 不可用时）
uv build --offline
```

`pyproject.toml` 的 pytest 配置将本包目录放在导入路径首位，确保测试使用当前检出的
Server 扩展，即使虚拟环境已安装另一个工作目录的可编辑版本。

`npm run build:prod` 调用 `.venv` 里的 `jupyter labextension build`；PATH 上是系统
jupyter（如 miniconda 的 4.6.4）时会去解析 `@jupyterlab/core-meta` 4.5.x，离线或限流
时 403，看起来像网络问题，其实是环境问题。

## 3. E2E 场景（当前）

`tests/e2e/run_e2e.py` 使用 mock 场景：

| Marker | 行为 | 验证点 |
|---|---|---|
| `E2E_INSERT_RUN` | 第 1 轮 insert_cell，第 2 轮 execute_cell，第 3 轮文本 | 工具卡片、真实 cell、Command 模式、usage |
| `E2E_CONFLICT` | 延迟后 update code1；用户先手动修改 | `stale_cell`、用户源码保留 |
| `E2E_FOCUS` | 纯文本回复 | `<user_focus>` 的 recent editing/cell id |
| `E2E_ATTACH` | 纯文本回复 | 附件进入 `<attached_files>` / transcript |
| `E2E_EMPTY` | 结束流但不返回文本或操作，随后发送普通消息 | 错误提示可见，允许重试，下一次请求排除失败回合 |
| 其他 | 短文本回复 | 基础对话/持久化/菜单 |

E2E 还覆盖：

- 原生双击 → Esc → Shift+Enter；
- Composer 模型/effort 钻取（根行点击进入，不是右侧子菜单）；
- 长对话标题不溢出；
- 对话搜索、行内重命名、删除；
- 页面刷新后的 active thread、消息、附件、usage、model/effort；
- 无 pageerror / console error（静态 404 除外）；
- 打开中的 notebook 在文件浏览器内改名后，当前对话、消息、刷新恢复都保留。
  该场景会触发 JupyterLab 4.5 自身 notebook content-visibility observer 的已知
  页面错误（`jlab_core`，不是扩展代码），E2E 只过滤这一条并保留其他错误。

## 4. Mock 约束

`tests/e2e/mock_deepseek.py` 必须：

- 只监听 `127.0.0.1` 随机端口；
- 只支持 `/models` 和 `/chat/completions`；
- 每个 SSE 响应最后带 `usage` chunk：
  `prompt_tokens/completion_tokens/total_tokens/prompt_cache_hit_tokens`；
- 不依赖真实 API Key、网络或 DSH 凭据；
- 保持确定性；新增场景用稳定 marker，不要依赖模型自由生成。

## 5. 新功能需要补什么

| 改动 | 必补 |
|---|---|
| Composer/菜单/布局 | E2E 选择器 + 窄宽度手测；必要时截图 |
| 新模型/effort 行为 | mock `/models`、菜单点击、请求体断言（mock.requests） |
| usage 新指标 | mock usage 字段 + E2E 断言 + 刷新恢复 |
| 附件新类型/限制 | 文件上传用例、错误路径、model context 断言 |
| 新工具 | 工具未授权/成功/失败路径、E2E 真实 cell 操作 |
| 持久化变更 | 刷新后恢复用例、旧 payload 兼容 |
| notebook 路径/改名 | 文件浏览器改名 + 刷新新路径 + 多对话保留 |
| Server API/代理 | pytest 请求体校验；真实 API 手测（不打印密钥） |
| 打包/版本 | wheel 版本、静态资源、安装检查 |

## 6. 手工 UI 检查清单

- 450px 和约 250px 右侧栏宽度；
- 浅色/深色主题；
- Composer 无横向溢出，usage 可换行；
- 模型/effort 根菜单两行、点击进入、返回可用；
- 对话弹窗长标题不溢出，长列表 header/footer 固定；
- 编辑器焦点：编辑 cell 后 AI 不抢焦点、不切模式；
- 附件 chip 可删除，发送后 transcript 可见；
- 刷新页面后对话/附件/usage/model/effort 恢复。

## 7. 发布前

1. 版本同步 `package.json`、`pyproject.toml`、`_version.py`、`README.md`/`README.zh-CN.md`。
2. `npm run build:prod`，确保 labextension 是最新资源。
3. `uv build --offline`（或正常 `uv build`）。
4. 检查 wheel：
   - labextension 版本
   - jupyter server config
   - DSH tokens
   - 当前 UI 选择性标记（如 `usage-bar`）
5. 干净环境安装并启动一次 JupyterLab。
6. 最后再跑 pytest + E2E。

## 8. 已知范围

- E2E 不调用真实 DeepSeek；真实 API 只在手动验证时使用。
- 图片/PDF/二进制附件、跨设备同步、后台 Agent runtime 不在当前测试范围。
- 测试截图放 `tests/e2e/artifacts/`；文档截图放 `docs/images/`。


## 9. 反向插件（仓库根目录）

反方向插件在仓库根目录，不在本目录的测试链路里，本文不重复它的测试细节（根插件后来
重写过，旧命令与目录结构已经失效）。它的测试入口、约束和已知边界见：

- [`../../AGENTS.md`](../../AGENTS.md) — 「验证」一节：离线套件、需要真服务器的两条，
  以及 `jupyterlab/` 自己的验收入口
- [`../../docs/design.md`](../../docs/design.md) — §9 测试地图：每个模块对应的测试文件
