# 环境变量说明

> 本文原为 README 的「环境变量说明」一节。可直接复制的模板见 [`.env.example`](../.env.example)；真实密钥只放 `.env`（已忽略，不入库）。

## 服务与外部工具

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `HOST` | 否 | HTTP 服务监听地址，默认 `127.0.0.1`（仅本机）。**本项目没有认证**，设为 `0.0.0.0` 前请阅读 [SECURITY.md](../SECURITY.md) |
| `PORT` | 否 | HTTP 服务端口，默认 `3000` |
| `PDFTOTEXT_BIN` | 否 | `pdftotext` 可执行文件路径，默认从 `PATH` 找 `pdftotext`；Windows 填 `.exe` 完整路径 |
| `PDFTOTEXT_LAYOUT` | 否 | 是否保持版面布局（`-layout`），默认 `true` |
| `PDFTOTEXT_TIMEOUT_MS` | 否 | 单文件提取超时，默认 60000 |
| `OCR_ENABLED` | 否 | 文字层抽不出字的页是否逐页回退到 Tesseract OCR，默认 `true`；设为 `false` 后不需要 `pdftoppm` / `tesseract` |
| `TESSERACT_BIN` | 否 | `tesseract` 可执行文件路径，默认从 `PATH` 查找；Windows 填 `tesseract.exe` 完整路径 |
| `OCR_PDFTOPPM_BIN` / `OCR_PDFINFO_BIN` | 否 | OCR 与分页所用的 Poppler 工具路径，默认 `pdftoppm` / `pdfinfo`；Windows 填对应 `.exe` 完整路径 |
| `OCR_LANG` | 否 | Tesseract 语言包，默认 `chi_sim+eng`；只装英文包时改为 `eng` |
| `OCR_DPI` / `OCR_TIMEOUT_MS` | 否 | OCR 渲染精度与整份文件的 OCR 超时（默认 600000） |
| `OCR_MAX_PAGES` | 否 | 单份 PDF 最多走 OCR 的**页数上限**（默认 200）；文字层不受此限制，被跳过的页会在日志里点名 |
| `OCR_CONCURRENCY` | 否 | 同时 OCR 的页数，默认 `max(2, min(8, CPU 核数 - 1))` |

各平台的安装方式、Windows 的 `.exe` 路径写法与可选方案见 [platform-support.md](platform-support.md)；可运行 `pnpm check:tools` 自检。

## 模型与向量库

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `EMBEDDING_BASE_URL` | 是 | OpenAI 兼容 `/v1` 地址 |
| `EMBEDDING_API_KEY` | 否 | API Key（本地模型可留空） |
| `EMBEDDING_MODEL` | 是 | 如 `text-embedding-3-large` 或第三方模型名；本仓库评测基线用的是自建端点上的 `bge-m3`（1024 维） |
| `EMBEDDING_DIMENSIONS` | 否 | 仅 `text-embedding-3-*` 支持降维 |
| `RERANK_BASE_URL` / `RERANK_MODEL` | 否 | 同时配置后启用精排；`.env.example` 按经验值预填了 `bge-rerank-v2` 作为示例模型名，需与你的 `/rerank` 端点匹配，`RERANK_BASE_URL` 留空时不生效 |
| `RERANK_CANDIDATE_MULTIPLIER` | 否 | 精排候选池相对 Top-K 的倍数，默认 8（且至少召回 40 条） |
| `QUERY_REWRITE_ENABLED` | 否 | 是否启用查询改写；启用时与用户原话双路召回。代码兜底默认 `false`；`.env.example` 按经验值设为 `true`（评测语料上稳定正收益，代价是每次检索多一轮 LLM 延迟） |
| `LLM_BASE_URL` | 是 | OpenAI 兼容 `/v1` 地址 |
| `LLM_API_KEY` | 否 | API Key |
| `LLM_MODEL` | 是 | 如 `gpt-3.5-turbo` 或第三方模型名 |
| `LLM_FAST_MODEL` | 否 | 高频短任务（行内续写 / 后台校对 / 查询改写）用的小模型；留空回退到 `LLM_MODEL`。一致性巡检刻意不走它 |
| `LLM_MAX_TOKENS` | 否 | 单次回答输出上限，代码与示例默认 2048；`.env` 可按模型能力调大（本机实测模型设到 256000），换模型需按其上限调整 |
| `WEAVIATE_HOST` / `WEAVIATE_PORT` | 否 | 默认 `localhost:8080` |
| `WEAVIATE_API_KEY` | 否 | 启用 API Key 认证时填写 |

