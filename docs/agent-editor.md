# Agent Editor（AI Native 文档工作台）

> 本文原为 README 的「Agent Editor」一节，拆出来单独维护。快速上手看 [README](../README.md#快速开始)；核心取舍看 [design-notes.md](design-notes.md)。

生产模式访问 `http://localhost:3000/editor`；开发模式启动 `pnpm dev:server` 与 `pnpm dev:client`，访问 `http://localhost:5173/editor`。

这不是"在编辑器里加了个 AI 按钮"，而是把编辑器重构成**以 Agent 为第一执行者**的工作台：
你用自然语言下达意图，Agent 自己读文档、检索知识库、决定改哪几处；
它产出的是**编辑提案**，以 diff 形式落在正文里，每一处都要你点头才生效。

```
用户意图（自然语言）
    ↓
Agent 主循环（LLM ↔ 工具，最多 AGENT_MAX_STEPS 步）
    ├─ read_blocks / find_in_document   读当前文档
    ├─ search_knowledge                 检索向量知识库
    └─ propose_replace / insert / delete 提出编辑提案
    ↓
编辑器内 diff（原文划掉 + 新文高亮）
    ↓
人工 Accept / Reject —— 只有这一步才真正改文档
```

## 交互设计

| 入口 | 说明 |
| --- | --- |
| `⌘K` / `Ctrl+K` | 指令面板。任何位置唤起，有选区时自动带上选区上下文；可选预置指令，也可直接写自然语言 |
| 空段落输入 `/` | 同样唤起指令面板 |
| 选中文本 | 浮出 `✦ Ask AI` 与润色 / 扩写 / 精简 / 翻译 / 纠错快捷动作，全部走同一条 Agent 链路 |
| 右侧 Agent 面板 | 多轮会话。「改写」模式可提出编辑，「问答」模式只读不改；`⌘J` 聚焦输入框，`⌘\` 收起 / 展开 |
| `⌘↩` / `⌘⌫` | 采纳 / 拒绝光标处的改动；光标不在改动上时先跳过去，处理完自动前进到下一处——连按即可一路审完 |
| `⇧⌥↑` / `⇧⌥↓` | 在改动之间跳转，不用去够底部审阅条 |
| 底部审阅条 | `‹ ›` 跳转并显示「第 n / N」，一键全部采纳 / 全部拒绝 |
| 悬停提案卡片 / 正文 diff | **双向高亮联动**：悬停卡片点亮它在正文里对应的 diff 片段，悬停正文 diff 也会点亮对应卡片，互为映照 |
| 段落末尾停住 | **行内自动续写**：光标在段落末尾静止约 1.2s 后浮出一小段灰色续写，`Tab` 或点击采纳，继续打字即作废。状态栏「自动续写」可随时开关（偏好本地持久化） |
| `Esc` | 逐层收起：先关最上面的浮层，都关完了才中断 Agent 本轮推理（服务端同步 abort），该轮明确标记为「已停止」而非「完成」 |

## 过程可见

Agent 的每一步都会实时呈现在右侧：调用了哪个工具、参数是什么、结果如何、
以及推理模型的思考流（`reasoning_content`）。每条编辑提案都带有 Agent 给出的理由与
原文 / 新文对照，可直接在卡片上定位、采纳或拒绝。

轨迹**跑的时候摊开、跑完自动折叠**成一行摘要（`4 步 · 6 次工具调用 · 1 次失败`）：
过程可见的价值在"正在跑的时候"，跑完之后用户要看的是回答和提案，
十几行工具调用横在中间只会把结果挤出视野。出错的那轮例外——那正是要看细节的时候，
所以保持展开；用户手动开合过之后也不再自动干预。

轨迹本身也做了三处优化，专门应对"一大堆工具调用看着很慢很乱"这种观感：

- **运行状态带耗时**：状态栏在推理超过 1 秒后会挂上耗时后缀（`第 2 步 · 推理中 · 4.2s`），
  单条工具调用的结果也标了自己的耗时（`读取文档 · 1ms`）。多数情况下 `read_blocks`
  这类纯内存操作是瞬时的，真正慢的是两次工具调用之间模型的推理——但这件事在此之前完全不可见，
  用户只会觉得"读取文档怎么这么久"。现在数字摆在眼前，慢在哪一目了然。
- **`propose_*` 合并成一行**：一次"全文纠错"能提出七八处修改，之前是七八条几乎一样的
  `提出替换 块X` trace 行，和下面的编辑卡片信息重复。现在同一轮里所有成功的
  `propose_replace` / `propose_insert` / `propose_delete` 聚合成一行「提出修改 · N 处」，
  原地刷新计数而不是各起一行；只有**失败**的那条继续单独展示——它是唯一能看到失败原因
  （比如 `find` 与原文不一致）的地方，不能被聚合悄悄吞掉。
- **按步骤分组**：连续几轮推理之间插入细分隔线（`第 2 步`），长轨迹里能分清"这几行工具
  调用属于第几轮"，不用靠数行数猜。

## 关键实现

- **文档块坐标系**（`web/src/features/editor/lib/blocks.ts`）:把编辑器顶层节点摊平成带序号的「块」,
  Agent 只用块序号定位，不接触脆弱的字符偏移量。提案回落时按「正文快照完全一致 → 以快照开头 →
  包含快照 → 序号距离」打分匹配，因此**同一块上的多条提案、以及前面插入新块导致的序号漂移都能正确落位**；
  实在定位不到就把提案标成「无法定位」，绝不猜位置乱改。
- **建议位置自动跟随**（`web/src/features/editor/extensions/ai-suggestion.ts`）:建议存在 ProseMirror plugin state 里,
  每个事务用 `tr.mapping` 重新映射，用户在改动之间手动打字也不会错位。
  diff 效果全部由 Decoration 提供，不往文档写任何 mark，Accept/Reject 后无样式残留，导出干净。
- **卡片 <-> 正文双向高亮**（`web/src/features/editor/components/EditorPage.tsx` + `web/src/features/agent/components/TurnCard.tsx`）:
  一条建议在正文里落成 diff 后会拆成"划掉的原文"与"新增的替换"两段（跨节点的替换甚至更多段），
  点亮时用 `querySelectorAll` 把共享同一个 suggestion id 的所有片段一起点亮，不是只点第一段。
  Decoration 随事务重渲染、没法直接挂监听器，正文侧用事件委托在 `editorEl` 上做；
  卡片的 `linked` 高亮独立于 `pending`/`accepted` 等审阅状态类，状态切换时不会被顺带冲掉——
  否则"正在悬停时用户点了采纳"这种时序就会让高亮环消失一帧。
- **审阅流可连按**（`web/src/features/editor/components/ReviewLayer.tsx`）:导航游标跟随用户光标而不是自走一套,
  点进第 5 处再按 `›` 就是第 6 处；`⌘↩` 处理完当前这处后自动落到下一处，
  于是「连按 ⌘↩」就是最快的通读审阅路径。全部采纳 / 全部拒绝用应用内弹窗确认并说明影响范围，
  不再弹原生 `confirm()` 打断编辑节奏。
- **不用原生对话框**（`web/src/components/overlays/ConfirmHost.tsx`）:确认与输入(全部采纳 / 全部拒绝 / 清空会话 /
  插入链接 / 插入图片）统一走应用内模态框。原生 `confirm()` / `prompt()` 会冻结整个页面——
  流式输出和 Agent 轨迹全停——而且说不清这次操作影响多大范围。模态框自带焦点锁与焦点归还，
  Esc / Enter 在捕获阶段就被拦下，不会冒泡出去误伤正在运行的推理。
- **行内续写只是“猜测”**（`web/src/features/editor/extensions/ai-completion.ts` + `inline-completion.ts`）:
  续写与编辑提案刻意走两套机制。提案是 Agent 的正式产出，要进审阅流、要留痕；
  续写只是打字间隙的一次猜测，**任何文档改动或光标移动都直接作废**（不做位置映射），
  失败一律静默（弹错误提示比不续写更打扰人）。它同样只用 Decoration 呈现，不写进文档。
  触发条件很严：必须光标停在段落末尾、无选区、段落够长、且文档里没有未审阅的 diff——
  正文里同时存在原文和新文时，拿它当续写上下文只会得到胡言乱语。
  服务端 `POST /complete` 刻意不走知识库检索，多一次向量检索就会慢到用户已经继续敲下去了。
- **工具层自校验**（`src/agent/tools.ts`）：`propose_replace` 的 `find` 必须与块内原文逐字一致，
  否则把错误连同原文一起回填给模型，让它自己纠正，而不是中断整轮会话。

**能力**

- 上传 `.pdf / .docx / .md / .markdown / .txt`，自动解析并加载到编辑器，同时入库用于召回。
- 项目来源在服务端持久化：公共来源可挂载、启停、解除挂载，刷新页面或收起来源侧栏不会丢失检索范围；
  公共来源更新版本时，已有项目挂载会自动迁移并保留启停选择。
- 正文保存与知识库索引闭环：编辑完成且没有待审提案时，静置约 5 秒自动重索引；同项目任务串行，
  较早请求不会用旧正文覆盖新内容。历史会话保存引用快照，来源更新后会标记为已过期。
- Playground 与 CLI 都支持携带历史消息的真正多轮问答；Playground 刷新后会检测公共库已有语料，
  不要求每次重新上传才能提问。
- 完整富文本编辑：标题、加粗/斜体/下划线/删除线、列表、引用、代码块、表格、图片、链接、对齐、撤销/重做。
- 导出 HTML / Markdown（导出前会提示先处理未审阅的改动）。
- 键盘可达：全站 `:focus-visible` 焦点环、指令面板 / 确认弹窗的角色与焦点管理，
  并遵循 `prefers-reduced-motion`。窄屏下 Agent 面板转为浮层抽屉，仍可随时唤出。

**HTTP 端点**

| 端点 | 说明 |
| --- | --- |
| `POST /api/projects/:projectId/upload` | multipart 上传主文档（字段 `file`），解析 + 入库并加载到编辑器 |
| `POST /api/projects/:projectId/document/reindex` | 将编辑器当前 Markdown 正文重新入库（同项目串行） |
| `GET /api/projects/:projectId/sources` | 读取项目持久化的来源及启停状态 |
| `POST /api/projects/:projectId/sources/attach` | 挂载公共库或项目来源，不复制向量 |
| `PATCH /api/projects/:projectId/sources/:docId` | 启用或禁用来源 |
| `DELETE /api/projects/:projectId/sources/:docId` | 删除自有来源，或解除公共来源挂载 |
| `POST /api/projects/:projectId/agent` | **Agent 主入口（SSE）**，入参 `{ message, mode, blocks, selection?, history? }` |
| `POST /complete` | **行内续写**，入参 `{ before, heading? }`，返回 `{ text }`；不检索知识库，客户端断开即中断上游 LLM 请求 |
| `POST /consistency` | **一致性巡检**，入参 `{ text, heading?, projectId, enabledSources? }`，返回 `{ issues }`；比 `/lint` 多一次知识库检索，故为独立端点 |
| `POST /api/projects/:projectId/citations/check` | **引用过期检查**，入参 `{ refs: [{docId, sourceProjectId?, version}] }`，返回 `{ stale: docId[] }` |
| `POST /api/projects/:projectId/jobs` | **发起后台任务**，入参 `{ instruction, blocks, presetId? }`；`GET` 列表、`GET /:id` 详情、`POST /:id/cancel` 取消 |
| `POST /api/projects/:projectId/sources/from-answer` | **结论沉淀回流**，入参 `{ content, title? }`，走与上传文档相同的入库管线 |
| `GET /api/projects/:projectId/stats/tokens` | **额度统计**，返回总量、按模型、按天；上游不返回 usage 时为空 |
| `POST /api/projects/:projectId/improve` | 旧版一次性改写（SSE），保留兼容，入参 `{ text, action }` |
| `POST /ask` | 知识库流式问答（SSE），入参可带 `sessionId` / `parentTurnId` 以延续或分叉轨迹 |
| `GET /trajectories` | 列出已落盘的问答轨迹（按最近更新排序） |
| `GET /trajectories/:sessionId` | 读回一条轨迹；`?format=jsonl` 直接下载原始 JSONL |

`/agent` 的 SSE 事件（定义见 `src/agent/types.ts`）：

| 事件 | 含义 |
| --- | --- |
| `step` | 进入第 N 轮推理 |
| `thinking` | 推理 / 旁白的流式片段 |
| `tool_call` / `tool_result` | 工具调用与结果 |
| `edit` | 一条编辑提案 |
| `delta` | 最终回答的流式片段 |
| `sources` | 本轮引用到的知识库来源 |
| `done` / `error` | 结束 / 出错 |
