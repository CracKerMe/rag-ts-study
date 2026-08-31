import { logger } from './logger.js';

export interface HttpOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

function requestSignal(opts: HttpOptions): AbortSignal | undefined {
  const timeout = opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined;
  if (opts.signal && timeout) return AbortSignal.any([opts.signal, timeout]);
  return opts.signal ?? timeout;
}

async function ensureOk(res: Response, context: string): Promise<Response> {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const detail = body ? `: ${body.slice(0, 500)}` : '';
    logger.error(`[http] ${context} 失败 (HTTP ${res.status})${detail}`);
    throw new Error(`[http] ${context} 失败 (HTTP ${res.status})${detail}`);
  }
  return res;
}

export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  context: string,
  opts: HttpOptions = {},
): Promise<Response> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: requestSignal(opts),
  });
  return ensureOk(res, context);
}

export async function postForm(
  url: string,
  form: FormData,
  headers: Record<string, string>,
  context: string,
  opts: HttpOptions = {},
): Promise<Response> {
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: form,
    signal: requestSignal(opts),
  });
  return ensureOk(res, context);
}

/**
 * 建连阶段重试：只在“一个字节都还没收到”时重试（fetch 抛出的 TypeError/超时/网关 5xx 等），
 * 用户主动 abort 除外。一旦调用方开始消费响应 body（流式场景），就不再是这个函数的职责范围了，
 * 不会重复触发副作用（不会重复下发已产生的 tool_call/edit 等事件）。
 */
export async function fetchWithRetry(fn: () => Promise<Response>, opts: { retries?: number; baseDelayMs?: number } = {}): Promise<Response> {
  const { retries = 2, baseDelayMs = 300 } = opts;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      // 用户主动中止（AbortController.abort()）不是网络抖动，直接放弃重试
      if (err instanceof Error && err.name === 'AbortError') break;
      if (attempt === retries) break;
      const delay = baseDelayMs * 2 ** attempt;
      logger.error(`[http] 建立连接失败，${delay}ms 后重试（第 ${attempt + 1}/${retries} 次）: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

const NEVER = new Promise<never>(() => {});

/**
 * 解析 OpenAI 兼容的 SSE（text/event-stream）响应，逐条产出 `data:` 字段内容。
 * 遇到 `[DONE]` 标记时终止整个流。
 *
 * @param idleTimeoutMs 连续这么久没有收到任何新 chunk 就判定上游卡死，抛错终止读取
 *   （不是整个响应的总时长限制，只要还在正常吐字符就不会触发）。
 */
export async function* readSSE(response: Response, idleTimeoutMs?: number): AsyncGenerator<string, void, unknown> {
  if (!response.body) throw new Error('[http] 响应没有 body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const idle = idleTimeoutMs
        ? new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`[http] 上游响应空闲超过 ${idleTimeoutMs}ms，判定为卡死`)), idleTimeoutMs);
          })
        : NEVER;
      let done: boolean;
      let value: Uint8Array | undefined;
      try {
        ({ done, value } = await Promise.race([reader.read(), idle]));
      } finally {
        clearTimeout(timer);
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';

      for (const event of events) {
        for (const line of event.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') return;
          if (data) yield data;
        }
      }
    }
  } catch (err) {
    await reader.cancel().catch(() => {});
    throw err;
  }

  // 处理缓冲区中的尾随数据
  for (const line of buffer.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (data && data !== '[DONE]') yield data;
  }
}
