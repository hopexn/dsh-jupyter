# AGENTS.md — 文档与截图

先读 [`../AGENTS.md`](../AGENTS.md)（`jupyterlab/` 扩展约束）。

## 约束

- `README.md` 和 `README.zh-CN.md` 是同一份产品说明的双语版本；修改一个必须同步另一个。
- 两个 README 顶部都要保留语言切换行：英文入口指向 `README.md`，中文入口指向
  `README.zh-CN.md`，顺序为「English | 中文」。
- 安装包路径、版本号、环境变量、测试清单必须一致且指向当前版本。
- 截图必须反映当前 UI（Composer、模型/effort 钻取、usage 行、对话管理器）；
  不要使用旧版顶部模型栏或旧键盘提示的截图。
- 测试生成截图放 `tests/e2e/artifacts/`；`docs/images/` 只放人工挑选的文档图片。
- 不删除用户创建的 notebook 或 `.ipynb_checkpoints/`。
- 文档中的命令必须可直接执行；不要写死本机绝对路径。

## 文档索引

- [ARCHITECTURE.md](ARCHITECTURE.md)：整体架构、运行时数据流、持久化、安全边界、DSH 复用策略
- [COMPONENTS.md](COMPONENTS.md)：组件树、模块职责、状态所有权、接口、按任务定位修改点
- [DESIGN.md](DESIGN.md)：Notebook Margin 视觉方向、颜色/字体/布局/动效、明确避免的模板
- [DSH_WEB_LINK.md](DSH_WEB_LINK.md)：Jupyter 会话与 DSH Web 的边界、可行关联方案
- [TESTING.md](TESTING.md)：pytest / E2E / wheel 分层、mock 约束、验收清单
- [../README.md](../README.md)：英文安装与使用说明
- [../README.zh-CN.md](../README.zh-CN.md)：中文安装与使用说明
- [../AGENTS.md](../AGENTS.md)：本扩展的约束总览与文档索引

仓库根目录是反方向的 DeepSeek Harness 插件（在 DSH 里操作 notebook），它的文档：

- [../../README.md](../../README.md) / [../../README.zh-CN.md](../../README.zh-CN.md)：安装与使用
- [../../AGENTS.md](../../AGENTS.md)：约束与验证命令
- [../../docs/design.md](../../docs/design.md)：设计稿

## 同步要求

- 修改架构、状态流、持久化、接口、焦点/工具行为时，更新 `ARCHITECTURE.md`。
- 修改组件、菜单、Composer、状态字段、修改入口时，更新 `COMPONENTS.md`。
- 修改视觉方向、布局、颜色、字体、动效时，更新 `DESIGN.md`。
- 修改测试场景、mock、验收命令时，更新 `TESTING.md`。
- 修改 Jupyter/DSH Web 关联边界时，更新 `DSH_WEB_LINK.md`。
- 修改用户可见功能、配置、安装路径、限制时，同步两个 README。
- 文档新增/改名后，同步更新 [`../AGENTS.md`](../AGENTS.md) 的「文档索引与修改入口」。

## 常用截图

- `docs/images/hero.png`：完整侧栏 + 对话
- `docs/images/welcome.png`：DSH 风格欢迎区
- `docs/images/composer.png`：Composer + usage
- `docs/images/model-menu.png`：模型/推理等级根菜单
- `docs/images/conversations.png`：对话管理器
- `docs/images/focus.png`：编辑焦点
- `docs/images/settings.png`：连接设置

## 验证

在 `jupyterlab/` 目录执行：

```bash
python -m pytest -q
python tests/e2e/run_e2e.py
```

发布文档前确认英文和中文 README 的图片路径、版本 wheel 路径和限制说明一致。
