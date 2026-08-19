# RAG 系统（pdftotext + Embedding + Weaviate + LLM）

一套可运行的 Node.js（TypeScript）RAG 系统，包含两条核心链路：

```
【数据入库链路（Offline）】
原始文档(PDF) -> pdftotext -> 文本 -> 分块(Chunking) -> Embedding API -> Weaviate 向量库

【召回问答链路（Online）】
用户提问 -> Query 向量化 -> Weaviate Top-K 相似度检索 -> 组装 Prompt -> LLM 流式回答
```

## 目录结构

```
rag-ts-study/
├── docker-compose.yml          # Weaviate 服务
├── .env.example                # 环境变量模板
├── src/
│   ├── config.ts               # 环境变量加载与校验
│   ├── types.ts                # 公共类型
│   ├── logger.ts               # 日志
│   ├── http.ts                 # fetch 封装 + SSE 流解析
│   ├── chunker.ts              # Markdown 感知分块
│   ├── ingest.ts               # 数据入库管线（库函数）
│   ├── complete.ts             # 行内续写（短补全 + 模型输出清洗）
│   ├── rag.ts                  # 召回问答管线（库函数）
│   ├── services/
│   │   ├── pdftotext.ts         # pdftotext 客户端（PDF 文本提取）
│   │   ├── embedder.ts         # Embedding 客户端
│   │   ├── llm.ts              # LLM 客户端（流式/非流式）
│   │   └── weaviate.ts         # Weaviate 客户端（REST + GraphQL）
│   ├── agent/
│   │   ├── types.ts            # Agent 事件协议 / 文档块 / 编辑提案类型
│   │   ├── tools.ts            # Agent 工具集（读文档 / 检索 / 提出编辑）
│   │   └── loop.ts             # Agent 主循环（LLM ↔ 工具 多轮往返）
│   ├── cli/
│   │   ├── ingest.ts           # 入库 CLI
│   │   └── ask.ts              # 问答 CLI（流式输出）
│   └── server.ts               # HTTP 服务（SSE 流式问答 + /agent）
├── frond-client/               # React + TanStack Router 文件路由前端（Tailwind CSS）
│   ├── src/routes/index.tsx    # RAG Playground 路由
│   ├── src/routes/editor.tsx   # Agent Editor 路由（渲染 EditorApp）
│   └── src/client/
│       ├── react/              # Agent Editor 的 React 视图层
│       │   ├── EditorApp.tsx   # 编排层：把编辑器、Agent、审阅层接起来
│       │   ├── editor.css      # 设计令牌 / 关键帧 / ProseMirror 内容排版（Tailwind 表达不了的部分）
│       │   ├── hooks/          # useEditorInstance / useAgentSession / useRailWidth / useDocIo
│       │   └── ui/             # 指令面板 / Agent 面板 / 审阅层 / 选区浮动条 / 各类弹窗（均为 React 组件）
│       ├── agent/
│       │   ├── protocol.ts     # 与服务端 AgentEvent 对齐的前端类型
│       │   └── client.ts       # /agent SSE 客户端（含中断）
│       ├── editor/             # TipTap/ProseMirror 引擎层（框架无关，被 useEditorInstance 包装）
│       │   ├── setup.ts        # TipTap 编辑器与命令表
│       │   ├── ai-suggestion.ts# AI 建议扩展（diff 装饰 + Accept/Reject）
│       │   ├── ai-completion.ts# 行内续写扩展（幽灵文字 + Tab 采纳）
│       │   ├── inline-completion.ts# 续写触发器（停顿检测 + 上下文提取 + 中断）
│       │   └── blocks.ts       # 文档块坐标系 + 编辑提案定位
│       └── lib/                # dom（MOD/esc 等纯函数）与 Markdown 工具
└── examples/sample.md          # 测试用示例文档
```

## 快速开始

> 前置依赖：处理 PDF 需要 poppler（提供 `pdftotext`），macOS 执行 `brew install poppler`。

### 1. 启动 Weaviate

```bash
docker compose up -d
# 验证就绪
curl http://localhost:8080/v1/.well-known/ready
```

### 2. 配置环境变量

```bash
cp .env.example .env
```

按需填写 `.env` 中的 `EMBEDDING_*`、`LLM_*`（必填）与 `PDFTOTEXT_*`（仅处理 PDF 时必填，默认已指向本机 `pdftotext`）。

### 3. 安装依赖

```bash
npm install
```

### 4. 数据入库

```bash
# 入库单个文件（.md/.txt 直接读取，.pdf 走本机 pdftotext）
npm run ingest -- ./examples/sample.md
# 入库整个目录（递归）
npm run ingest -- ./docs
```

