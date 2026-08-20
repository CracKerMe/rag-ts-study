export interface CompletionRequest {
  before: string;
  heading?: string;
}

/** 行内续写：请求方需要能中止在途请求，所以接收调用方传入的 signal */
export async function requestCompletion(req: CompletionRequest, signal: AbortSignal): Promise<string> {
  const res = await fetch('/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as { text?: string };
  return (data.text ?? '').trim();
}
