import type { RetrievedChunk } from '../types.js';

/** 文档块：编辑器顶层节点的扁平表示，是 Agent 定位与编辑文档的唯一坐标系 */
export interface DocBlock {
  /** 块序号（编辑器顶层节点索引），Agent 通过它引用文档位置 */
  id: number;
  /** 节点类型：paragraph / heading / bulletList / codeBlock ... */
  type: string;
  /** 标题层级（仅 heading） */
  level?: number;
  /** 纯文本内容 */
  text: string;
}

/** Agent 提出的一处文档编辑（提案，不直接落库/落文档，需人工 Accept） */
export interface EditProposal {
  id: string;
  kind: 'replace' | 'insert' | 'delete';
  /** 目标块序号；insert 时表示"插入到该块之后" */
  blockId: number;
  /** 服务端持有的块原文快照，客户端据此校验定位是否漂移 */
  blockText: string;
  /** replace 时的精确匹配片段；为空表示整块替换 */
  find?: string;
  /** 新内容（delete 时为空） */
  replacement: string;
  /** Agent 给出的修改理由，展示在审阅卡片上 */
  reason: string;
  /** 同一处改动的其他候选写法（replace 专用），供用户在审阅时切换 */
  variants?: string[];
}

/** Agent 执行过程中通过 SSE 推给前端的事件 */
export type AgentEvent =
  /** 流的第一条事件：本次对话归属的会话 id（新建或延续自客户端传入的 sessionId） */
  | { type: 'session'; sessionId: string }
  /** 复杂任务开工前给出的分步计划（仅展示，不阻塞执行） */
  | { type: 'plan'; items: string[] }
  /** 进入新一轮推理 */
  | { type: 'step'; index: number }
  /** 中间步骤的自然语言旁白（Agent 的"想法"） */
  | { type: 'thinking'; content: string }
  /** 准备调用工具 */
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  /** 工具返回 */
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string }
  /** 最终回答的流式片段 */
  | { type: 'delta'; content: string }
  /** 一处编辑提案 */
  | { type: 'edit'; edit: EditProposal }
  /** 本轮累计引用到的知识库来源 */
  | { type: 'sources'; sources: RetrievedChunk[] }
  | { type: 'done'; steps: number; edits: number }
  | { type: 'error'; message: string };

export type AgentMode = 'ask' | 'agent';

export interface AgentTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRequest {
  /** 所属项目 id，知识库检索与会话都严格限定在该项目内 */
  projectId: string;
  /** 用户的自然语言指令 */
  message: string;
  /** ask = 只读（问答/解释）；agent = 可提出文档编辑 */
  mode: AgentMode;
  /** 当前文档的块列表 */
  blocks: DocBlock[];
  /** 当前选区（若有） */
  selection?: { blockIds: number[]; text: string } | null;
  /** 最近若干轮对话（用于多轮上下文） */
  history?: AgentTurn[];
  /** 「检索来源」面板里启用的来源；undefined 表示不过滤（全库检索），[] 表示用户关闭了全部来源 */
  enabledSources?: string[];
  /** 持久化会话 id；缺省时服务端会新建一个并通过 'session' 事件回传 */
  sessionId?: string;
}
