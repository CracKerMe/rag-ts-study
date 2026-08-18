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
}

export interface SourceChunk {
  text: string;
  source: string;
  chunkIndex: number;
  distance?: number;
  score?: number;
}

export type AgentEvent =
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
}

/** 工具名 -> 展示用中文标签 */
export const TOOL_LABELS: Record<string, string> = {
  read_blocks: '读取文档',
  find_in_document: '定位内容',
  search_knowledge: '检索知识库',
  propose_replace: '提出修改',
  propose_insert: '提出新增',
  propose_delete: '提出删除',
};
