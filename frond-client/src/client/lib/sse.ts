/**
 * 通用 SSE 帧解析：从一个 `text/event-stream` 响应体里逐条读出 `data:` 行的原始 payload。
 * 只负责分帧与取值，不关心具体事件的 JSON 结构——调用方自己 JSON.parse 并按 type 分发。
 */
export async function* readSSELines(response: Response): AsyncGenerator<string> {
  if (!response.body) throw new Error('浏览器未提供流式响应体');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  function* drain(chunk: string): Generator<string> {
    buffer += chunk;
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      for (const line of frame.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (raw) yield raw;
      }
    }
  }

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    yield* drain(decoder.decode(value, { stream: true }));
  }
  yield* drain(decoder.decode());
}