### 5. 召回问答

```bash
# 单次提问
npm run ask -- "这份文档讲了什么？"
# 交互式多轮问答
npm run ask
```

### 6. HTTP 服务（可选）

> 生产模式（直接 `npm run server`）由服务端同源托管 `frond-client/dist`；这个目录不随仓库提交，
> 首次运行前需要先构建一次：`pnpm build`（或只构建前端 `pnpm build:client`）。
> 只是想在本地开发前端页面的话不必构建，跳到下方「Agent Editor」一节用 `pnpm dev:server` + `pnpm dev:client` 即可。

```bash
npm run server
# 另开终端：
curl -N -X POST http://localhost:3000/ask \
  -H 'Content-Type: application/json' \
  -d '{"question":"介绍一下这个系统"}'
```

SSE 响应格式：`{"type":"delta","content":"..."}` 逐 token，随后 `{"type":"sources",...}`，最后 `{"type":"done"}`。

## Agent Editor（AI Native 文档工作台）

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

### 交互设计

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

### 过程可见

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

### 关键实现

- **文档块坐标系**（`frond-client/src/client/editor/blocks.ts`）:把编辑器顶层节点摊平成带序号的「块」,
  Agent 只用块序号定位，不接触脆弱的字符偏移量。提案回落时按「正文快照完全一致 → 以快照开头 →
  包含快照 → 序号距离」打分匹配，因此**同一块上的多条提案、以及前面插入新块导致的序号漂移都能正确落位**；
  实在定位不到就把提案标成「无法定位」，绝不猜位置乱改。
- **建议位置自动跟随**（`frond-client/src/client/editor/ai-suggestion.ts`）:建议存在 ProseMirror plugin state 里,
  每个事务用 `tr.mapping` 重新映射，用户在改动之间手动打字也不会错位。
  diff 效果全部由 Decoration 提供，不往文档写任何 mark，Accept/Reject 后无样式残留，导出干净。
- **卡片 <-> 正文双向高亮**（`frond-client/src/client/react/EditorApp.tsx` + `frond-client/src/client/react/ui/TurnCard.tsx`）:
  一条建议在正文里落成 diff 后会拆成"划掉的原文"与"新增的替换"两段（跨节点的替换甚至更多段），
  点亮时用 `querySelectorAll` 把共享同一个 suggestion id 的所有片段一起点亮，不是只点第一段。
  Decoration 随事务重渲染、没法直接挂监听器，正文侧用事件委托在 `editorEl` 上做；
  卡片的 `linked` 高亮独立于 `pending`/`accepted` 等审阅状态类，状态切换时不会被顺带冲掉——
  否则"正在悬停时用户点了采纳"这种时序就会让高亮环消失一帧。
- **审阅流可连按**（`frond-client/src/client/react/ui/ReviewLayer.tsx`）:导航游标跟随用户光标而不是自走一套,
  点进第 5 处再按 `›` 就是第 6 处；`⌘↩` 处理完当前这处后自动落到下一处，
  于是「连按 ⌘↩」就是最快的通读审阅路径。全部采纳 / 全部拒绝用应用内弹窗确认并说明影响范围，
  不再弹原生 `confirm()` 打断编辑节奏。
