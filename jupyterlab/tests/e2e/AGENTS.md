# AGENTS.md — 浏览器 E2E

先读 [`../../AGENTS.md`](../../AGENTS.md)（`jupyterlab/` 扩展约束）与本文档。E2E 必须**完全离线、可重复**，不调用真实 DeepSeek。

## 约束

1. **mock 确定性**
   - `mock_deepseek.py` 是唯一模型后端；支持 `/models` 和
     `/chat/completions` SSE。
   - 场景用 prompt 标记识别（`E2E_INSERT_RUN`、`E2E_CONFLICT`、
     `E2E_ATTACH`、`E2E_FOCUS`），不要依赖真实模型措辞。
   - SSE 末尾必须带 usage chunk（含 prompt/completion/total/cache），用于
     验证用量统计。
   - 新增场景时尽量只修改 mock 和测试函数，不引入外部服务。

2. **隔离与清理**
   - 每次测试用临时目录作为 Jupyter root；用 free port 启动。
   - 测试结束终止 Jupyter/mock；错误时也要清理。
   - 不删除仓库中的用户 notebook、`.ipynb_checkpoints/` 或 `Untitled.ipynb`。
   - 不向真实 API 发请求；不读取 `~/.dsh` 凭据。

3. **截图**
   - 测试截图只放 `tests/e2e/artifacts/`，不要覆盖 `docs/images/`。
   - `docs/images/` 是人工挑选的文档截图；更新时需要同步中英文 README。
   - 截图里尽量使用自然的中文内容，不出现临时 `E2E_` 标记（文档截图另行生成）。

4. **必测回归**
   - 原生：双击 → `Esc` → `Shift+Enter`。
   - Composer：模型/effort 钻取（点击根行进入选项，不是右侧子菜单）、圆形发送、
     窄宽度无横向溢出。
   - 附件：chip 显示、发送按钮可仅凭附件启用、内容进入模型请求和 transcript、
     刷新后保留。
   - 焦点：`<user_focus>` 含最近编辑 cell；工具不会抢焦点。
   - 工具：插入/执行真实 cell；stale write 被拒绝。
   - 对话：搜索、行内重命名、长标题不溢出、切换、刷新恢复、删除。
   - usage：轮/步/tok/s/缓存命中/上下文出现，刷新后保留。
   - 浏览器无 pageerror/console error（忽略静态 404）。

5. **选择器**
   - 优先使用稳定 `data-testid`（`model-trigger`、`file-input`、
     `send-button`、`usage-bar`、`conversation-trigger` 等）。
   - 不要依赖视觉位置或临时 CSS module 类名。
   - 菜单用例要等子菜单/pane 真正可见再点击；hover 后操作按钮有 120ms fade。

6. **运行**

在 `jupyterlab/` 目录执行：

```bash
source .venv/bin/activate
python tests/e2e/run_e2e.py
```

失败时先看完整 Playwright 断言和 Jupyter 日志；不要通过放宽断言掩盖真实 UI 问题。
修复后重跑完整套件，并确认没有遗留 Jupyter/mock 进程。
