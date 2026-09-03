# RAG 系统（pdftotext + Embedding + Weaviate + LLM）

一套可运行的 Node.js（TypeScript）RAG 系统，包含两条核心链路：

```
【数据入库链路（Offline）】
原始文档(PDF/图片/OCR扫描件/DOCX/Markdown/TXT) -> 文本提取 -> 分块 -> Embedding -> Weaviate
                                     └-> SQLite 文档版本 / 项目来源关系

【召回问答链路（Online）】
用户提问 -> 原始 Query + 可选改写 Query 双路召回 -> Rerank -> 相邻块扩展 -> LLM 流式回答
```

## 当前 RAG 能力边界（需持续同步维护）

> 说明：本节用于记录当前仓库中 RAG 的真实能力边界，后续只要调整检索策略、文档处理、Agent 能力或外部服务接入，都应同步更新此节，避免“实现已增强但文档未更新”的失真描述。

### 已具备的能力

- 文档入库：支持 `.pdf`、图片（OCR 扫描件）、`.docx`、`.md`、`.txt` 等基础格式，并已扩展 `.html`、`.csv`、`.xml`、`.doc`、`.ppt`、`.pptx` 等常见文档类型，执行解析 -> 清洗 -> 分块 -> embedding -> Weaviate 写入；支持内容去重、版本追踪与项目桶隔离。
- 检索增强：不仅是向量召回，还融合查询改写、BM25/向量混合搜索、候选扩容、rerank、文件名范围收窄、全局性问题按目录取正文等策略；同时支持按“分块 / 文档 / 混合召回”控制召回粒度。
- 文档召回：新增 `recallMode` 维度，支持 `chunk`、`document`、`chunk+document` 三种模式，并在 Playground / API 中暴露选项，允许在相同语料上比较不同召回粒度的效果。
- 问答：以 `query -> retrieve -> context -> LLM stream answer` 为主链路，明确要求仅依据上下文资料回答，禁止虚构。
- 多来源 / 多项目：支持公共库与项目桶、文档映射、来源过滤，以及查询范围控制。
- Agent 编辑：不仅支持问答，还支持“选中文本 -> 检索上下文 -> 改写文本”的文档编辑型 Agent 流程。
- 编辑器交互：AI 入口就地化——选中文字按 `⌘K`（或空段落打 `/`）在选区旁直接展开指令输入框，不再弹居中模态；Agent 执行时正文区顶部有跟随步骤的实时状态带；每轮结束按本轮实际产出（有无待审阅 diff、是否检索过知识库、是否失败）给出“下一步”接话建议；侧栏输入框支持 `@` 点名来源，把该轮检索范围显式收窄到被 @ 的文档。
- 编辑器工作台：同一项目下可并存多段会话（换话题是「放下」而不是「毁掉」，服务端按首条消息自动起标题）；左侧大纲同时是一张改动地图，逐节标出「几处 AI 改动待审阅 / 几处校对问题」，并支持整节交给 Agent 处理或整节批量采纳、拒绝；`⌘F` 查找替换除字面替换外，还可把命中的 N 处交给 Agent 逐处结合上下文判断该不该改。
- 网络补充：支持 Tavily / Brave / SearXNG / DuckDuckGo 这类外部搜索兜底，具备“本地知识库 + 网络检索”双线能力。
- 评测能力：具备数据集生成、命中率/MRR、gold 存活性检查与 liveness 过滤，适合研究型/实验型 RAG 评估。
- 轨迹审计：输出 SSE 流、问答轨迹、JSONL 事件日志，方便追踪模型看到了什么、哪些内容被遮蔽与替换。
- 长期稳定适配：在保持旧 `searchMode` 兼容的前提下，采用增量升级策略：扩展解析器、加入 `recallMode` 抽象、在索引时写入文档摘要向量，并保留 chunk-only 作为回退行为，避免一次性大改造导致稳定性下降。

### 当前边界 / 不能等同于通用企业级 RAG

- 它不是通用知识图谱或广泛工具驱动型 Agent：当前 Agent 主要围绕“读文档 / 检索 / 提出编辑”这类有限工具，未实现任意 shell / 浏览器 / 数据库 等通用操作系统能力。
- 本地 ingest 已扩展到 HTML / CSV / XML / DOC / PPT 等常见格式，但仍依赖具体解析器和环境能力：如 Office 文档需命令行工具或文本提取器支持，无法保证任意复杂文件都能稳定落地。它是“覆盖常见格式而非毫无限制的万能格式兼容”。
- 依赖外部系统与环境：如 PDF 依赖 `pdftotext`，OCR 依赖 Tesseract，向量库依赖 Weaviate，LLM 需配置 API Key，故它不是纯离线/纯本地闭环方案。
- 文档级召回已成为与 chunk 召回并行的第二层召回维度，但它仍然是一个“摘要向量 + 召回过滤”的工程方案，而不是通用长上下文深度理解系统；全局性问题仍然需要结构信息和目录引导。
- 结果稳定性高度依赖语料质量、分块逻辑、查询改写、召回粒度选择与评测数据；该仓库采用“增量兼容 + 回退策略”的长期稳定方案，优先确保已有链路稳定，而不是一次性大改造。
- 规模上限：向量库那层是亚线性的（HNSW），但检索链路的业务层里还留着一处**与项目文档总数成正比**的同步开销（按文件名收窄，见设计说明「检索链路的规模特征」）。万级文档以内可用，十万级需要先换数据结构。
- 即使支持引用来源，也不能自动解决复杂跨文档推理、工具编排和真实业务闭环自动化；本质上仍是“先召回，再让 LLM 生成”。

