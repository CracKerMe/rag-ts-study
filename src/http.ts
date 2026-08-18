import { logger } from './logger.js';

export interface HttpOptions {
  timeoutMs?: number;
}

async function ensureOk(res: Response, context: string): Promise<Response> {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    logger.error(`[http] ${context} 失败 (HTTP ${res.status}): ${body.slice(0, 500)}`);
    throw new Error(`[http] ${context} 失败 (HTTP ${res.status})`);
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
    signal: opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined,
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
    signal: opts.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined,
  });
  return ensureOk(res, context);
}

/**
 * 解析 OpenAI 兼容的 SSE（text/event-stream）响应，逐条产出 `data:` 字段内容。
 * 遇到 `[DONE]` 标记时终止整个流。
 */
export async function* readSSE(response: Response): AsyncGenerator<string, void, unknown> {
  if (!response.body) throw new Error('[http] 响应没有 body');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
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

  // 处理缓冲区中的尾随数据
  for (const line of buffer.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const data = trimmed.slice(5).trim();
    if (data && data !== '[DONE]') yield data;
  }
}
