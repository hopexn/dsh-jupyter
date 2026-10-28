# 视觉方向：Notebook Margin

本文档记录当前前端的设计方向，避免后续 UI 改动退回通用 AI/SaaS 模板。
它是 [COMPONENTS.md](COMPONENTS.md) 的视觉补充，不改变产品约束。

## 1. 设计判断

产品不是“聊天工具 + Notebook 插件”，而是：

> 一个在 Notebook 页边工作的协作者。

用户的主任务是编辑、执行和理解代码；侧栏是页边注，不是第二个工作台。
因此视觉要让出注意力，只在“当前输入 / 当前回合”上用力。

- 目标用户：数据分析师、研究者、写代码的开发者。
- 场景：JupyterLab 右侧窄栏，450px 正常、约 250px 最窄。
- 主 job：让用户看清 AI 正在读/改哪一个 cell，知道自己在编辑什么，并方便地发出下一句。
- 设计关键词：页边、执行痕迹、克制的蓝色、可读、可触摸。

## 2. 方向：Notebook Margin

### 颜色

只使用 DSH tokens，不引入独立品牌色：

- 底：`--dsw-alias-bg-layer-1/2`（侧栏/卡片）
- 墨：`--dsw-alias-label-primary/secondary/tertiary`
- 唯一主动色：`--dsw-alias-state-business-primary`（DeepSeek 蓝）
- 状态色只用于状态：成功绿、警告琥珀、错误红
- 不用暖米色 + 陶土色、纯黑 + 荧光绿、紫色渐变等模板配色

蓝色只承担三类信息：

1. 当前 Notebook/当前回合的页边线
2. 输入框焦点与发送动作
3. 当前编辑 cell 的焦点提示

### 字体

- UI/正文：DSH 的 system sans，并追加完整 CJK fallback：
  `PingFang SC` → `Hiragino Sans GB` → `Source Han Sans SC` →
  `Noto Sans CJK SC` → `Noto Sans SC` → `Microsoft YaHei`。
- 不引入外部 webfont；保持 DSH 的字体语感，只改善中文回退和字号。
- 只有**执行/度量语义**使用等宽：`[ ]`、usage 数字、代码、cell id。
- 层级靠字号、字重、间距，不靠全大写 eyebrow 或彩色单字。
- 中文正文启用 `line-break: strict`，避免标点悬挂在错误行首；标题/导语使用
  `text-wrap: pretty`。

当前字号：

- Welcome 标题 `22px / 1.38 / 500`，居中，字距 `-0.2px`
- Welcome 导语 `12.5px / 1.75`，居中
- 正文/对话 `13.5px / 1.72`
- 用户输入块 `13px / 1.7`
- Composer `13.5px / 1.65`
- 辅助信息 `10–12px`，最小不使用 9px 以下中文

### 布局

```text
┌ 侧栏 ────────────────────────────┐
│ brand                            │
│ notebook · focus                 │
│ conversation title               │
│                                  │
│            ⌁ 鱼标                 │
│     探索这一页 Notebook           │  ← DSH-like hero
│     编辑器仍然归你……              │
│     [ 分析当前 Notebook ]         │  ← 唯一起始动作
│                                  │
│  □  用户输入（蓝色页边注）        │  ← 16px margin rail
│  ■  DeepSeek                     │
│  │  reasoning / tools / answer   │
│  │                               │
│  ┌ composer ──────────────────┐  │
│  │ +                 V4.1 ⌄  ↑ │  │
│  └────────────────────────────┘  │
│  轮/步 · tok/s · cache · context │  ← mono telemetry
└──────────────────────────────────┘
```

- Welcome 对齐 DSH hero：居中鱼标 + 22px 标题 + 导语 + 单一行动，而不是功能目录。
- 只保留一个起始动作「分析当前 Notebook」；其余入口交给 Composer，避免欢迎页堆选项。
- 消息左侧有 16px 页边轨道：
  - 用户：空心蓝色方块 + 蓝色左边注块
  - 助手：实心蓝色方块 + 向下延伸的细蓝线
- 对话正文不再使用头像；品牌只在顶栏、Welcome 小标识和 Composer seat 出现。
- 用户消息不再右对齐气泡，而是 notebook 页边注块；强调“写进当前页边”。
- Composer 保持 DSH 卡片，不抢页边轨道的戏。

### 动效

- 只有助手消息的页边线做一次 `scaleY` 生长，表达“这一轮正在写入”。
- Welcome 不做整页 fade-up。
- 不添加卡片逐项 hover 动画；hover 只改变背景/颜色。
- 遵守 `prefers-reduced-motion`。

## 3. 组件映射

| 视觉元素 | 实现 |
|---|---|
| DSH-like welcome hero | `Welcome` + `.dsh-welcome-mark` / `.dsh-welcome-action` |
| 唯一起始动作 | `.dsh-welcome-action`（DSH outline button） |
| 消息页边轨道 | `.dsh-message-marker` + `.dsh-message-content` |
| 用户页边注 | `.dsh-user-bubble` 的左边框与浅蓝底 |
| 助手无头像 | `AssistantMessageView` 只保留名称/状态 |
| Composer DSH 卡片 | `.dsh-composer` + 模型/effort seat |
| 用量仪表 | `.dsh-usage-bar`，等宽数字 |
| 菜单 | DSH `Menu`，`.dsh-generation-menu` 不透明表面 |

## 4. 明确避免

- 暖米色背景 + 高对比衬线 + 陶土色强调
- 纯黑底 + 单一荧光强调色
- 报纸式全边框、零圆角、密集分栏
- 三张同样圆角/阴影的 SaaS 卡片
- 全大写标签、堆叠 eyebrow、每个标题上都加 metadata
- 装饰性渐变、无意义数字编号、每个元素都 fade-up
- 为“好看”引入新的 UI 库或第三方设计系统

## 5. 维护

- 新增页面优先复用 DSH `Button` / `Menu` / `Modal` / `Input` / `MarkdownText`。
- 改样式前先确认它是否属于“页边、执行、输入”三类信息之一；不是就保持安静。
- 任一 UI 改动后更新 `docs/images/` 的核心截图，并同步 `README.md` / `README.zh-CN.md`。
- 当前视觉方向由 `anthropics/skills` 的 `frontend-design` 技能辅助制定。
