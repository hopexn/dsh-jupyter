# AGENTS.md — Python Jupyter Server 扩展

先读 [`../AGENTS.md`](../AGENTS.md)。本目录只负责服务端凭据、模型 catalog 和流式代理，
不执行 notebook 工具。

## 组件

- `handlers.py`
  - `ConfigHandler`：返回 has_api_key/key_source/model/api_base 等；**不能返回 key**。
  - `ModelsHandler`：代理 `/models`，做短时缓存和 OpenAI/DeepSeek 格式归一化。
  - `ChatHandler`：校验请求、注入凭据、转发 SSE。
- `config.py`：环境变量、API base、模型、token 上限、DSH 凭据读取。
- `install.py` / `dsh-jupyterlab-setup`：写 Jupyter Server 配置并链接前端。
- `tests/`：pytest；不依赖真实网络。
- `jupyter-config/`：Server 扩展启用配置。

## 安全底线

- API key 只在服务端；不得放进响应、异常消息、日志、SSE 或前端 config。
- 不得在仓库提交 `~/.dsh/.credentials.yaml`、真实 key 或用户 notebook 内容。
- 只允许 Jupyter 认证后的请求；新增端点必须继承正确的 handler 基类/鉴权。
- 不要新增任意文件读取、任意 URL 代理或 shell 执行端点。
- 上游错误可以回传可读消息，但不能附上请求头或 key。

## API/请求约束

- `_build_upstream_body` 只接受 JSON 对象、非空 messages、受限 tools。
- 模型名只允许 `alnum . _ : / -`，长度 ≤ 160。
- `reasoning_effort` 只允许 `minimal|low|medium|high|max`。
- 保留 `stream: true` 和 `stream_options: {"include_usage": true}`，用于前端
  统计 tokens/cache；这已经过真实 DeepSeek API 验证。
- 文本上限 `MAX_TOTAL_TEXT` 2 MB；不要放松，否则前端附件/历史会造成大请求。
- 不要修改前端已依赖的 endpoint 路径：
  - `/dsh-jupyterlab/api/config`
  - `/dsh-jupyterlab/api/models`
  - `/dsh-jupyterlab/api/chat`
- 模型 catalog 的 effort levels 要兼容 DeepSeek 的 `effort.supported_levels` /
  `default_level`，同时保留默认模型回退。

## 测试

在 `jupyterlab/` 目录执行：

```bash
source .venv/bin/activate
pytest -q
```

新增解析/校验逻辑时补 pytest；涉及真实网络的行为不要写进单元测试，
放到 E2E mock 或手动验证。真实 API 验证时不要将 key 写入输出。

## 打包与版本

- 版本同步 `pyproject.toml`、`dsh_jupyterlab/_version.py` 和前端 `package.json`。
- `pyproject.toml` 的 force-include 路径必须跟随版本号更新。
- wheel 必须包含：
  - labextension 静态资源
  - `jupyter-config/jupyter_server_config.d/dsh_jupyterlab.json`
  - style/tokens 构建结果
- 构建：
  ```bash
  uv build            # 正常网络
  uv build --offline  # DNS 不可用时
  ```
- 不要手改 `dist/`；发布前检查 wheel 内版本和静态文件。
