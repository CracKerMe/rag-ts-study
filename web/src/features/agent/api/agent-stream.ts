import type { AgentEvent, AgentPayload } from '@/types/agent';
import { readSSELines } from '@/lib/sse';

export interface AgentHandlers {
  onEvent: (event: AgentEvent) => void;
}

export interface AgentRunResult {
  /** 是否被用户中断（而不是正常跑完）—— 决定这一轮该显示"已停止"还是"完成" */
  aborted: boolean;
  /** 是否收到了服务端的 `done` 终止事件——没收到就说明流是被意外截断的（服务端崩溃/
   * 反代空闲超时/网络断开），不能当作正常跑完处理，即使 for-await 循环是"干净"结束的 */
  completed: boolean;
}

/** 收不到任何事件多久（毫秒）就判定为卡死；比服务端的 idle timeout 更长，
 * 让服务端的错误事件优先到达，这里只是兜底 */
const CLIENT_IDLE_TIMEOUT_MS = 90_000;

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
  let idleTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const resetIdleTimer = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      controller.abort();
    }, CLIENT_IDLE_TIMEOUT_MS);
  };

  const done = (async () => {
    resetIdleTimer();
    let res: Response;
    try {
      res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/agent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      if (idleTimedOut) throw new Error('Agent 长时间无响应，已自动中断');
      if (controller.signal.aborted) return { aborted: true, completed: false };
      throw err;
    }

    if (!res.ok) {
      const info = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(info.error || `HTTP ${res.status}`);
    }

    let sawDone = false;
    try {
      for await (const raw of readSSELines(res)) {
        resetIdleTimer();
        let event: AgentEvent;
        try {
          event = JSON.parse(raw) as AgentEvent;
        } catch {
          continue;
        }
        if (event.type === 'done') sawDone = true;
        handlers.onEvent(event);
      }
    } catch (err) {
      if (idleTimedOut) throw new Error('Agent 长时间无响应，已自动中断');
      if (controller.signal.aborted) return { aborted: true, completed: sawDone };
      throw err;
    } finally {
      clearTimeout(idleTimer);
    }
    return { aborted: controller.signal.aborted, completed: sawDone };
  })();

  return { done, abort: () => controller.abort() };
}