### 一句话总结

这个仓库当前的能力边界是：本地知识库 RAG + Agent 文档编辑器，能够完成文档摄入、检索、问答、文档改写、网络补充搜索和评测；但它不具备通用企业知识助手所需的广泛工具编排能力，也不支持任意格式/任意任务的无约束自动化。

后续任何功能增强（例如新检索策略、支持新文件类型、增加 Agent 工具、扩大多模态能力）都需要同步更新本节，确保文档与代码保持一致。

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
│   │   ├── trajectory.ts       # 问答轨迹：追加式事件日志 + JSONL 落盘/读回
│   │   └── loop.ts             # Agent 主循环（LLM ↔ 工具 多轮往返）
│   ├── eval/
│   │   ├── types.ts            # 评测用例 / 数据集 / 报告类型
│   │   ├── match.ts            # gold 匹配语义（判定与存活性检查共用同一套规则）
│   │   ├── metrics.ts          # 命中判定（名次型 gold / 覆盖型 goldAll）+ 命中率、MRR 计算
│   │   ├── liveness.ts         # gold 存活性检查：区分「数据集过期」与「检索变差」
│   │   ├── generate.ts         # 从目标项目的真实分块反向出题
│   │   ├── dataset.ts          # 数据集按项目读写（eval/datasets/<projectId>.json）
│   │   └── args.ts             # CLI 参数解析 + 项目解析（id / 项目名）
│   ├── cli/
│   │   ├── ingest.ts           # 入库 CLI
│   │   ├── ask.ts              # 问答 CLI（流式输出）
│   │   ├── eval-gen.ts         # 评测集生成 CLI
│   │   └── eval.ts             # 检索质量评测 CLI（输出命中率/MRR，未命中时退出码 1）
│   └── server.ts               # HTTP 服务（SSE 流式问答 + /agent）
├── web/                        # 前端包 @rag-ts-study/web（详见 web/README.md）
│   └── src/
│       ├── app/                # 应用外壳：router.tsx + styles/（设计令牌与 ProseMirror 排版）
│       ├── routes/             # 路由声明，每个文件只做「URL -> feature 页面组件」的绑定
│       ├── features/           # 领域切片
│       │   ├── agent/          #   api/(SSE 客户端, 含中断) · model/ · hooks/ · components/
│       │   ├── editor/         #   extensions/(TipTap 扩展) · lib/(引擎层) · hooks/ · components/
│       │   ├── sources/        #   知识库来源的增删查与预览
│       │   ├── memory/         #   Agent 长期偏好
│       │   ├── projects/       #   项目列表页
│       │   └── playground/     #   RAG Playground 页
│       ├── components/         # 跨领域 UI：ui/(shadcn 原语) layout/ overlays/ common/
│       ├── hooks/              # 与领域无关的 hooks
│       ├── lib/                # 无框架依赖的工具：dom / markdown / sse / download / utils
│       └── types/agent.ts      # 与服务端 src/agent/types.ts 对齐的线上契约（只放类型）
├── scripts/                    # 跨包集成测试（jsdom 里跑真实 TipTap Editor）
├── eval/datasets/              # 各项目的召回基线数据集（随仓库提交）
└── examples/sample.md          # 测试用示例文档
```

## 快速开始

> 前置依赖：处理 PDF 需要 poppler（提供 `pdftotext`），macOS 执行 `brew install poppler`。扫描版/图片型 PDF 会**逐页**回退到 Tesseract OCR（只 OCR 抽不出文字层的那几页），需额外执行 `brew install tesseract tesseract-lang`。大文件建议调低 `OCR_DPI`；`PDFTOTEXT_LAYOUT` 不建议关闭——版面缩进是识别表格与标题层级的主要依据。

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
# 入库单个文件（.md/.txt 直接读取，.pdf/.png/.jpg 走本机 OCR+文本提取，.docx 走 mammoth）
npm run ingest ./examples/sample.md
# 入库整个目录（递归）
npm run ingest ./docs
# 指定项目桶：不加 --project 时统一落在公共库（COMMON_PROJECT_ID，默认 common），
# 公共库对所有项目可见；需要区分时用 --project 挂到独立的桶下
npm run ingest ./docs --project bmw-report
# 同一桶内按「解析后文本的 sha256」查重：内容相同的文件（哪怕换了文件名/路径）默认跳过，
# 改了分块或元数据逻辑要重建索引时加 --force
npm run ingest ./docs --force
```

### 5. 召回问答

```bash
# 单次提问
npm run ask -- "这份文档讲了什么？"
# 交互式多轮问答
npm run ask
```

### 6. 检索质量评测

评测集**跟着目标项目的真实语料走**：从该项目已入库的分块反向出题，出题所依据的那一块即为标准答案（gold）。
换项目、加文档，重跑一次生成即可，不依赖任何内置测试文档。

