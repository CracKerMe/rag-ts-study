import type { RecallMode, SearchMode, SourceChunk, RetrieveTrace, TrajectoryEvent } from '@/types/agent';

/**
 * Playground 的本地持久化。刻意不用 /api/projects/:id/sessions：公共库桶没有
 * projects 行，那套路由会被 requireProject 判 404，为此建一个假项目不值当。
 * 这些状态本来也只对「当前这台浏览器上的试验」有意义。
 */

const SESSION_KEY = 'playground:session';
const RETRIEVAL_KEY = 'playground:retrieval';
const DISABLED_KEY = 'playground:disabled-sources';
const TRAJECTORY_SESSION_KEY = 'playground:trajectory-session';

/** 会话最多留这么多条；再多的历史既帮不上回答（服务端只取最近几轮），又会撑爆 localStorage 配额 */
const MAX_PERSISTED_MESSAGES = 50;

/**
 * 只有最近这几条回答会连轨迹一起存。轨迹是逐事件的明细（system prompt、每块资料的摘要），
 * 一条就能有几十 KB，50 条全存必然撞 localStorage 配额，撞了就是整个会话都丢。
 * 更早的轨迹并没有消失——服务端的 JSONL 才是权威副本，按 sessionId 随时能取回。
 */
const MAX_PERSISTED_TRAJECTORIES = 5;

export type MessageStatus = 'streaming' | 'error' | 'aborted';

export interface ChatMessage {
  id: number;
  role: 'ai' | 'user';
  text: string;
  sources?: SourceChunk[];
  trace?: RetrieveTrace;
  /** 本轮的轨迹事件流（服务端实时推来的那份） */
  trajectory?: TrajectoryEvent[];
  /** 本轮在轨迹里的 id；重新生成时作为新轮次的血缘父节点 */
  turnId?: string;
  status?: MessageStatus;
}

export interface RetrievalSettings {
  topK: number;
  searchMode: SearchMode;
  recallMode: RecallMode;
}

export const DEFAULT_RETRIEVAL: RetrievalSettings = { topK: 5, searchMode: 'vector', recallMode: 'chunk+document' };
export const TOP_K_MIN = 1;
export const TOP_K_MAX = 20;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    // 隐私模式 / 配额耗尽 / 手工写坏的值：一律退回默认，不让存储问题拖垮整页
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* 写不进去就算了，不影响本次会话 */
  }
}

export function loadSession(): ChatMessage[] {
  const messages = read<ChatMessage[]>(SESSION_KEY, []);
  if (!Array.isArray(messages)) return [];
  // 上次刷新时可能正卡在流式中途：恢复出来的 'streaming' 永远不会再收到 done，
  // 落到「已停止」比留一个永远闪烁的光标诚实。
  return messages.map((message) => (message.status === 'streaming' ? { ...message, status: 'aborted' as const } : message));
}

export function saveSession(messages: ChatMessage[]): void {
  const kept = messages.slice(-MAX_PERSISTED_MESSAGES);
  const trajectoryFrom = kept.length - MAX_PERSISTED_TRAJECTORIES;
  write(
    SESSION_KEY,
    kept.map((message, index) => (index >= trajectoryFrom ? message : { ...message, trajectory: undefined })),
  );
}

/** 轨迹会话 id：让这台浏览器上的多轮问答追加进服务端同一个 JSONL */
export function loadTrajectorySession(): string | undefined {
  try {
    return localStorage.getItem(TRAJECTORY_SESSION_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function saveTrajectorySession(sessionId: string): void {
  try {
    localStorage.setItem(TRAJECTORY_SESSION_KEY, sessionId);
  } catch {
    /* 存不下就每轮各自成一条轨迹，不影响问答 */
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
    // 清空对话就该换一条新轨迹：接着往旧会话里追加，等于把两段无关的对话混进同一份日志
    localStorage.removeItem(TRAJECTORY_SESSION_KEY);
  } catch {
    /* 同上 */
  }
}

export function loadRetrieval(): RetrievalSettings {
  const stored = read<Partial<RetrievalSettings>>(RETRIEVAL_KEY, {});
  const topK = Number(stored.topK);
  const recallMode = stored.recallMode === 'chunk' || stored.recallMode === 'document' || stored.recallMode === 'chunk+document'
    ? stored.recallMode
    : DEFAULT_RETRIEVAL.recallMode;
  return {
    topK: Number.isFinite(topK) ? Math.min(Math.max(Math.trunc(topK), TOP_K_MIN), TOP_K_MAX) : DEFAULT_RETRIEVAL.topK,
    searchMode: stored.searchMode === 'hybrid' ? 'hybrid' : 'vector',
    recallMode,
  };
}

export function saveRetrieval(settings: RetrievalSettings): void {
  write(RETRIEVAL_KEY, settings);
}

/**
 * 存的是「禁用」集合而不是「启用」集合：新入库的文档理应默认参与检索，
 * 存启用集合的话每上传一份都得记得往里补，漏一次就是静默漏检索。
 */
export function loadDisabledSources(): string[] {
  const stored = read<string[]>(DISABLED_KEY, []);
  return Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [];
}

export function saveDisabledSources(docIds: string[]): void {
  write(DISABLED_KEY, docIds);
}
