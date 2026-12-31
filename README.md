# RAG 系统（pdftotext + Embedding + Weaviate + LLM）

一套可运行的 Node.js（TypeScript）RAG 系统，包含两条核心链路：

```
【数据入库链路（Offline）】
原始文档(PDF/图片/OCR扫描件/DOCX/Markdown/TXT) -> 文本提取 -> 分块 -> Embedding -> Weaviate
                                     └-> SQLite 文档版本 / 项目来源关系

【召回问答链路（Online）】
用户提问 -> 原始 Query + 可选改写 Query 双路召回 -> Rerank -> 相邻块扩展 -> LLM 流式回答
```

> [English summary](#english-summary) · 许可证 [MIT](LICENSE) · 参与开发见 [CONTRIBUTING.md](CONTRIBUTING.md) · 安全问题见 [SECURITY.md](SECURITY.md)

## 当前 RAG 能力边界（需持续同步维护）

> 说明：本节用于记录当前仓库中 RAG 的真实能力边界，后续只要调整检索策略、文档处理、Agent 能力或外部服务接入，都应同步更新此节，避免“实现已增强但文档未更新”的失真描述。

### 已具备的能力

- 文档入库：支持 `.pdf`、图片（OCR 扫描件）、`.docx`、`.md`、`.txt` 等基础格式，并已扩展 `.html`、`.csv`、`.xml`、`.doc`、`.ppt`、`.pptx` 等常见文档类型，执行解析 -> 清洗 -> 分块 -> embedding -> Weaviate 写入；支持内容去重、版本追踪与项目桶隔离。
- 检索增强：不仅是向量召回，还融合查询改写、BM25/向量混合搜索、候选扩容、rerank、文件名范围收窄、全局性问题按目录取正文等策略；同时支持按“分块 / 文档 / 混合召回”控制召回粒度。
- 文档召回：新增 `recallMode` 维度，支持 `chunk`、`document`、`chunk+document` 三种模式，并在 Playground / API 中暴露选项，允许在相同语料上比较不同召回粒度的效果。
- 问答：以 `query -> retrieve -> context -> LLM stream answer` 为主链路，明确要求仅依据上下文资料回答，禁止虚构。
- 多来源 / 多项目：支持公共库与项目桶、文档映射、来源过滤，以及查询范围控制。
- Agent 编辑：不仅支持问答，还支持“选中文本 -> 检索上下文 -> 改写文本”的文档编辑型 Agent 流程。
- 改动可溯源：`propose_replace` / `propose_insert` 可带 `sources`（本轮 `search_knowledge` 返回的来源编号 `S1`/`S2`…），工具层校验编号必须真实存在、编造即报错回填让模型自纠；提案卡片展示依据，用户 Accept 后来源落成正文里的引用角标（citation mark，悬停看原文片段）。于是「依据知识库改的」与「模型自己写的」在正文里可区分。
- 模型分层：`complete()` 的调用方（行内续写 / 后台校对 / 查询改写）全是高频短任务——跑得频繁、产出很短、
  质量要求低一档，用主模型纯属浪费额度且会拖慢交互。它们改走 `LLM_FAST_MODEL`，未配置时回退到主模型、行为不变。
  一致性巡检刻意**不**走快模型：判断"这段话和资料对不对得上"要真读懂两边，快模型容易把"资料没提到"误报成"写反了"，
  而误报比漏报更伤信任。
- 额度可见：轨迹里早就有耗时，缺的是花了多少。Agent 与后台任务的每次 LLM 往返都把 token 用量落库
  （而不是只推给前端——关掉页面这轮的账就没了，成本恰恰要跨天累计才看得出问题），统计面板按模型分组展示。
  上游网关不返回 `usage`（需支持 `stream_options.include_usage`）时显示「暂无数据」，不显示偏低的假数字。
- 知识沉淀回流：一轮问答得出的结论可以一键存回知识库，复用与上传文档完全相同的入库管线，
  下次提问就能被正常召回。来源名带「结论 ·」前缀与日期——列表里要一眼看出这条不是上传的原始资料，
  而是项目自己讨论出来的，两者可信度不是一回事。
- AI 参与度追溯：导出前给出溯源概览——本文多少比例的内容标注了知识库依据、依据了哪几份来源。
  这是引用绑定的直接副产品。注意它统计的是**有出处的内容**，不是「AI 写了多少」：没有检索依据的改动
  与用户手写的内容都不计入。
- 记忆按项目隔离：跨会话记忆此前是全库共享的——在 A 项目学到的「这份文档要口语」会原样注入 B 项目的每一轮提示词。
  现在写入与读取都带项目；项目隔离上线之前的老数据没有归属，仍对所有项目生效并在面板上标为「全局」
  （无从判断该归给谁，静默丢弃等于凭空抹掉用户教过的东西）。删除项目会清掉它的记忆，但不碰全局条目。
- 按文档办事：`list_sources` 列出项目里可检索的文档（编号 + 文件名 + 版本），`read_source` 按编号或文件名读某一份的正文
  （复用「全局性问题按目录取正文」那条路径，按章节优先级在预算内取，不是简单截断）。在此之前 Agent 完全看不见
  "项目里有哪些文档"、只能盲搜关键词——这一条空白同时挡住了「这两版有什么差异」和「从这几份里各抽一组字段出来」
  这两类最常被要求的活。读来的分块同样进本轮来源池，因此据此提出的改动照样能用 `sources` 溯源。
- 后台作业：Agent 不再只能"当场干完"。`/agent` 是绑在一个 HTTP 连接上的同步 SSE，关掉页面这轮就没了，
  所以它只能承接"改这一段"这类小任务；后台作业把它解耦成绑在一条 job 记录上——用户发起后可以关页面，
  跑完的结果是一批待审提案，落在与前台完全相同的 proposals 表里，因此审阅流、改动地图、提案落位打分全部原样复用。
  任务按项目串行（同一份文档上并发跑两个改写任务，提案会互相打架），每个任务自带一个正式会话。
  进程重启时残留的任务标为「已中断」而**不自动续跑**——中断发生在一次 LLM 往返中间，硬接着跑只会得到上下文残缺的续篇。
- 一致性巡检：后台检查不止语言层。开启后除错别字/语病外，还会拿段落原文去检索知识库，报三类问题——
  **口径冲突**（正文断言与资料对不上，提示里带上是哪份资料）、**术语违规**（违反项目术语表与风格约定）、
  **段落自相矛盾**。它是独立开关、独立端点：比校对多一次 embedding + 检索，成本差一个数量级，
  不该让"我只想查错别字"的用户也付这笔钱。检索范围跟着「来源」面板的勾选走。
- 依据已过期告警：角标里连同来源版本号一起存下；来源文档被重新入库或删除后，正文里依据它的**那几句**会标成红色，左侧大纲同时把它作为第三类标记计数。判定与会话来源快照共用 `isSourceStale`，检查只查一次 SQLite 版本号、不调用 LLM，因此默认开启，也不与后台校对共用那套「Agent 在跑就别发请求」的闸门。
- 编辑器交互：AI 入口就地化——选中文字按 `⌘K`（或空段落打 `/`）在选区旁直接展开指令输入框，不再弹居中模态；Agent 执行时正文区顶部有跟随步骤的实时状态带；每轮结束按本轮实际产出（有无待审阅 diff、是否检索过知识库、是否失败）给出“下一步”接话建议；侧栏输入框支持 `@` 点名来源，把该轮检索范围显式收窄到被 @ 的文档。
- 编辑器工作台：同一项目下可并存多段会话（换话题是「放下」而不是「毁掉」，服务端按首条消息自动起标题）；左侧大纲同时是一张改动地图，逐节标出「几处 AI 改动待审阅 / 几处校对问题 / 几处依据已过期」，并支持整节交给 Agent 处理或整节批量采纳、拒绝；`⌘F` 查找替换除字面替换外，还可把命中的 N 处交给 Agent 逐处结合上下文判断该不该改。
- 网络补充：支持 Tavily / Brave / SearXNG / DuckDuckGo 这类外部搜索兜底，具备“本地知识库 + 网络检索”双线能力。
- 评测能力：**检索侧**具备数据集生成、命中率/MRR、gold 存活性检查与 liveness 过滤；**生成侧**有编辑质量基线——把用户真实的 Accept / Reject 沉淀成正例与反例（`eval:edit-gen`），改提示词 / 换预设 / 换模型后用当初那句指令在当初那块原文上回放一遍（`eval:edit`），看正例的**回归命中率**（当初采纳的改动现在还提不提得出来）与反例的**复犯率**（当初拒绝的改动现在还犯不犯）。
- 轨迹审计：输出 SSE 流、问答轨迹、JSONL 事件日志，方便追踪模型看到了什么、哪些内容被遮蔽与替换。
- 长期稳定适配：在保持旧 `searchMode` 兼容的前提下，采用增量升级策略：扩展解析器、加入 `recallMode` 抽象、在索引时写入文档摘要向量，并保留 chunk-only 作为回退行为，避免一次性大改造导致稳定性下降。

### 当前边界 / 不能等同于通用企业级 RAG

- 引用角标是「这段是怎么来的」的记录，不是强一致的绑定关系：用户后续手工改写角标范围内的文字时它随文档一起变化，系统不会去校验改完之后是否还忠于原始来源。过期告警只回答「这份依据还是不是当初那一版」，**不回答**「新版本里的说法变了没有」——后者要做跨版本语义比对，当前没有实现。引用绑定上线前写下的老角标没有版本号，一律按未过期处理（报一个说不出依据的"已过期"比不报更糟）。
- 它不是通用知识图谱或广泛工具驱动型 Agent：当前 Agent 围绕“读文档 / 检索 / 列来源 / 读来源 / 提出编辑”这类有限工具，未实现任意 shell / 浏览器 / 数据库 等通用操作系统能力。
- 后台作业是**单进程串行队列**，不是分布式任务系统：进程重启会把在跑的任务标为「已中断」且不自动续跑。跨进程调度要引入的运维复杂度远超它在这个场景里能换来的东西，故刻意不做。
- `read_source` 读的是**按章节优先级在预算内选取**的正文，不保证是全文；「逐字比对两份长文档」这类需求它给不了完整答案，能做的是抓住结构与要点层面的差异。
- 溯源概览回答的是「这篇文档有多少话是有出处的」，**不是**「AI 写了百分之多少」：没有检索依据的 AI 改动不带角标，用户手写的内容也不带，两者在统计里无法区分。
- 额度统计依赖上游网关返回 `usage`；不支持 `stream_options.include_usage` 的网关下这块会一直是空的。另外它只记 Agent 与后台作业两条主链路——续写/校对/巡检那些高频短任务逐条记账的写入量会盖过它们本身的成本。
- 编辑质量评测在**单块载体**上回放（proposals 只存了目标块，没有整篇正文快照），衡量的是局部编辑口味而非全文改写能力；判定用 LLM，本身带噪声，指标适合看趋势而不是当作精确数值。
- 本地 ingest 已扩展到 HTML / CSV / XML / DOC / PPT 等常见格式，但仍依赖具体解析器和环境能力：如 Office 文档需命令行工具或文本提取器支持，无法保证任意复杂文件都能稳定落地。它是“覆盖常见格式而非毫无限制的万能格式兼容”。
- 依赖外部系统与环境：如 PDF 依赖 `pdftotext`，OCR 依赖 Tesseract，向量库依赖 Weaviate，LLM 需配置 API Key，故它不是纯离线/纯本地闭环方案。
- 文档级召回已成为与 chunk 召回并行的第二层召回维度，但它仍然是一个“摘要向量 + 召回过滤”的工程方案，而不是通用长上下文深度理解系统；全局性问题仍然需要结构信息和目录引导。
- 结果稳定性高度依赖语料质量、分块逻辑、查询改写、召回粒度选择与评测数据；该仓库采用“增量兼容 + 回退策略”的长期稳定方案，优先确保已有链路稳定，而不是一次性大改造。
- 规模上限：向量库那层是亚线性的（HNSW），但检索链路的业务层里还留着一处**与项目文档总数成正比**的同步开销（按文件名收窄，见 [设计说明](docs/design-notes.md)「检索链路的规模特征」）。万级文档以内可用，十万级需要先换数据结构。
- 即使支持引用来源，也不能自动解决复杂跨文档推理、工具编排和真实业务闭环自动化；本质上仍是“先召回，再让 LLM 生成”。

### 一句话总结

这个仓库当前的能力边界是：本地知识库 RAG + Agent 文档编辑器，能够完成文档摄入、检索、问答、文档改写、网络补充搜索，改动可溯源到具体来源并在来源更新后告警，后台可接长任务，检索与生成两侧都有可回归的评测基线；但它不具备通用企业知识助手所需的广泛工具编排能力，也不支持任意格式/任意任务的无约束自动化。

后续任何功能增强（例如新检索策略、支持新文件类型、增加 Agent 工具、扩大多模态能力）都需要同步更新本节，确保文档与代码保持一致。

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [docs/platform-support.md](docs/platform-support.md) | 外部工具（Poppler / Tesseract）的**平台支持矩阵**：macOS 已实测；Linux / Windows 兼容方案、`.exe` 路径写法与「少装或不装」的替代方案 |
| [docs/configuration.md](docs/configuration.md) | 环境变量逐项说明、全网检索降级与翻页行为 |
| [docs/evaluation.md](docs/evaluation.md) | 检索评测：判定模型、gold 存活性检查、调参注意事项与历史实测记录 |
| [docs/design-notes.md](docs/design-notes.md) | 关键设计说明：PDF 逐页 OCR、分块、召回策略、规模特征与 Agent 安全边界 |
| [docs/agent-editor.md](docs/agent-editor.md) | Agent Editor：交互设计、过程可见、关键实现、能力与 HTTP 端点清单 |
| [web/README.md](web/README.md) | 前端包 `@rag-ts-study/web` 的目录结构说明 |

## 目录结构（精简）

```
rag-ts-study/
├── src/
│   ├── services/        # 外部系统客户端：Weaviate / Embedding / LLM / Rerank / 解析 / OCR / 检索
│   ├── agent/           # Agent 主循环、工具、轨迹、后台作业
│   ├── eval/            # 评测数据集、gold 匹配、指标、编辑基线
│   ├── cli/             # ingest / ask / eval* / doctor
│   ├── server.ts        # HTTP 服务（SSE 流式问答 + /agent）
│   └── config.ts        # 环境变量加载与校验
├── web/                 # 前端包：React 19 + TanStack Router + TipTap
├── scripts/             # 跨包集成测试与回归脚本（tsx 直接运行）
├── docs/                # 平台支持、配置、评测、设计说明、Agent Editor
├── eval/datasets/       # 默认只有 README；评测集本地生成、不随仓库分发
├── examples/sample.md   # 可自由使用的示例文档
├── docker-compose.yml   # Weaviate（带 gse_ch 中文分词修复）
├── .env.example         # 环境变量模板
└── .github/workflows/   # CI：typecheck + test
```

## 快速开始

**前置条件**

- Node.js ≥ 20、pnpm 10（版本已写在 `package.json` 的 `packageManager`，可用 `corepack enable` 启用）。
- Docker（运行 Weaviate）。
- 外部工具：处理 PDF / 图片 / 旧版 Office 需要 Poppler 与 Tesseract。**当前只有 macOS 经过实测（默认支持）**；
  Linux 与 Windows 是兼容方案（未实测），安装方式与可选项见 [docs/platform-support.md](docs/platform-support.md)。

| 平台 | 外部工具状态 | 安装 |
| --- | --- | --- |
| macOS | ✅ 已实测，默认支持 | `brew install poppler tesseract tesseract-lang`（仅缺 OCR 时可只装前者） |
| Linux | 🟡 兼容方案，未实测 | `sudo apt install poppler-utils tesseract-ocr tesseract-ocr-chi-sim`（Fedora / Arch 见文档） |
| Windows | 🟡 兼容方案，未实测 | 装 Poppler for Windows + Tesseract（UB Mannheim），在 `.env` 把四个 `*_BIN` 指向 `.exe` 完整路径；或用 WSL2；见文档 |

> 只入库 `.md / .txt / .docx / .html / .csv / .xml` 不需要任何外部工具。装完可执行 `pnpm check:tools` 自检。
> 大文件建议调低 `OCR_DPI`；`PDFTOTEXT_LAYOUT` 不建议关闭——版面缩进是识别表格与标题层级的主要依据。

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

填写 `.env` 中的 `EMBEDDING_*`、`LLM_*`（必填）。真实密钥只放 `.env`；逐项说明见 [docs/configuration.md](docs/configuration.md)。

### 3. 安装依赖

```bash
pnpm install
```

### 4. 数据入库

```bash
# 入库单个文件（.md/.txt 直接读取；.docx 走 mammoth；.pdf/.png/.jpg 走本机 Poppler + Tesseract）
pnpm ingest ./examples/sample.md
# 入库整个目录（递归）
pnpm ingest ./docs
# 指定项目桶：不加 --project 时统一落在公共库（COMMON_PROJECT_ID，默认 common），
# 公共库对所有项目可见；需要区分时用 --project 挂到独立的桶下
pnpm ingest ./docs --project my-docs
# 同一桶内按「解析后文本的 sha256」查重：内容相同的文件（哪怕换了文件名/路径）默认跳过，
# 改了分块或元数据逻辑要重建索引时加 --force
pnpm ingest ./docs --force
```

### 5. 召回问答

```bash
# 单次提问
pnpm ask -- "这份文档讲了什么？"
# 交互式多轮问答
pnpm ask
```

### 6. 检索质量评测（可选）

评测集从**你自己项目的真实语料**反向出题，不依赖任何内置测试文档：

```bash
pnpm eval:gen -- --project my-docs --per-source 5   # 生成 eval/datasets/my-docs.json
pnpm eval:retrieval -- --project my-docs            # 命中率 / MRR，未命中时退出码 1
pnpm eval:retrieval -- --project my-docs --check-only   # 只检查 gold 是否仍存活
```

数据集含语料原文摘录，**默认不提交**（已写入 `.gitignore`）；确认版权与脱敏允许后再自行纳入版本管理。
判定模型、存活性检查、历史调参记录见 [docs/evaluation.md](docs/evaluation.md)。

### 7. 启动 Web 服务

```bash
pnpm build        # 首次需要：构建 Express 服务与前端（web/dist 不随仓库提交）
pnpm start        # 生产模式：同源托管前端 + API，默认 http://127.0.0.1:3000
# 开发模式（前端热更新）：
pnpm dev:server   # 终端 1：API
pnpm dev:client   # 终端 2：前端 http://localhost:5173
```

```bash
curl -N -X POST http://127.0.0.1:3000/ask \
  -H 'Content-Type: application/json' \
  -d '{"question":"介绍一下这个系统"}'
```

SSE 响应格式：`{"type":"delta","content":"..."}` 逐 token，随后 `{"type":"sources",...}`，最后 `{"type":"done"}`。

### 8. Agent Editor（AI Native 文档工作台）

生产模式访问 `http://127.0.0.1:3000/editor`，开发模式访问 `http://localhost:5173/editor`。
它把编辑器重构成**以 Agent 为第一执行者**的工作台：Agent 自己读文档、检索知识库、决定改哪几处，
产出的是**编辑提案**，以 diff 形式落在正文里，每一处都要你 Accept 才生效；另有行内续写、一致性巡检、
引用溯源与过期告警、后台作业等能力。交互设计、关键实现与全部 HTTP 端点见 [docs/agent-editor.md](docs/agent-editor.md)。

### 9. 问答轨迹（Playground）

Playground 每一轮问答都会产出一份**追加式事件日志**（形态参照 DeepSeek Harness 的 session log）：
事件带全局递增的 `seq`、封闭的 `type`，以及标明它与模型上下文关系的 `surface`：

| surface | 含义 |
| --- | --- |
| `current` | 本轮真的进了模型上下文（system prompt、保留的历史、注入的资料、最终回答） |
| `shadowed` | 曾属于上下文但被压缩/截断替换掉（例如超出 `AGENT_MAX_HISTORY_TURNS` 的历史轮次） |
| `log-only` | 从未进入上下文的观测数据（查询改写、召回指标、token 用量、耗时、推理内容） |

压缩用 `{ op: 'replace', start, end }` **遮蔽**而不是删除条目，因此「这条资料到底进没进 prompt」
「被谁替换掉的」事后仍然可查。落盘为一个会话一个 JSONL 文件（`data/trajectories/<sessionId>.jsonl`，首行 header），
可直接 `tail` / `grep` / 手工修，也可拿去做离线评测与重放：

```bash
curl http://127.0.0.1:3000/trajectories                       # 列出全部会话轨迹
curl "http://127.0.0.1:3000/trajectories/<sessionId>?format=jsonl" -O   # 下载原始 JSONL
```

前端在 Playground 右侧常驻一块轨迹面板：按 surface 筛选、按轮次切换、逐条展开看原始 payload，并可一键导出 JSONL。
自测见 `pnpm test:trajectory`。

## 安全提示（请先读）

本项目定位为**本机 / 可信内网的单用户工具**，**没有任何认证、授权与租户隔离**：

- 服务默认只监听 `127.0.0.1`。不要把 `HOST` 改成 `0.0.0.0` 后直接暴露公网；确需对外访问，请放在带认证、限流与访问控制的反向代理之后。
- Weaviate 的 `docker-compose.yml` 为本地学习关闭了认证，同样只应在本机或可信网络使用。
- API Key 只放 `.env`；不要提交 `data/`、真实知识库文件或含第三方原文的评测集。
- 文档文本会发送给你在 `.env` 中配置的 Embedding / LLM / 搜索服务；知识库内容与网页结果按不可信数据处理，但模型仍可能受提示注入影响。

完整安全模型、漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 开发与测试

```bash
pnpm check:tools  # 检查当前平台下 Poppler / Tesseract 是否可用（只处理纯文本格式时可忽略）
pnpm typecheck    # 服务端 + 编辑器核心 + React 路由层类型检查
pnpm test         # 编辑器、Agent 工具同步、RAG 核心与外部工具平台提示等回归测试
pnpm build        # 构建服务端与前端
```

CI（GitHub Actions，Ubuntu + Node 20）在 push / PR 时运行 `pnpm typecheck` 与 `pnpm test`。

## 常见问题

- **`缺少必需的环境变量`**：先执行 `cp .env.example .env` 并填写 `EMBEDDING_*` 与 `LLM_*`。
- **`服务在 60000ms 内未就绪`**：确认 `docker compose up -d` 已执行且 `curl http://localhost:8080/v1/.well-known/ready` 返回 200。
- **`找不到可执行文件 "pdftotext"` / `"tesseract"`**：按报错里的平台提示安装，或运行 `pnpm check:tools`；Windows 需在 `.env` 填 `.exe` 完整路径。见 [docs/platform-support.md](docs/platform-support.md)。
- **`不支持的文件类型`**：支持列表以 `src/services/document.ts` 的 `SUPPORTED_EXTENSIONS` 为准（`.pdf` `.png` `.jpg` `.jpeg` `.bmp` `.gif` `.webp` `.html` `.htm` `.csv` `.xml` `.doc` `.docx` `.ppt` `.pptx` `.md` `.markdown` `.txt`），报错文案会直接列出当前全量列表。
- **`文档没有可提取文本`**：通常是扫描版 PDF 或图片。确认 `OCR_ENABLED=true` 且 `pdftoppm` / `tesseract`（含中文语言包）可用；系统会返回明确错误，不会把它当成成功入库的空文档。
- **`当前配置 ... 与索引 ... 不兼容`**：Embedding 服务、模型或维度发生变化。请切换到新的 `WEAVIATE_CLASS`，或清空该 class 后用同一配置完整重建，不能把不同向量空间混在一起。
- **日志出现「已忽略 N 条没有 docId 的历史数据」**：这些是把文档标识从文件名改成内容哈希（`docId`）之前入库的老对象，检索时已被跳过。清掉后重新入库即可：`curl -X DELETE http://localhost:8080/v1/schema/Document`，然后重启服务（会自动重建 schema）并重新 `pnpm ingest`。评测数据集也要重跑 `pnpm eval:gen`。

## English summary

A TypeScript RAG workbench: document ingest (PDF / images via Poppler + Tesseract OCR, DOCX / Markdown / HTML and more),
Weaviate hybrid retrieval with rerank, streaming grounded Q&A, and an AI-native editor where an Agent only proposes diffs
that a human accepts or rejects — with source attribution, stale-citation warnings, background jobs and retrieval / edit
evaluation. Runs as a single-user local tool (no authentication; binds `127.0.0.1` by default).
macOS is the tested platform; Linux and Windows are documented compatibility options (see [docs/platform-support.md](docs/platform-support.md)).
Licensed under [MIT](LICENSE).

## 许可证

[MIT](LICENSE) © 2026 Apple Sun。第三方依赖与外部工具的许可情况：项目直接依赖均为 MIT / BSD / Apache-2.0；
Poppler（GPL-2.0）与 Tesseract（Apache-2.0）以独立可执行文件调用、不链接进本项目代码。
若你重新分发集成镜像，请自行复核所打包外部工具的许可证义务。