```bash
# 1. 为目标项目生成评测集（--project 可传项目 id 或项目名；本地只有一个项目时可省略）
npm run eval:gen -- --project <项目名> --per-source 5

# 2. 跑评测（开了查询改写时加 --repeat 3 看波动区间，见下方说明）
npm run eval:retrieval -- --project <项目名>
```

生成结果落在 `eval/datasets/<projectId>.json`，**建议人工过一遍再提交进版本库**——LLM 出的题里总有几道指代不清或答案不唯一的（比如「这个三角形的面积是多少」），留着会把噪声算进指标。这份文件就是该项目的召回基线。

评测只跑检索（`retrieveChunks`），不经过 LLM 回答：判定 gold 分块是否进入 Top-K，输出按类别拆分的命中率与 MRR，任一轮有未命中时进程退出码为 1，可直接接 CI。加 `--out report.json` 落盘便于跨改动比对。

#### 两种判定模型

| 用例声明 | 判定方式 | 指标 |
| --- | --- | --- |
| `gold` / `expectedKeywords` | Top-K 里第一个命中的名次 | 命中率 + MRR |
| `goldAll` | 声明的分块必须**全部**召回，不看名次 | 只计命中率 |

`goldAll` 是为「整篇讲了什么」「有哪些关键结论」这类全局性问题准备的：它们的正确答案本就
散落在多个章节，而「按目录取正文」策略是按原文顺序返回的，名次只反映章节在文中的位置、
与召回质量无关，拿它算 MRR 只会得到一个看着很差、其实没有含义的数字。因此 MRR 只在名次型
用例上计算，汇总时会标出它是拿几条算的。

用例还可以声明 `expectStrategy`（`search` / `outline`）断言本轮走的检索策略。这是双向的护栏：
既防止全局性问题退化回 topK 召回，也防止普通问题被误判成全局、把整篇文档灌进上下文——
数据集里两个方向都有用例（把 `GLOBAL_CONTEXT_ENABLED=0` 跑一次即可看到前三条全局用例转红）。

#### gold 存活性检查

数据集是语料的**快照**，语料重新入库后它会过期。跑检索前会先逐条核对每个 gold 分块在当前库里是否还在，把四种情况分开报，避免「数据集过期」被当成「检索质量下降」：

| 状态 | 含义 | 处理 |
|---|---|---|
| 完好 | 序号与内容都对得上 | — |
| 序号漂移 | 内容还在，只是 `chunkIndex` 变了（改了 `CHUNK_SIZE` 重新入库） | `--fix-index` 就地修正并写回 |
| 被重新分块拆开 | 原 gold 的内容散落到了多块里 | 仍参与评测（靠开头锚点判定），但建议重新生成 |
| 已失效 | 来源没了，或来源里再没有能对上的分块 | **从指标中剔除**并单独列出，退出码 1 |

```bash
# 只做检查，不跑检索
npm run eval:retrieval -- --project <项目名> --check-only
# 顺手修正漂移的序号
npm run eval:retrieval -- --project <项目名> --check-only --fix-index
```

失效用例不参与指标计算——把注定判不中的用例算进分母，只会让命中率凭空变低、掩盖真实的检索表现。剔除数量会在总体行里标注。检查本身也算门禁失败：数据集不修就不该放行。

> ⚠️ **开了 `QUERY_REWRITE_ENABLED`，改写文本本身仍可能有波动**。系统会同时召回用户原话与改写结果，
> 不再用改写结果覆盖原话，避免模型删掉数字、符号或专名后造成断崖式漏召回；但精排名次仍可能轻微变化。
> 做 A/B 对比时要么关掉改写，要么用 `--repeat 3` 以上看区间，**不要拿单轮数字下结论**。

改 `.env` 前后各跑一次就能量化收益。下面这组数字测于本仓库 `common` 公共库的语料快照
（3 份 PDF：银行间市场风控科技报告 / 金融学常识 / LangChain 项目手册，42 条用例），默认配置为
`SEARCH_MODE=hybrid`、`HYBRID_ALPHA=0.7`、`TOP_K=5`、开 rerank、开查询改写。

**当前快照的基线**（2026-09-03，PDF 解析改逐页 OCR 后重新入库 + `eval:gen` 重出题，3 轮）：

| 配置 | 命中率 | MRR（均值 / 区间） |
|---|---|---|
| 默认（开 rerank、开改写） | 100% | 0.935 / 0.935 ~ 0.935 |
| 关掉 rerank | 95.2% | 0.780 / 0.773 ~ 0.789 |

这一版语料里 rerank 值 **+0.155 MRR、+4.8pt 命中率**，比上一版快照（+0.05 MRR）大得多：
分块数从 539 涨到 589、且分块内容更完整，粗排候选池里的干扰项也跟着变多，精排的活变重了。

> ⚠️ **下面这些表测于「上一版分块快照」**（PDF 文字层还在被 OCR 清洗规则误伤的那一版），
> 与上表的绝对值**不可直接比较**——语料、分块、出题三样是一起变的。结论的方向（rerank 为正、
> `alpha` 扫描落在噪声里）仍然成立，但要拿数字下决定，得在当前快照上重跑一遍。

