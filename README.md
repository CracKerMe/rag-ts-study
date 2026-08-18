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
├── client/                     # Agent Editor 前端（esbuild 打包到 public/editor.js）
│   ├── main.ts                 # 编排层：把编辑器、Agent、审阅层接起来
│   ├── agent/
│   │   ├── protocol.ts         # 与服务端 AgentEvent 对齐的前端类型
│   │   └── client.ts           # /agent SSE 客户端（含中断）
│   ├── editor/
│   │   ├── setup.ts            # TipTap 编辑器与工具栏
│   │   ├── ai-suggestion.ts    # AI 建议扩展（diff 装饰 + Accept/Reject）
│   │   └── blocks.ts           # 文档块坐标系 + 编辑提案定位
│   ├── ui/                     # 指令面板 / Agent 面板 / 审阅层 / 选区浮动条
│   └── lib/                    # DOM 与 Markdown 工具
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

```bash
npm run server
# 另开终端：
curl -N -X POST http://localhost:3000/ask \
  -H 'Content-Type: application/json' \
  -d '{"question":"介绍一下这个系统"}'
```

SSE 响应格式：`{"type":"delta","content":"..."}` 逐 token，随后 `{"type":"sources",...}`，最后 `{"type":"done"}`。

## Agent Editor（AI Native 文档工作台）

访问 `http://localhost:3000/editor`（或从 Playground 右上角入口进入）。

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
| 右侧 Agent 面板 | 多轮会话。「改写」模式可提出编辑，「问答」模式只读不改；`⌘J` 聚焦输入框 |
| `⌘↩` / `⌘⌫` | 采纳 / 拒绝光标处的改动；光标不在改动上时先跳到下一处 |
| 底部审阅条 | `‹ ›` 在改动间跳转，一键全部采纳 / 全部拒绝 |
| `Esc` | 收起浮层；Agent 运行中则中断本轮推理（服务端同步 abort） |

### 过程可见

Agent 的每一步都会实时呈现在右侧：调用了哪个工具、参数是什么、结果如何、
以及推理模型的思考流（`reasoning_content`）。每条编辑提案都带有 Agent 给出的理由与
原文 / 新文对照，可直接在卡片上定位、采纳或拒绝。

### 关键实现

- **文档块坐标系**（`client/editor/blocks.ts`）：把编辑器顶层节点摊平成带序号的「块」，
  Agent 只用块序号定位，不接触脆弱的字符偏移量。提案回落时按「正文快照完全一致 → 以快照开头 →
  包含快照 → 序号距离」打分匹配，因此**同一块上的多条提案、以及前面插入新块导致的序号漂移都能正确落位**；
  实在定位不到就把提案标成「无法定位」，绝不猜位置乱改。
- **建议位置自动跟随**（`client/editor/ai-suggestion.ts`）：建议存在 ProseMirror plugin state 里，
  每个事务用 `tr.mapping` 重新映射，用户在改动之间手动打字也不会错位。
  diff 效果全部由 Decoration 提供，不往文档写任何 mark，Accept/Reject 后无样式残留，导出干净。
- **工具层自校验**（`src/agent/tools.ts`）：`propose_replace` 的 `find` 必须与块内原文逐字一致，
  否则把错误连同原文一起回填给模型，让它自己纠正，而不是中断整轮会话。

**能力**

- 上传 `.pdf / .docx / .md / .markdown / .txt`，自动解析并加载到编辑器，同时入库用于召回。
- 完整富文本编辑：标题、加粗/斜体/下划线/删除线、列表、引用、代码块、表格、图片、链接、对齐、撤销/重做。
- 导出 HTML / Markdown（导出前会提示先处理未审阅的改动）。

**HTTP 端点**

| 端点 | 说明 |
| --- | --- |
| `POST /upload` | multipart 上传（字段 `file`），解析 + 入库，返回 `{ text, html, format, chunks, source }` |
| `POST /agent` | **Agent 主入口（SSE）**，入参 `{ message, mode, blocks, selection?, history? }` |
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
npm run build:editor   # esbuild 打包 client/ -> public/editor.js（产物已提交）
npm run typecheck      # 服务端 + 前端类型检查
npm test               # AI 建议扩展 + 文档块坐标系的 jsdom 单测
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
