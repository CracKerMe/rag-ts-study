import type { AgentEvent, AgentPayload } from '@/types/agent';
import { readSSELines } from '@/lib/sse';

export interface AgentHandlers {
  onEvent: (event: AgentEvent) => void;
}

export interface AgentRunResult {
  /** 是否被用户中断（而不是正常跑完）—— 决定这一轮该显示"已停止"还是"完成" */
  aborted: boolean;
}

/**
 * 调用 /agent 并把 SSE 事件流逐条派发出去。
 * 返回一个 abort 函数：用户点「停止」或发起新一轮时调用，服务端会同步中断 LLM 推理。
 */
export function streamAgent(
  projectId: string,
  payload: AgentPayload,
  handlers: AgentHandlers,
): { done: Promise<AgentRunResult>; abort: () => void } {
  const controller = new AbortController();

  const done = (async () => {
    let res: Response;
    try {
      res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) return { aborted: true };
      throw err;
    }

    if (!res.ok) {
      const info = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(info.error || `HTTP ${res.status}`);
    }

    try {
      for await (const raw of readSSELines(res)) {
        let event: AgentEvent;
        try {
          event = JSON.parse(raw) as AgentEvent;
        } catch {
          continue;
        }
        handlers.onEvent(event);
      }
    } catch (err) {
      if (controller.signal.aborted) return { aborted: true };
      throw err;
    }
    return { aborted: controller.signal.aborted };
  })();

  return { done, abort: () => controller.abort() };
}
