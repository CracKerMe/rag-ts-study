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
}

export interface SourceChunk {
  text: string;
  source: string;
  chunkIndex: number;
  distance?: number;
  score?: number;
  /** 该来源自本条被引用后是否已被重新入库过 */
  stale?: boolean;
}

export type AgentEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'plan'; items: string[] }
  | { type: 'step'; index: number }
  | { type: 'thinking'; content: string }
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string }
  | { type: 'delta'; content: string }
  | { type: 'edit'; edit: EditProposal }
  | { type: 'sources'; sources: SourceChunk[] }
  | { type: 'done'; steps: number; edits: number }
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
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

/** 与 src/services/weaviate.ts SourceSummary（+ sqlite 版本号）保持一致 */
export interface SourceDoc {
  source: string;
  chunks: number;
  createdAt: string | null;
  /** 重新入库次数；> 1 说明该来源被更新过 */
  version: number;
  updatedAt: string | null;
}

/** 与 src/rag.ts SourceHit 保持一致：「添加来源 · 检索召回」的候选项 */
export interface SourceHit {
  source: string;
  hits: number;
  score: number;
  chunkIndex: number;
  heading: string;
  snippet: string;
}