**先看确定性的部分**（`QUERY_REWRITE_ENABLED=0`，链路无 LLM、单轮即可比）：

| 配置 | 命中率 | MRR |
|---|---|---|
| 相邻块扩展：邻块与主命中交替排列（旧） | 97.6% | 0.910 |
| 相邻块扩展：主命中全部排在邻块之前（现） | 97.6% | 0.918 |

**再看带查询改写的部分**（链路含 LLM，逐条都取 5 轮区间）：

| 配置 | 命中率 | MRR（均值 / 区间） |
|---|---|---|
| 默认（开 rerank、开改写） | 97.6% ~ 100% | 0.938 / 0.918 ~ 0.956 |
| 关掉 rerank | 97.6% ~ 100% | 0.883 / 0.871 ~ 0.901 |

rerank 值大约 **+0.05 MRR**；查询改写相对关掉改写（0.918）也稳定为正。
（这两条都是上一版快照的数字；当前快照上 rerank 的收益见本节开头的表。）

`HYBRID_ALPHA` 与候选池倍数的扫描（各 2 轮）则**全部落在噪声区间里**，命中率一律 97.6%：
`0.5 → 0.941`、`0.7 → 0.948`、`0.9 → 0.952`、`SEARCH_MODE=vector → 0.942`、
`RERANK_CANDIDATE_MULTIPLIER=16 → 0.952`。看着 0.9 最好，但把 `alpha=0.9 + 倍数 16` 拿去跑 3 轮
反而掉到 0.929——**这就是单轮数字下结论的典型翻车现场**，故默认值不动。

> 一条记下来的**负面结论**：多路召回的合并曾尝试从「取更高分」换成 RRF 排名融合（理由是 hybrid
> 的融合分跨查询不同刻度）。实测指标打平（在 RRF 唯一能生效的「关掉 rerank」路径上 0.883 -> 0.881，
> 区间重叠），因为这份语料 BM25 侧几乎给不出信号，原话与改写两路的名次高度重合，没有可融合的差异，
> 于是没有合入。换一份 BM25 有效的语料值得重新评估。

> 上表绑定 `common` 库的某一版分块快照。语料重新入库后 gold 会漂移或失效（跑一次 `--check-only` 就能看到），
> 届时这些绝对值不再可比，需要 `pnpm eval:gen` 重新生成数据集再扫一遍——2026-09-03 这次
> PDF 解析改造就走了这条流程：`pnpm ingest -- <文件> --force` 逐份重建，再 `pnpm eval:gen` 重出题。

> 这类结论**只在特定语料上成立**：该数据集的问题由 LLM 反向出题，字面重合度低，BM25 侧几乎给不出
> 有效信号，`alpha` 调低反而稀释了向量分数。换一份术语密集、用户爱用精确关键词提问的语料，结论
> 可能完全相反——这正是评测要绑定目标项目的原因。

### 7. HTTP 服务（可选）

> 生产模式（直接 `npm run server`）由服务端同源托管 `web/dist`；这个目录不随仓库提交，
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
流里还夹着一条 `{"type":"trajectory_header",...}` 与逐条 `{"type":"trajectory","event":{...}}`，见下一节。

### 8. 问答轨迹（Trajectory）

Playground 每一轮问答都会产出一份**追加式事件日志**，形态参照 DeepSeek Harness 的 session log：
事件带全局递增的 `seq`、封闭的 `type`，以及一个 `surface` 字段标明它与模型上下文的关系——

| surface | 含义 |
| --- | --- |
| `current` | 本轮真的进了模型上下文（system prompt、保留的历史、注入的资料、最终回答） |
| `shadowed` | 曾属于上下文但被压缩/截断替换掉（例如超出 `AGENT_MAX_HISTORY_TURNS` 的历史轮次） |
| `log-only` | 从未进入上下文的观测数据（查询改写、召回指标、token 用量、耗时、推理内容） |

压缩用 `{ op: 'replace', start, end }` **遮蔽**而不是删除条目，因此「这条资料到底进没进 prompt」
「被谁替换掉的」事后仍然可查。会话级元信息（格式版本、工作区、血缘、seed 边界）单独放在
首行 header 里；**重新生成**会把被重跑那轮的 `turnId` 记成 `lineage.parentTurnId`，
在日志里表现为一次 fork，而不是凭空多出一轮。

落盘为一个会话一个 JSONL 文件（`data/trajectories/<sessionId>.jsonl`，首行 header），
可直接 `tail` / `grep` / 手工修，也可拿去做离线评测与重放：

```bash
curl http://localhost:3000/trajectories                       # 列出全部会话轨迹
curl "http://localhost:3000/trajectories/<sessionId>?format=jsonl" -O   # 下载原始 JSONL
```

前端在 Playground 右侧常驻一块**轨迹面板**：提问的瞬间就开始逐条出事件（比第一个 token 早得多），
按 surface 筛选、按轮次切换、逐条展开看原始 payload，并可一键导出 JSONL。
自测见 `pnpm test:trajectory`。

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

**前端构建与测试**