- **不用原生对话框**（`frond-client/src/client/react/ui/ConfirmHost.tsx`）:确认与输入(全部采纳 / 全部拒绝 / 清空会话 /
  插入链接 / 插入图片）统一走应用内模态框。原生 `confirm()` / `prompt()` 会冻结整个页面——
  流式输出和 Agent 轨迹全停——而且说不清这次操作影响多大范围。模态框自带焦点锁与焦点归还，
  Esc / Enter 在捕获阶段就被拦下，不会冒泡出去误伤正在运行的推理。
- **行内续写只是“猜测”**（`frond-client/src/client/editor/ai-completion.ts` + `inline-completion.ts`）:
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
- 完整富文本编辑：标题、加粗/斜体/下划线/删除线、列表、引用、代码块、表格、图片、链接、对齐、撤销/重做。
- 导出 HTML / Markdown（导出前会提示先处理未审阅的改动）。
- 键盘可达：全站 `:focus-visible` 焦点环、指令面板 / 确认弹窗的角色与焦点管理，
  并遵循 `prefers-reduced-motion`。窄屏下 Agent 面板转为浮层抽屉，仍可随时唤出。

**HTTP 端点**

| 端点 | 说明 |
| --- | --- |
| `POST /upload` | multipart 上传（字段 `file`），解析 + 入库，返回 `{ text, html, format, chunks, source }` |
| `POST /agent` | **Agent 主入口（SSE）**，入参 `{ message, mode, blocks, selection?, history? }` |
| `POST /complete` | **行内续写**，入参 `{ before, heading? }`，返回 `{ text }`；不检索知识库，客户端断开即中断上游 LLM 请求 |
| `POST /improve` | 旧版一次性改写（SSE），保留兼容，入参 `{ text, action }` |
| `POST /ask` | 知识库流式问答（SSE） |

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

**前端构建与测试**

```bash
pnpm build             # 构建 Express 服务与 TanStack Router 前端
pnpm typecheck         # 服务端 + 编辑器核心 + React 路由层类型检查
npm test               # AI 建议扩展 / 文档块坐标系 / 审阅流 / 行内续写 / 面板轨迹折叠的 jsdom 单测
```

## 环境变量说明

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `PDFTOTEXT_BIN` | 否 | `pdftotext` 可执行文件路径，默认 `pdftotext`（PATH） |
| `PDFTOTEXT_LAYOUT` | 否 | 是否保持版面布局（`-layout`），默认 `true` |
| `PDFTOTEXT_TIMEOUT_MS` | 否 | 单文件提取超时，默认 60000 |
| `EMBEDDING_BASE_URL` | 是 | OpenAI 兼容 `/v1` 地址 |
| `EMBEDDING_API_KEY` | 否 | API Key（本地模型可留空） |
| `EMBEDDING_MODEL` | 是 | 如 `text-embedding-3-large` 或第三方模型名 |
| `EMBEDDING_DIMENSIONS` | 否 | 仅 `text-embedding-3-*` 支持降维 |
| `LLM_BASE_URL` | 是 | OpenAI 兼容 `/v1` 地址 |
| `LLM_API_KEY` | 否 | API Key |
| `LLM_MODEL` | 是 | 如 `gpt-3.5-turbo` 或第三方模型名 |
| `WEAVIATE_HOST` / `WEAVIATE_PORT` | 否 | 默认 `localhost:8080` |
| `WEAVIATE_API_KEY` | 否 | 启用 API Key 认证时填写 |
| `TOP_K` | 否 | 召回数量，默认 5 |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | 否 | 分块大小 / 重叠，默认 800 / 100 |
| `AGENT_MAX_STEPS` | 否 | Agent 单轮最多的推理+工具往返步数，默认 8 |
| `AGENT_MAX_BLOCKS` | 否 | 单次 `/agent` 请求接收的最大文档块数，默认 800 |

## 关键设计说明

1. **Bring-your-own-vectors**：Weaviate 以 `vectorizer: none` + `ENABLE_MODULES: ''` 启动，向量完全由 Node.js 应用调用 Embedding API 生成后写入，不依赖 Weaviate 内置模型。
2. **兼容 OpenAI 协议**：Embedding（`/embeddings`）与 LLM（`/chat/completions`）均走 OpenAI 兼容协议，可直接替换为任意第三方或本地端点（Ollama、LM Studio、vLLM 等）。
3. **pdftotext 文本提取**：调用 poppler 的 `pdftotext -layout` 提取 PDF 文本（PDF 文本提取的事实标准）。注意其仅对「含文字层」的 PDF 有效，纯扫描件（图片型 PDF）无法提取文字，需改用专门 OCR 引擎（如 tesseract）。
4. **分块策略**：按 Markdown 标题切块，块内按句子贪心打包，相邻块保留 overlap 重叠，标题作为上下文前缀保留，提升召回质量。
5. **Agent 只提案、不落笔**：Agent 无法直接修改文档，只能通过 `propose_*` 工具产出提案；
   提案在编辑器里渲染成 diff，Accept 才写入、Reject 即回滚。写权限始终握在用户手里，
   这也是 Agent 出错时的兜底——最坏情况只是多几条被拒绝的建议。
6. **原生 Function Calling**：Agent 循环走 OpenAI 兼容的 `tools` / `tool_calls` 协议，流式分片按 `index` 归并；
   推理模型的 `reasoning_content` 单独回调，保证长时间思考期间前端不空转。

## 常见问题

- **`缺少必需的环境变量`**：先执行 `cp .env.example .env` 并填写。
- **`服务在 60000ms 内未就绪`**：确认 `docker compose up -d` 已执行且 `curl http://localhost:8080/v1/.well-known/ready` 返回 200。
- **`不支持的文件类型`**：仅支持 `.pdf` / `.md` / `.markdown` / `.txt`。
