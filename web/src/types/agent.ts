/**
 * 前后端线上契约（wire contract）——与服务端 src/agent/types.ts / src/rag.ts /
 * src/services/weaviate.ts 一一对应的前端镜像类型。
 *
 * 只放**类型**：任何展示用的值（标签、图标映射等）属于对应的 feature，不要放这里。
 */

export interface DocBlock {
  id: number;
  type: string;
  level?: number;
  text: string;
}

/** 一条提案所依据的知识库来源；与服务端 src/agent/types.ts 的 ProposalSource 对齐 */
export interface ProposalSource {
  /** 本轮内的短编号（S1/S2…），仅用于回显 */
  ref: string;
  docId: string;
  filename: string;
  chunkIndex: number;
  snippet: string;
}

export interface EditProposal {
  id: string;
  kind: 'replace' | 'insert' | 'delete';
  blockId: number;
  blockText: string;
  find?: string;
  replacement: string;
  reason: string;
  /** 同一处改动的其他候选写法（replace 专用） */
  variants?: string[];
  /** 这处改动依据的知识库来源；Accept 时写成正文里的引用角标 */
  sources?: ProposalSource[];
}

export interface SourceChunk {
  text: string;
  /** 文档标识（解析后文本的 sha256）；向量库里认的就是它 */
  docId: string;
  /** 展示用的原始文件名，由后端按 docId 关联查出，查不到时为空串 */
  filename: string;
  chunkIndex: number;
  distance?: number;
  score?: number;
  sourceProjectId?: string;
  sourceVersion?: number;
  retrievedAt?: number;
  /** 该来源自本条被引用后是否已被重新入库过 */
  stale?: boolean;
}

export type AgentEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'meta'; presetId: string; presetName: string; model: string }
  | { type: 'plan'; items: string[] }
  | { type: 'step'; index: number }
  | { type: 'thinking'; content: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string; content: string; durationMs: number }
  | { type: 'delta'; content: string }
  | { type: 'edit'; edit: EditProposal }
  | { type: 'sources'; sources: SourceChunk[] }
  | { type: 'usage'; step: number; promptTokens: number; completionTokens: number; totalTokens: number }
  | { type: 'done'; steps: number; edits: number; totalTokens?: number }
  | { type: 'error'; message: string };

export type AgentMode = 'ask' | 'agent';

export interface AgentPayload {
  message: string;
  mode: AgentMode;
  blocks: DocBlock[];
  selection?: { blockIds: number[]; text: string } | null;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** 「检索来源」面板里启用的来源；undefined 表示不过滤，[] 表示用户关闭了全部来源 */
  enabledSources?: string[];
  /** 持久化会话 id；缺省时服务端会新建一个并通过 'session' 事件回传 */
  sessionId?: string;
  /** 使用的 Agent 预设 id；缺省回退到项目默认预设 */
  presetId?: string;
  /** 沙盒/预览模式：不出现在正式会话列表与统计中 */
  sandbox?: boolean;
}

