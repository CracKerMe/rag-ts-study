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

/**
 * 一条提案所依据的知识库来源。
 *
 * Agent 在 propose_* 里只填本轮检索结果的短编号（`S1`/`S2`…），由工具层解析成这个结构：
 * 编号是模型能可靠复述的东西，docId 是 64 位 sha256，让模型抄它只会抄错。
 */
export interface ProposalSource {
  /** 本轮内的短编号，如 S1；仅用于回显与调试，跨轮不稳定 */
  ref: string;
  docId: string;
  /** 展示用文件名（displayName 的结果，可能为空串） */
  filename: string;
  chunkIndex: number;
  /** 原文片段，供正文角标悬停时展示 */
  snippet: string;
  /** 来源文档所属的项目桶（公共库来源即 COMMON_PROJECT_ID），判断过期时要连它一起查 */
  sourceProjectId?: string;
  /** 引用成立那一刻来源文档的版本号；来源重新入库后版本会变，据此判定「依据已过期」 */
  version?: number;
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
  /**
   * 这处改动依据的知识库来源。Accept 时会作为 citation mark 写进正文，
   * 让"依据知识库改的"和"模型自己编的"在正文里可区分。
   */
  sources?: ProposalSource[];
}

/** Agent 执行过程中通过 SSE 推给前端的事件 */
export type AgentEvent =
  /** 流的第一条事件：本次对话归属的会话 id（新建或延续自客户端传入的 sessionId） */
  | { type: 'session'; sessionId: string }
  /** 紧随 session 之后：本轮实际使用的预设与模型，供 trace/审计展示 */
  | { type: 'meta'; presetId: string; presetName: string; model: string }
  /** 复杂任务开工前给出的分步计划（仅展示，不阻塞执行） */
  | { type: 'plan'; items: string[] }
  /** 进入新一轮推理 */
  | { type: 'step'; index: number }
  /** 中间步骤的自然语言旁白（Agent 的"想法"） */
  | { type: 'thinking'; content: string }
  /** 准备调用工具 */
  | { type: 'tool_call'; id: string; name: string; args: Record<string, unknown> }
  /** 工具返回；content 为完整结果（供详细 trace 展开查看），summary 是一行摘要 */
  | { type: 'tool_result'; id: string; name: string; ok: boolean; summary: string; content: string; durationMs: number }
  /** 最终回答的流式片段 */
  | { type: 'delta'; content: string }
  /** 一处编辑提案 */
  | { type: 'edit'; edit: EditProposal }
  /** 本轮累计引用到的知识库来源 */
  | { type: 'sources'; sources: RetrievedChunk[] }
  /** 一次 LLM 往返的 token 用量（若上游返回了 usage） */
  | { type: 'usage'; step: number; promptTokens: number; completionTokens: number; totalTokens: number }
  | { type: 'done'; steps: number; edits: number; totalTokens?: number }
  | { type: 'error'; message: string };

export type AgentMode = 'ask' | 'agent';

/** 按项目配置的 Agent 预设：为空字段一律回退到内置默认行为（硬编码人设/全部工具/全局模型参数） */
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
  /** 用户启用的检索来源，传 docId（解析后文本的 sha256），不是文件名 */
  enabledSources?: string[];
  /** 持久化会话 id；缺省时服务端会新建一个并通过 'session' 事件回传 */
  sessionId?: string;
  /** 使用的 Agent 预设 id；缺省回退到项目默认预设，再退到内置硬编码行为 */
  presetId?: string;
  /** 沙盒/预览模式：提案仍会写入 proposals 表（支持沙盒内 Accept/Reject），但所属会话不计入正式会话列表与统计 */
  sandbox?: boolean;
  /**
   * 本轮禁用的工具名。用于评测回放这类「跑一遍但绝不能留下痕迹」的场景：
   * `remember_preference` 是提案流之外唯一会写持久状态的工具，回放时必须挡掉，
   * 否则跑一次评测就把一堆模型自说自话的"用户偏好"塞进了长期记忆。
   */
  excludeTools?: string[];
}
