import { useCallback, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { AgentEvent, AgentMode } from '@/types/agent';
import type { AgentSession } from '@/features/agent/hooks/useAgentSession';
import type { ProposalBridge } from '@/features/agent/hooks/useProposalBridge';
import { streamAgent } from '@/features/agent/api/agent-stream';
import { deleteSession, fetchSessionMessages } from '@/features/agent/api/sessions';
import { clearSessionId, loadSessionId, saveSessionId } from '@/features/agent/lib/session-storage';
import { scanBlocks, selectionInfo, toDocBlocks } from '@/features/editor/lib/blocks';
import { toast } from '@/components/overlays/ToastHost';

export interface AgentRunnerHooks {
  /** 这一轮要带上哪些知识库来源；undefined 表示不过滤 */
  enabledSources: () => string[] | undefined;
  /** 这一轮使用的 Agent 预设 id；undefined 表示用项目默认预设 */
  presetId?: () => string | undefined;
  /**
   * 是否把服务端返回的 session id 存进 localStorage 并在刷新后拉历史接回对话。
   * 沙盒预览模式必须关闭——否则会跟正式会话共用同一个 projectId 命名空间，互相覆盖。
   * 缺省 true（正式编辑器的行为不变）。
   */
  persistSession?: boolean;
  /** 开跑前的清场：收起选区浮窗、取消未采纳的续写 */
  onBeforeRun: () => void;
  /** 一轮结束（成功、失败、中断都算）后刷新派生 UI */
  onSettled: () => void;
  onStatus: (state: 'idle' | 'running', text: string) => void;
}

export interface AgentRunner {
  busy: boolean;
  /** 每秒推进一次的时钟，供轨迹卡片显示耗时；只在跑的时候走 */
  now: number;
  /** 同步可读的「正在跑」标记，供事件回调与快捷键判断（state 在闭包里会过期） */
  runningRef: React.RefObject<boolean>;
  run: (message: string, mode: AgentMode, opts?: { sandbox?: boolean; sourceOverride?: string[] }) => void;
  stop: () => void;
  /** 当前会话 id；从未跑过任何一轮时为 null（服务端还没建） */
  sessionId: string | null;
  /**
   * 换一个会话继续聊：null 表示「开一个新对话」——不删旧的，只是把它放下，
   * 下一轮 run() 时服务端会新建一个并通过 'session' 事件回传 id。
   */
  switchSession: (id: string | null) => void;
  /** 清空会话时调用：删掉服务端存的这个 session（消息/提案），并清掉本地记的 session id */
  clearPersisted: () => void;
}

/**
 * Agent 一轮对话的全生命周期：拼上下文 -> 起 SSE 流 -> 分发事件 -> 收尾。
 *
 * 与服务端的会话 id 在这里闭环：首轮由服务端通过 'session' 事件回传，存进 localStorage；
 * 下次进同一个项目时先拉历史消息恢复对话。
 */
export function useAgentRunner(
  editor: Editor | null,
  projectId: string,
  session: AgentSession,
  proposals: ProposalBridge,
  hooks: AgentRunnerHooks,
): AgentRunner {
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const runningRef = useRef(false);
  const abortRef = useRef<(() => void) | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  // ref 供事件回调同步读，state 供会话切换器高亮当前项；两者一起改
  const [sessionId, setSessionIdState] = useState<string | null>(null);
  const setSessionId = useCallback((id: string | null): void => {
    sessionIdRef.current = id;
    setSessionIdState(id);
  }, []);

  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;

  // 轨迹卡片上的「已跑 N 秒」——不跑的时候没必要每秒重渲染整棵树
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [busy]);

  // 刷新页面后接回上一次的对话：本地只存了会话 id，正文历史在服务端 sqlite 里
  useEffect(() => {
    if (hooksRef.current.persistSession === false) return;
    const stored = loadSessionId(projectId);
    if (!stored) return;
    setSessionId(stored);
    let cancelled = false;
    void fetchSessionMessages(projectId, stored).then((messages) => {
      if (!cancelled && messages.length > 0) sessionRef.current.restore(messages);
    });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const handleEvent = useCallback(
    (event: AgentEvent, turnId: string, onApplied: () => void): void => {
      const s = sessionRef.current;
      switch (event.type) {
        case 'session':
          if (sessionIdRef.current !== event.sessionId) {
            setSessionId(event.sessionId);
            if (hooksRef.current.persistSession !== false) saveSessionId(projectId, event.sessionId);
          }
          break;
        case 'meta':
          s.dispatchMeta(turnId, event.presetName, event.model);
          break;
        case 'usage':
          s.dispatchUsage(turnId, event.promptTokens, event.completionTokens, event.totalTokens);
          break;
        case 'plan':
          s.dispatchPlan(turnId, event.items);
          break;
        case 'step':
          s.dispatchStep(turnId, event.index);
          break;
        case 'thinking':
          s.dispatchThinking(turnId, event.content);
          break;
        case 'tool_call':
          s.dispatchToolCall(turnId, event.id, event.name, event.args);
          break;
        case 'tool_result':
          s.dispatchToolResult(turnId, event.id, event.name, event.ok, event.summary, event.content, event.durationMs);
          break;
        case 'delta':
          s.dispatchAnswerDelta(turnId, event.content);
          break;
        case 'edit': {
          const applied = proposalsRef.current.apply(event.edit);
          s.addEdit(turnId, event.edit, applied ? 'pending' : 'unresolved');
          if (applied) onApplied();
          break;
        }
        case 'sources':
          s.dispatchSources(turnId, event.sources);
          break;
        case 'error':
          s.dispatchError(turnId, event.message);
          toast(event.message, 'err');
          break;
        case 'done':
          break;
      }
    },
    [projectId, setSessionId],
  );

  const run = useCallback(
    (message: string, mode: AgentMode, opts?: { sandbox?: boolean; sourceOverride?: string[] }): void => {
      if (!editor) return;
      if (runningRef.current) {
        toast('Agent 正在执行，请先等待或点击停止', 'err');
        return;
      }
      const s = sessionRef.current;
      const ranges = scanBlocks(editor);
      const blocks = toDocBlocks(editor, ranges);
      const selection = selectionInfo(editor, ranges);

      hooksRef.current.onBeforeRun();
      const scopeLabel = selection
        ? `选区 · ${selection.text.trim().length} 字`
        : `整篇文档 · ${blocks.length} 块`;
      s.addUserMessage(
        message,
        opts?.sourceOverride?.length ? `${scopeLabel} · 限定 ${opts.sourceOverride.length} 份来源` : scopeLabel,
      );
      const turnId = s.startTurn();

      runningRef.current = true;
      setBusy(true);
      hooksRef.current.onStatus('running', mode === 'ask' ? 'Agent 正在阅读文档' : 'Agent 正在处理');

      let appliedEdits = 0;
      const { done, abort } = streamAgent(
        projectId,
        {
          message,
          mode,
          blocks,
          selection,
          history: s.history,
          // 用户用 `@` 点名了来源就以它为准：显式意图优先于「来源」面板里的勾选状态
          enabledSources: opts?.sourceOverride?.length ? opts.sourceOverride : hooksRef.current.enabledSources(),
          sessionId: sessionIdRef.current ?? undefined,
          presetId: hooksRef.current.presetId?.(),
          sandbox: opts?.sandbox,
        },
        { onEvent: (event) => handleEvent(event, turnId, () => (appliedEdits += 1)) },
      );
      abortRef.current = abort;

      void done
        .then(({ aborted, completed, failed }) => {
          const tail = appliedEdits > 0 ? ` · ${appliedEdits} 处改动待审阅` : '';
          if (aborted) sessionRef.current.finishTurn(turnId, `已停止${tail}`, 'stopped');
          else if (failed) return;
          else if (!completed) {
            // 流没有收到服务端的 done 终止事件就结束了——可能是服务端崩溃、反代空闲超时
            // 或网络中断，不能当作正常跑完，否则用户会看到一个标着「完成」的半截回答
            const msg = `连接意外中断，本轮回答可能不完整${tail}`;
            sessionRef.current.dispatchError(turnId, msg);
            toast(msg, 'err');
          } else sessionRef.current.finishTurn(turnId, `完成${tail}`);
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          sessionRef.current.dispatchError(turnId, `执行失败：${msg}`);
          toast(`Agent 执行失败：${msg}`, 'err');
        })
        .finally(() => {
          runningRef.current = false;
          abortRef.current = null;
          setBusy(false);
          hooksRef.current.onStatus('idle', '');
          hooksRef.current.onSettled();
        });
    },
    [editor, projectId, handleEvent],
  );

  const stop = useCallback((): void => {
    if (!abortRef.current) return;
    abortRef.current();
    abortRef.current = null;
    toast('已中断本轮推理，已产出的改动仍可审阅', 'ok');
  }, []);

  const clearPersisted = useCallback((): void => {
    if (hooksRef.current.persistSession === false) return;
    const current = sessionIdRef.current;
    setSessionId(null);
    clearSessionId(projectId);
    if (current) void deleteSession(projectId, current);
  }, [projectId, setSessionId]);

  const switchSession = useCallback(
    (id: string | null): void => {
      if (runningRef.current) {
        toast('Agent 正在执行，先等它跑完或点停止再切换会话', 'err');
        return;
      }
      if (id === sessionIdRef.current) return;
      setSessionId(id);
      if (hooksRef.current.persistSession !== false) {
        if (id) saveSessionId(projectId, id);
        else clearSessionId(projectId);
      }
      // 先清空再拉：拉取是异步的，不先清会让旧会话的消息在新会话上多留一帧
      sessionRef.current.clear();
      if (!id) return;
      void fetchSessionMessages(projectId, id).then((messages) => {
        // 拉回来的中途用户可能又切走了，这时候不该把旧结果盖上去
        if (sessionIdRef.current !== id || messages.length === 0) return;
        sessionRef.current.restore(messages);
      });
    },
    [projectId, setSessionId],
  );

  return { busy, now, runningRef, run, stop, clearPersisted, sessionId, switchSession };
}