export interface SessionSummary {
  id: string;
  title: string;
  isSandbox?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** 按项目配置的 Agent 预设：字段为空表示回退到内置默认行为 */
export interface AgentPreset {
  id: string;
  projectId: string;
  name: string;
  systemPrompt: string | null;
  tools: string[] | null;
  model: string | null;
  temperature: number | null;
  maxTokens: number | null;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AgentToolMeta {
  name: string;
  label: string;
  description: string;
  mutating: boolean;
}

export interface CustomQuickAction {
  id: string;
  projectId: string;
  label: string;
  prompt: string;
  needsSelection: boolean;
  sortOrder: number;
  createdAt: number;
}

export interface ProposalStats {
  total: number;
  accepted: number;
  rejected: number;
  pending: number;
  acceptanceRate: number;
}

export interface PresetStats extends ProposalStats {
  presetId: string | null;
  presetName: string;
}

export interface DayStats extends ProposalStats {
  day: string;
}

export interface RejectReason {
  reason: string;
  createdAt: number;
}

export interface ProposalStatsResponse {
  overall: ProposalStats;
  byPreset: PresetStats[];
  byDay: DayStats[];
  rejectReasons: RejectReason[];
}

export interface ProposalHistoryItem {
  id: string;
  sessionId: string;
  turnId: string | null;
  edit: EditProposal;
  status: 'pending' | 'accepted' | 'rejected';
  rejectReason: string | null;
  presetId: string | null;
  createdAt: number;
  decidedAt: number | null;
}

/** 与 src/services/weaviate.ts DocSummary（+ sqlite 里的文件名与版本号）保持一致 */
/** 检索模式：纯向量 或 向量+BM25 混合（与 src/types.ts 的 SearchMode 保持一致） */
export type SearchMode = 'vector' | 'hybrid';
/** 召回粒度：分块、整篇文档，或两者混合 */
export type RecallMode = 'chunk' | 'document' | 'chunk+document';

/** 与 src/types.ts 的 RetrieveTrace 保持一致：单次召回的过程快照 */
export interface RetrieveTrace {
  rewrittenQuery: string;
  searchMode: SearchMode;
  recallMode?: RecallMode;
  topK: number;
  candidates: number;
  reranked: boolean;
  filenameMatched: number;
  dropped: number;
  hits: number;
  retrieveMs: number;
  /** search = 常规 topK 检索；outline = 全局性问题按目录取正文 */
  strategy?: RetrieveStrategy;
}

/* ------------------------------------------------------------ 问答轨迹 ---- */

/** 与 src/agent/trajectory.ts 的 TrajectorySurface 保持一致 */
export type TrajectorySurface = 'current' | 'shadowed' | 'log-only';

/** 与 src/agent/trajectory.ts 的 TrajectoryEventType 保持一致（封闭事件表） */
export type TrajectoryEventType =
  | 'turn_start'
  | 'user_message'
  | 'system_prompt'
  | 'history_injection'
  | 'query_rewrite'
  | 'retrieval'
  | 'context_injection'
  | 'model_request'
  | 'reasoning'
  | 'assistant_message'
  | 'usage'
  | 'compaction'
  | 'turn_end'
  | 'error';

export interface TrajectoryEvent {
  seq: number;
  ts: number;
  turnId: string;
  type: TrajectoryEventType;
  surface: TrajectorySurface;
  payload: Record<string, unknown>;
}

export interface TrajectoryHeader {
  version: number;
  sessionId: string;
  workspace: string;
  createdAt: number;
  lineage: { parentTurnId: string | null; reason: 'root' | 'regenerate' };
  seedBoundary: number;
}

export interface Trajectory {
  header: TrajectoryHeader;
  events: TrajectoryEvent[];
}

/** 与 src/types.ts 的 RetrieveStrategy 保持一致 */
export type RetrieveStrategy = 'search' | 'outline';

export interface SourceDoc {
  docId: string;
  /** 原始文件名，后端关联查询后给出 */
  filename: string;
  chunks: number;
  createdAt: string | null;
  /** 重新入库次数；> 1 说明该来源被更新过 */
  version: number;
  updatedAt: string | null;
  /** 向量实际所属的项目桶；公共来源被挂到项目时通常为 common */
  sourceProjectId: string;
  /** 是否参与当前项目的 Agent 检索，由服务端持久化 */
  enabled: boolean;
}

/** 与 src/rag.ts SourceHit 保持一致：「添加来源 · 检索召回」的候选项 */
export interface SourceHit {
  docId: string;
  filename: string;
  hits: number;
  score: number;
  chunkIndex: number;
  heading: string;
  snippet: string;
  /** 有值表示这份来源是靠文件名认出来的，值为 query 与文件名重合的片段；hits 为 0 时纯文件名命中 */
  matchedFilename?: string;
}