```bash
pnpm build             # 构建 Express 服务与 TanStack Router 前端
pnpm typecheck         # 服务端 + 编辑器核心 + React 路由层类型检查
pnpm test              # 编辑器、Agent 工具同步与 RAG 来源/版本/相邻块召回回归测试
```

## 环境变量说明

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `PDFTOTEXT_BIN` | 否 | `pdftotext` 可执行文件路径，默认 `pdftotext`（PATH） |
| `PDFTOTEXT_LAYOUT` | 否 | 是否保持版面布局（`-layout`），默认 `true` |
| `PDFTOTEXT_TIMEOUT_MS` | 否 | 单文件提取超时，默认 60000 |
| `OCR_ENABLED` | 否 | `pdftotext` 没有结果时是否自动做 Tesseract OCR，默认 `true` |
| `TESSERACT_BIN` | 否 | `tesseract` 可执行文件路径，默认 `tesseract` |
| `OCR_PDFTOPPM_BIN` / `OCR_PDFINFO_BIN` | 否 | OCR 所用 Poppler 工具路径，默认 `pdftoppm` / `pdfinfo` |
| `OCR_LANG` | 否 | Tesseract 语言包，默认 `chi_sim+eng` |
| `OCR_DPI` / `OCR_TIMEOUT_MS` | 否 | OCR 渲染精度与整份文件的 OCR 超时（默认 600000） |
| `OCR_MAX_PAGES` | 否 | 单份 PDF 最多走 OCR 的**页数上限**（默认 200）；文字层不受此限制，被跳过的页会在日志里点名 |
| `OCR_CONCURRENCY` | 否 | 同时 OCR 的页数，默认 `max(2, min(8, CPU 核数 - 1))` |
| `EMBEDDING_BASE_URL` | 是 | OpenAI 兼容 `/v1` 地址 |
| `EMBEDDING_API_KEY` | 否 | API Key（本地模型可留空） |
| `EMBEDDING_MODEL` | 是 | 如 `text-embedding-3-large` 或第三方模型名 |
| `EMBEDDING_DIMENSIONS` | 否 | 仅 `text-embedding-3-*` 支持降维 |
| `RERANK_BASE_URL` / `RERANK_MODEL` | 否 | 同时配置后启用精排 |
| `RERANK_CANDIDATE_MULTIPLIER` | 否 | 精排候选池相对 Top-K 的倍数，默认 8（且至少召回 40 条） |
| `QUERY_REWRITE_ENABLED` | 否 | 是否启用查询改写；启用时与用户原话双路召回，默认 `false` |
| `LLM_BASE_URL` | 是 | OpenAI 兼容 `/v1` 地址 |
| `LLM_API_KEY` | 否 | API Key |
| `LLM_MODEL` | 是 | 如 `gpt-3.5-turbo` 或第三方模型名 |
| `WEAVIATE_HOST` / `WEAVIATE_PORT` | 否 | 默认 `localhost:8080` |
| `WEAVIATE_API_KEY` | 否 | 启用 API Key 认证时填写 |
| `TOP_K` | 否 | 召回数量，默认 5 |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | 否 | 分块大小 / 重叠，默认 800 / 100 |
| `COMMON_PROJECT_ID` | 否 | 公共语料桶，默认 `common`；CLI 与 Playground 读取同一桶 |
| `COMMON_PROJECT_FALLBACK` | 否 | 未明确选择来源时是否自动检索公共桶；关闭后，用户已挂载的公共来源仍可正常检索 |
| `AGENT_MAX_STEPS` | 否 | Agent 单轮最多的推理+工具往返步数，默认 8 |
| `AGENT_MAX_BLOCKS` | 否 | 单次 `/agent` 请求接收的最大文档块数，默认 800 |
| `BRAVE_API_KEY` / `TAVILY_API_KEY` | 否 | 「添加来源 · 全网检索」的付费/API Key provider；都不填也会继续降级 |
| `SEARXNG_URL` | 否 | 自建 SearXNG 的 `/search` 地址，无需第三方搜索 API Key |
| `DUCKDUCKGO_SEARCH_ENABLED` | 否 | 是否开启 DuckDuckGo HTML 无 Key 兜底，默认 `true` |
| `WEB_SEARCH_CACHE_TTL_MS` | 否 | 全网搜索进程内缓存时间，默认 600000 ms；`0` 禁用 |

全网检索按 `Tavily → Brave → SearXNG → DuckDuckGo` 顺序取第一个有结果的 provider；遇到限流（429，会读 `Retry-After`）、服务端错误或网络故障会退避重试最多两次，`401/403` 这类 Key 问题则直接降级到下一个 provider。DuckDuckGo 走 POST，被反爬拦截时自动改用 lite 版。

结果支持翻页：接口的 `offset` 表示跳过前多少条，前端「加载更多」按每页 10 条递增，最深 200 条。各 provider 的翻页能力不同（Brave 最多 10 页、Tavily 只能取前 20 条、SearXNG/DuckDuckGo 更深），翻不到那么深的 provider 会被跳过，是否还有下一页由响应里的 `hasMore` 给出。

翻页会**钉住首页命中的那个 provider**：前端把首页响应里的 `provider` 原样回传，后端只用它翻。各引擎的结果序列互不相同，中途换引擎会让 `offset` 对不上，翻出来的结果既可能重复也可能整段跳过。钉住的引擎这一页失败时，接口直接报错让用户重试同一页，不会偷偷降级换引擎。

