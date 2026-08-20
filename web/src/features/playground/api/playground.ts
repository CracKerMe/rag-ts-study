import type { SourceChunk } from '@/types/agent';

/** PDF 入库：Playground 是全局单知识库，不挂在具体项目下 */
export async function ingestPdf(file: File): Promise<{ chunks: number }> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch('/ingest', { method: 'POST', body: form });
  const data = (await res.json().catch(() => ({}))) as { chunks?: number; error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return { chunks: data.chunks ?? 0 };
}

export type AskStreamEvent =
  | { type: 'delta'; content?: string }
  | { type: 'sources'; sources?: SourceChunk[] }
  | { type: 'error'; message?: string };

/** 流式问答：返回原始 Response，调用方自己拿 readSSELines 逐行解析 —— 这里不该替调用方决定怎么消费流 */
export async function askQuestion(question: string): Promise<Response> {
  const res = await fetch('/ask', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question }),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return res;
}
