# AGENTS.md — 样式 / DSH tokens

先读 [`../AGENTS.md`](../AGENTS.md) 和 [`../src/AGENTS.md`](../src/AGENTS.md)。

## 约束

1. **tokens 优先**
   - 颜色、边框、阴影、圆角、字体、动效优先使用 `--dsw-*`。
   - `style/dsh-tokens.css` 是从 DSH 主题提取并作用域化的；不要改回全局
     `body` 样式，也不要把 DSH tokens 泄漏给 JupyterLab 原生 UI。
   - 明暗主题必须同时检查。DSH tokens 通过 `body.dsh-dsh-theme` +
     `data-dsh-theme` 生效。

2. **不要破坏 DSH 组件内部布局**
   - 不要覆盖 DSH Input 的 `padding`/`height` 等内部属性；用外层 wrapper
     做布局（参考 `.dsh-conversation-search` 与
     `.dsh-conversation-search-input`）。
   - 不要在 `.dsh-chat` 下给 portal 到 body 的 Modal/Menu 写样式；使用
     `.dsh-modal`、`.dsh-conversations-modal`、`.dsh-generation-menu`。
   - 需要修改 DSH 组件外观时，先加语义 class，不要靠高 specificity 的
     `.dsh-chat *` 选择器硬压。

3. **Composer 视觉**
   - 大圆角卡片、外部 usage 行；附件 chip 在 textarea 上方。
   - 模型/effort seat 在右侧，发送按钮在最右；窄侧栏下模型名截断/effort 收缩，
     不允许横向溢出。
   - 菜单背景在 JupyterLab 侧栏中使用不透明 surface，避免背后文字透出。
   - 菜单根行使用 `.dsh-generation-cell` 的左右布局；点击进入 pane，
     不要使用 DSH 右侧 submenu 样式。

4. **弹窗**
   - 弹窗需要固定 header/footer，中间 body 独立滚动。
   - 长标题 ellipsis，操作按钮不得占用标题宽度；长列表底部要有清晰滚动行为。
   - 不要用局部 `!important`；如必须，先说明原因并收敛作用域。

5. **响应式**
   - 侧栏最小宽度约 250px；检查 Composer、usage 行、对话行、搜索框、
     模型/effort 菜单。
   - 优先使用 `@container (max-width: 330px)`，不要写依赖窗口全局宽度的
     大范围 media query。

6. **中文排版**
   - UI 使用 DSH system sans 并保留 CJK fallback；不要引入外部 webfont。
   - 正文 ≥ 13px，辅助信息 ≥ 10px；不要为了紧凑把中文压到 8–9px。
   - 正文行高约 1.7；Welcome 标题约 22px/1.38。
   - 中文 prose 使用 `line-break: strict`；标题使用 `text-wrap: pretty`。
   - 对话框同样使用完整 CJK fallback；不要只改 `.dsh-chat`。

7. **可访问性**
   - 按钮必须有 `aria-label` 或可见文本；截断文本用 `title` 提供全文。
   - 焦点可见：输入框焦点环必须在圆角外层，不能在内部 input 出现方形 outline。
   - 遵守 `prefers-reduced-motion`。

## 验证

改动样式后，在 `jupyterlab/` 目录执行：

```bash
source .venv/bin/activate
npm run build:prod
python tests/e2e/run_e2e.py
```

并在浏览器中检查浅色/深色、450px/250px 侧栏、菜单打开状态，以及
`docs/images` 截图是否需要更新。