公网 provider 全部不可用或无结果时，「添加来源」的首页会自动切回本地知识库的检索结果；翻页翻到底则只提示「没有更多」，不会把你甩回本地结果。

## 关键设计说明

1. **Bring-your-own-vectors**：Weaviate 以 `vectorizer: none` + `ENABLE_MODULES: ''` 启动，向量完全由 Node.js 应用调用 Embedding API 生成后写入，不依赖 Weaviate 内置模型。
2. **兼容 OpenAI 协议**：Embedding（`/embeddings`）与 LLM（`/chat/completions`）均走 OpenAI 兼容协议，可直接替换为任意第三方或本地端点（Ollama、LM Studio、vLLM 等）。
3. **PDF 文本提取与 OCR 回退（逐页决策）**：先用 poppler 的 `pdftotext -layout` 一次抽出全文文字层，
   按换页符切页，**逐页**判断文字层是否可用；只有抽不出字的那几页才用 `pdftoppm` 渲染成图交给
   本机 Tesseract。同一页的文字层与 OCR 结果二选一（按质量分），不取并集——它们是同一页的两种
   排版形态，混在一起等于把同一句话用两种缩进各留一份。

   这么改是因为「整篇一起判断」在图文混排 PDF 上是错的：正文有文字层、插图页是扫描件时，
   只要正文够多就整篇跳过 OCR，插图页一个字都进不了库（实测 8 页文档漏掉 2 页、少 3k 字符）；
   反过来只要有几页是图，几百页的文档就要整篇 OCR 一遍。

   单页 OCR 按需逐级加码，正常正文页只跑一次 tesseract：基准 PSM 一遍 -> 版式像表格/图文混排
   就换个 PSM 重认**同一张图** -> 仍不合格才提高分辨率**重新渲染**再认一次。旧实现第二步传的是
   放大后的 dpi 却没重渲染，等于拿错的分辨率参数认同一张图，白花一倍时间还误导 tesseract 的
   内部缩放。并发从写死的 4 路改为按 CPU 核数推算（`OCR_CONCURRENCY`）。

   `OCR_MAX_PAGES` 的语义也随之改成它本来该有的意思——**最多 OCR 多少页**的自保上限（文字层
   不受限制），超出的页在日志里点名。旧实现拿它做「按页数拆成多个小 PDF」，靠 `pdfseparate`
   拆成单页再 `pdfunite` 合回去，2N 次 poppler 进程加一份临时副本；现在 `pdftoppm -f N -l N`
   直接按页渲染，拆分环节整个删掉，注入正文的 `--- PDF 分段 N/M ---` 标记也一并消失。
4. **PDF 文字层的清洗边界**：文字层只做安全的规范化——去控制字符、去行尾空白、剔纯页码行；
   **刻意不做** trim / 去空行 / 压缩连续空格 / 全局去重。这四件事此前是复用 OCR 那套清洗做的，
   而下游全靠它们活着：`outline.ts` 按缩进认表格与代码块、按空行认无编号标题（摘要/结论），
   `chunker.ts` 按换页符 `\f` 给每个分块标页码。清洗一过，`\f` 被行 trim 吃掉（JS 的 `trim()`
   把换页符当空白）、空行被过滤、`-layout` 的列对齐塌成单空格，于是：页码元数据整份文档全空、
   「摘要」这类标题降级成正文、表格变成一串单空格分隔的词。

   全局去重的破坏更直接：它按整份文档的行做 `Set` 去重，跨页重复的表头、重复的表格行、
   相同的条款都被当噪声删掉。实测一份 32 页的扫描件，正文只剩 8 页的量（12994 字符），
   改成逐页去重后是 57191 字符。

   本仓库 `common` 库那三份 PDF 上的实测（同机、同 `.env`，改造前后各跑一次）：

   | 文档 | 改造前 | 改造后 |
   |---|---|---|
   | LangChain 手册（42 页，纯文字层） | 0.2s / 63438 字符 / 103 块 / **页码 0** | 0.2s / 100222 字符 / 139 块 / 页码 139（1~41） |
   | 银行间报告（75 页，其中 7 页无文字层） | 0.1s / 67498 字符 / 144 块 / **页码 0** | 3.6s / 82525 字符 / 149 块 / 页码 149（1~74） |
   | 金融学常识（147 页，整本扫描件） | 134.2s / 176883 字符 / 292 块 / **页码 0** | **75.0s** / 177757 字符 / 299 块 / 页码 299（1~146） |

   三行各说明一件事：纯文字层的文档一个字都不用 OCR，却因为全局去重白丢了 37% 的正文；
   图文混排的报告那 7 页此前是**整页缺失**的（多花 3.5s 换回 15k 字符）；整本扫描件的正文量
   基本没变（书里本来就少有逐字重复的行），赢在**时间减半**——并发从写死 4 路放开到按核数走，
   而且不再为「更高 DPI 复核」白跑一遍 tesseract。