## 检索、分块与 Agent

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `TOP_K` | 否 | 召回数量，默认 5 |
| `CHUNK_SIZE` / `CHUNK_OVERLAP` | 否 | 分块大小 / 重叠，默认 800 / 100 |
| `SEARCH_MODE` | 否 | `vector`（纯向量）或 `hybrid`（向量 + BM25）；代码兜底默认 `vector`，`.env.example` 按评测基线填 `hybrid` |
| `HYBRID_ALPHA` | 否 | 0 = 纯 BM25 ~ 1 = 纯向量；代码兜底默认 0.5，`.env.example` 按评测基线填 0.7（实测 0.5~0.9 差异在噪声区间） |
| `COMMON_PROJECT_ID` | 否 | 公共语料桶，默认 `common`；CLI 与 Playground 读取同一桶 |
| `COMMON_PROJECT_FALLBACK` | 否 | 未明确选择来源时是否自动检索公共桶；关闭后，用户已挂载的公共来源仍可正常检索 |
| `AGENT_MAX_STEPS` | 否 | Agent 单轮最多的推理+工具往返步数，默认 8 |
| `AGENT_MAX_BLOCKS` | 否 | 单次 `/agent` 请求接收的最大文档块数，默认 800 |

其余检索权重、超时、SQLite 路径、搜索缓存等参数及默认值以 `src/config.ts` 与 `.env.example` 为准。

## 全网检索（可选）

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `BRAVE_API_KEY` / `TAVILY_API_KEY` | 否 | 「添加来源 · 全网检索」的付费/API Key provider；都不填也会继续降级 |
| `SEARXNG_URL` | 否 | 自建 SearXNG 的 `/search` 地址，无需第三方搜索 API Key |
| `DUCKDUCKGO_SEARCH_ENABLED` | 否 | 是否开启 DuckDuckGo HTML 无 Key 兜底，默认 `true` |
| `WEB_SEARCH_CACHE_TTL_MS` | 否 | 全网搜索进程内缓存时间，默认 600000 ms；`0` 禁用 |

全网检索按 `Tavily → Brave → SearXNG → DuckDuckGo` 顺序取第一个有结果的 provider；遇到限流（429，会读 `Retry-After`）、服务端错误或网络故障会退避重试最多两次，`401/403` 这类 Key 问题则直接降级到下一个 provider。DuckDuckGo 走 POST，被反爬拦截时自动改用 lite 版。

结果支持翻页：接口的 `offset` 表示跳过前多少条，前端「加载更多」按每页 10 条递增，最深 200 条。各 provider 的翻页能力不同（Brave 最多 10 页、Tavily 只能取前 20 条、SearXNG/DuckDuckGo 更深），翻不到那么深的 provider 会被跳过，是否还有下一页由响应里的 `hasMore` 给出。

翻页会**钉住首页命中的那个 provider**：前端把首页响应里的 `provider` 原样回传，后端只用它翻。各引擎的结果序列互不相同，中途换引擎会让 `offset` 对不上，翻出来的结果既可能重复也可能整段跳过。钉住的引擎这一页失败时，接口直接报错让用户重试同一页，不会偷偷降级换引擎。

公网 provider 全部不可用或无结果时，「添加来源」的首页会自动切回本地知识库的检索结果；翻页翻到底则只提示「没有更多」，不会把你甩回本地结果。
