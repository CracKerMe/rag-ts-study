/** 与 src/agent/types.ts 保持一致的前端镜像类型 */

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

/** 工具名 -> 展示用中文标签 */
export const TOOL_LABELS: Record<string, string> = {
  read_blocks: '读取文档',
  find_in_document: '定位内容',
  search_knowledge: '检索知识库',
  set_plan: '制定计划',
  remember_preference: '记住偏好',
  propose_replace: '提出修改',
  propose_insert: '提出新增',
  propose_delete: '提出删除',
};
