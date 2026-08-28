import type { SearchMode, SourceChunk, RetrieveTrace } from '@/types/agent';

/**
 * Playground 的本地持久化。刻意不用 /api/projects/:id/sessions：公共库桶没有
 * projects 行，那套路由会被 requireProject 判 404，为此建一个假项目不值当。
 * 这些状态本来也只对「当前这台浏览器上的试验」有意义。
 */

const SESSION_KEY = 'playground:session';
const RETRIEVAL_KEY = 'playground:retrieval';
const DISABLED_KEY = 'playground:disabled-sources';

/** 会话最多留这么多条；再多的历史既帮不上回答（服务端只取最近几轮），又会撑爆 localStorage 配额 */
const MAX_PERSISTED_MESSAGES = 50;

export type MessageStatus = 'streaming' | 'error' | 'aborted';

export interface ChatMessage {
  id: number;
  role: 'ai' | 'user';
  text: string;
  sources?: SourceChunk[];
  trace?: RetrieveTrace;
  status?: MessageStatus;
}

export interface RetrievalSettings {
  topK: number;
  searchMode: SearchMode;
}

export const DEFAULT_RETRIEVAL: RetrievalSettings = { topK: 5, searchMode: 'vector' };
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
  write(SESSION_KEY, messages.slice(-MAX_PERSISTED_MESSAGES));
}

export function clearSession(): void {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* 同上 */
  }
}

export function loadRetrieval(): RetrievalSettings {
  const stored = read<Partial<RetrievalSettings>>(RETRIEVAL_KEY, {});
  const topK = Number(stored.topK);
  return {
    topK: Number.isFinite(topK) ? Math.min(Math.max(Math.trunc(topK), TOP_K_MIN), TOP_K_MAX) : DEFAULT_RETRIEVAL.topK,
    searchMode: stored.searchMode === 'hybrid' ? 'hybrid' : 'vector',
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