5. **分块策略**：按 Markdown 标题切块，块内按句子贪心打包，相邻块保留 overlap 重叠，标题作为上下文前缀保留，提升召回质量。
   页码跟到句子这一级：一个跨 8 页的长章节，各分块记的是自己起始那一页，而不是整章都记章节起始页。
6. **文档标识用内容哈希，不用文件名**：Weaviate 里每个分块只带 `docId = sha256(解析后文本)`，
   不存文件名——文件名会重名、会被改名，拿它当索引主键会让同一份资料在库里分叉、让重名文件互相覆盖。
   原始文件名连同版本号存在 SQLite 的 `documents` 表里，由后端接口（`GET /api/projects/:id/sources`、
   检索结果回填）按 `docId` 关联查出来给前端展示。由此还顺带得到两个性质：同一份内容换个文件名重传
   不会重复入库、只更新展示名；同名文件换了内容则算新版本，旧版本的分块会被显式清掉。
7. **按文件名找文档也在业务层做**（`FILENAME_SCOPE`，默认开）：BM25 只搜 `text`、向量只由正文生成，
   文件名从来不参与召回打分——所以「XX周报里说了啥」这类问法，靠向量检索只能指望正文里恰好写了
   同样的字。检索前先拿用户原话去 SQLite 的 `documents` 表匹配文件名（最长公共子串，≥4 字且含
   汉字/字母；纯数字要 ≥8 位，避免「2026」误撞到日期开头的文件名），命中就把这次检索限定在这几份
   文档内。扩展名两侧都按**已知后缀表**（`.pdf/.doc/.docx/.wps/.md/.markdown/.txt/.html/.ppt(x)/.xls(x)/…`，
   大小写不敏感）剔除后再比——不能用 `path.extname` 一刀切，那会把 `方案.v2` 砍成 `方案`；后缀本身也
   不参与匹配，否则「xxx.pdf 讲了什么」会把库里所有 PDF 都算成命中。与「来源」面板的勾选取交集
   （没勾的不会被偷偷放回来），收窄后召不到内容则退回原范围重搜。
   同一套匹配也接在「添加来源 · 检索召回」上，但那里是**并入**而不是收窄：命中的文档直接补进候选
   列表并排在最前、不受相关度阈值约束（正文没召回到就取首块当佐证片段），因为在那个弹窗里
   直接输文件名本来就是最常见的找法。
   文件名一旦用于收窄范围，就会从检索式里摘掉再去做改写 / 向量化 / BM25：像 `2608.09867v1`
   这种编号留在 query 里会主导 embedding，把召回整体拉向「数字密集」的分块（附录数值表格、
   带年份页码的参考文献），正文反而进不了 topK。
8. **章节感知的候选池**（`SECTION_APPENDIX_WEIGHT` / `SECTION_BOILERPLATE_WEIGHT`）：入库时
   chunker 已把章节结构写进 `metadata.headingPath`，检索时据此给附录、参考文献降权。起因是实测
   一篇论文入库后 760 个分块里 631 块属于 Appendix、24 块属于 References，正文只有 102 块——
   从 760 块里捞 topK 条，光按比例就极可能全捞到附录和文献列表。权重只参与**排序**、不参与
   相关度阈值判断：两者混在一起会双重惩罚，让「这篇论文引用了哪些参考文献」这类参考文献
   才是正确答案的问题一条都召不回。同理只降权、不剔除——附录里也有真内容。
9. **全局性问题按目录取正文**（`GLOBAL_CONTEXT_ENABLED`，默认开）：「整篇讲了什么」「有哪些
   关键结论」这类问题，答案不在某几个分块里而在文档的整体结构中，topK 条天然答不好。检索范围
   已收窄到 1~2 份文档时改走另一条路径：按章节优先级（摘要/引言/结论 > 其余正文 > 附录，
   参考文献不进）在字符预算内取正文，不做相关度截断，最后按原文顺序喂给 LLM。
   问题属于「整体」还是「局部」由查询改写那一次 LLM 调用顺带输出（`QUERY_REWRITE_ENABLED`
   开启时零额外延迟），关闭改写或模型没按格式输出时退回关键词规则。范围超过 2 份文档时
   不走这条路径——那是「读整个库」，不是「读这份文档」。Playground 的「检索过程」会显示
   本轮走的是哪条策略。
10. **主命中排在补进来的邻块之前**：相邻块扩展是为了避免「问题在这块、答案在下一块」被切掉，
    但邻块只是配角。名额分配仍按「主命中 -> 它的邻块」轮转（topK 有限时优先让靠前的主命中带上
    上下文），返回顺序却是全部主命中在前、邻块在后：邻块夹在中间会把第二、第三条真正的答案往后推，
    喂给 LLM 时最相关的内容不在最前面，评测里也白白拉低 MRR。
11. **chunk / document 两路召回共用一份查询准备**：文件名收窄 -> 摘掉文件名 -> 查询改写 -> 向量化
    这一段与召回粒度无关，此前 chunk 与 document 两条链路各写了一遍，`chunk+document` 模式下
    就变成每次提问打两次改写 LLM、做两次 embedding。抽成 `QueryPlan` 后共用一份：外部请求减半，
    也杜绝了「两路召回其实搜的不是同一句话」（改写有随机性）这种难查的偏差。混合召回的名额
    也不再是「文档命中排前面、剩下才轮到分块」——文档摘要块最多占 40% 名额，其余留给真正
    能回答问题的分块。
12. **检索链路的规模特征**（实测，合成数据、单机）：向量检索本身随语料增长是亚线性的，
    真正会随「项目文档总数」线性增长的是业务层，且都压在**同一次检索的同步路径**上：

    | 每次检索都要做的事 | 100 份 | 1k | 10k | 50k |
    |---|---|---|---|---|
    | 按文件名收窄（对每份文件名跑一次最长公共子串） | 0.3ms | 2.3ms | 27.5ms | 136ms |
    | 回填文件名（**已改为按 docId 定向查**） | — | — | — | 31ms -> 0.01ms |

    另有一处是查询体积：项目「来源」面板默认全部启用，问答 / Agent 检索每次都会把全部启用
    来源当作 `docIds` 传下来，此前 `buildWhere` 按文档数展开成 N 路 Or（1000 份来源 = 114KB
    查询串，10k = 1.1MB），**已改用 `ContainsAny` 一次带过**。注意 hybrid 模式下每次提问要发
    4 个 GraphQL 请求（原话 / 改写各一路，每路再额外查一次 BM25 命中做零命中降权），每个还
    各自内联一份约 19KB 的 query 向量——这部分是常数，但常数不小。

    还没动的是**文件名收窄**：它本质是「对项目里每一份文件名跑一次 LCS」，属于算法层面的
    O(文档数)，只能换数据结构才降得下来。当前语料远没到这个量级，故先记录不实施。真要上量时
    三条路（按代价从大到小）：

    - 在 SQLite 侧为文件名 stem 建 4-gram 倒排表，用 query 的 shingle 先粗筛候选，只对候选跑 LCS，
      开销降到 O(候选数)、与项目规模脱钩；代价是加一张表 + 迁移，入库 / 改名 / 删除都要维护索引。
    - 只压常数：进程内缓存「文档行 + 预处理好的小写 stem」，按文档变更失效。省掉每次的 SQLite
      物化与 stem 计算，但 LCS 仍是 O(N)，大致只能压到三分之一，万级以内够用。
    - 文档数超阈值就跳过文件名收窄，退回纯语义召回。零风险，但那是功能降级——「XX周报里说了啥」
      这类问法恰恰是大知识库里最常见的问法。

7. **Agent 只提案、不落笔**：Agent 无法直接修改文档，只能通过 `propose_*` 工具产出提案；
   提案在编辑器里渲染成 diff，Accept 才写入、Reject 即回滚。写权限始终握在用户手里，
   这也是 Agent 出错时的兜底——最坏情况只是多几条被拒绝的建议。
8. **原生 Function Calling**：Agent 循环走 OpenAI 兼容的 `tools` / `tool_calls` 协议，流式分片按 `index` 归并；
   推理模型的 `reasoning_content` 单独回调，保证长时间思考期间前端不空转。
9. **入库替换可补偿**：更新文档前保存旧向量快照；删除旧数据或写入新数据失败时清理半成品并恢复旧版本，
   SQLite 元数据只在向量替换成功后事务提交。空文档与无文字层的扫描 PDF 会明确失败，不会产生“0 块成功”。
10. **Embedding 索引兼容保护**：首次向量化记录 provider、model 和实际维度；后续配置不一致时拒绝混写，
    并提示更换 `WEAVIATE_CLASS` 或完整重建索引。Embedding 响应也会校验条数、空向量、非有限值与维度一致性。
11. **检索内容按不可信数据处理**：RAG 与 Agent 提示将来源放进 `<source>` 边界，明确禁止执行来源中的指令，
    降低知识库文档通过提示注入劫持系统行为的风险。

## 常见问题

- **`缺少必需的环境变量`**：先执行 `cp .env.example .env` 并填写。
- **`服务在 60000ms 内未就绪`**：确认 `docker compose up -d` 已执行且 `curl http://localhost:8080/v1/.well-known/ready` 返回 200。
- **`不支持的文件类型`**：仅支持 `.pdf` / `.png` / `.jpg` / `.jpeg` / `.bmp` / `.gif` / `.webp` / `.docx` / `.md` / `.markdown` / `.txt`。
- **`文档没有可提取文本`**：通常是扫描版 PDF；先使用 OCR 生成文字层再上传。系统会返回明确错误，
  不会把它当成成功入库的空文档。
- **`当前配置 ... 与索引 ... 不兼容`**：Embedding 服务、模型或维度发生变化。请切换到新的
  `WEAVIATE_CLASS`，或清空该 class 后用同一配置完整重建，不能把不同向量空间混在一起。
- **日志出现「已忽略 N 条没有 docId 的历史数据」**：这些是把文档标识从文件名改成内容哈希（`docId`）之前入库的
  老对象，既关联不到文件名也无法按 `docId` 预览/删除，检索时已被跳过。清掉后重新入库即可：
  `curl -X DELETE http://localhost:8080/v1/schema/Document`，然后重启服务（会自动重建 schema）并重新 `npm run ingest`。
  评测数据集同样要重跑 `npm run eval:gen`（老数据集按文件名记 gold，加载时会直接报错提示）。
