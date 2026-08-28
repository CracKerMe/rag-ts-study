import { useCallback, useRef, useState } from 'react';
import type { EditProposal, SourceChunk } from '@/types/agent';
import { TOOL_LABELS } from '@/features/agent/model/tool-labels';

export type EditCardState = 'pending' | 'accepted' | 'rejected' | 'unresolved';

export type TraceRow =
  | { key: string; type: 'divider'; step: number }
  | {
      key: string;
      type: 'tool';
      id: string;
      name: string;
      args: string;
      state: 'running' | 'ok' | 'fail';
      result: string;
      startedAt: number;
      /** 完整入参/出参/耗时——供详细 trace 展开查看，一行摘要（args/result）之外的补充信息 */
      fullArgs: Record<string, unknown>;
      fullResult: string;
      durationMs: number;
    }
  | { key: string; type: 'aggregate'; okCount: number };

export interface TurnEditItem {
  edit: EditProposal;
  state: EditCardState;
  linked: boolean;
}

export interface TurnData {
  id: string;
  statusKind: 'running' | 'done' | 'error' | 'stopped';
  statusText: string;
  stepStartedAt: number;
  traceRows: TraceRow[];
  thinkingText: string;
  steps: number;
  toolCalls: number;
  toolFails: number;
  traceOpen: boolean;
  traceLocked: boolean;
  answer: string;
  edits: TurnEditItem[];
  sources: SourceChunk[];
  /** Agent 在开工前给出的分步计划（仅展示，不阻塞执行） */
  plan: string[];
  /** 本轮实际使用的预设/模型（来自 meta 事件），用于 trace 展示 */
  meta?: { presetName: string; model: string };
  /** 累计 token 用量（来自 usage 事件） */
  tokens?: { prompt: number; completion: number; total: number };
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'turn';
  text?: string;
  contextLabel?: string;
  turnId?: string;
}

const PROPOSE_TOOLS = new Set(['propose_replace', 'propose_insert', 'propose_delete']);

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'search_knowledge' || name === 'find_in_document') return String(args.query ?? '');
  if (name === 'read_blocks') {
    const start = args.start;
    const end = args.end ?? start;
    return `块 ${start}–${end}`;
  }
  if (name === 'propose_insert') return `块 ${args.after_block_id} 之后`;
  if (name === 'propose_replace' || name === 'propose_delete') return `块 ${args.block_id}`;
  return '';
}

function formatDuration(ms: number): string {
  return ms < 950 ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function newTurn(id: string): TurnData {
  return {
    id,
    statusKind: 'running',
    statusText: '正在理解你的指令…',
    stepStartedAt: Date.now(),
    traceRows: [],
    thinkingText: '',
    steps: 0,
    toolCalls: 0,
    toolFails: 0,
    traceOpen: true,
    traceLocked: false,
    answer: '',
    edits: [],
    sources: [],
    plan: [],
  };
}

/**
 * Agent 会话状态：把原先 `Turn` 类（直接操作 DOM）改造成纯数据 + reducer 风格更新，
 * 由 `AgentRail`/`TurnCard` 负责渲染。
 */
export function useAgentSession() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [turns, setTurns] = useState<Record<string, TurnData>>({});
  const [history, setHistory] = useState<Array<{ role: 'user' | 'assistant'; content: string }>>([]);
  const callStarted = useRef<Map<string, number>>(new Map());
  const proposalOwner = useRef<Map<string, string>>(new Map());
  const seq = useRef(0);

  const updateTurn = useCallback((id: string, fn: (t: TurnData) => TurnData): void => {
    setTurns((prev) => (prev[id] ? { ...prev, [id]: fn(prev[id]) } : prev));
  }, []);

  const addUserMessage = useCallback(
    (text: string, contextLabel: string) => {
      setMessages((prev) => [...prev, { id: `m${++seq.current}`, role: 'user', text, contextLabel }]);
      setHistory((prev) => [...prev, { role: 'user', content: text }]);
    },
    [],
  );

  const startTurn = useCallback((): string => {
    const id = `t${++seq.current}`;
    setTurns((prev) => ({ ...prev, [id]: newTurn(id) }));
    setMessages((prev) => [...prev, { id: `m${++seq.current}`, role: 'turn', turnId: id }]);
    return id;
  }, []);

  const dispatchStep = useCallback(
    (turnId: string, index: number) => {
      updateTurn(turnId, (t) => {
        const isFirst = t.steps === 0;
        const rows = index > t.steps && !isFirst ? [...t.traceRows, { key: `d${index}`, type: 'divider' as const, step: index }] : t.traceRows;
        return { ...t, steps: Math.max(t.steps, index), traceOpen: t.traceLocked ? t.traceOpen : true, traceRows: rows, thinkingText: '', stepStartedAt: Date.now(), statusKind: 'running', statusText: `第 ${index} 步 · 推理中` };
      });
    },
    [updateTurn],
  );

  const dispatchThinking = useCallback(
    (turnId: string, chunk: string) => {
      updateTurn(turnId, (t) => ({ ...t, thinkingText: t.thinkingText + chunk }));
    },
    [updateTurn],
  );

  const dispatchToolCall = useCallback(
    (turnId: string, id: string, name: string, args: Record<string, unknown>) => {
      updateTurn(turnId, (t) => {
        if (PROPOSE_TOOLS.has(name)) {
          return { ...t, toolCalls: t.toolCalls + 1, thinkingText: '', statusKind: 'running', statusText: '正在提出修改…' };
        }
        callStarted.current.set(id, Date.now());
        const row: TraceRow = {
          key: `c${id}`,
          type: 'tool',
          id,
          name,
          args: summarizeArgs(name, args),
          state: 'running',
          result: '',
          startedAt: Date.now(),
          fullArgs: args,
          fullResult: '',
          durationMs: 0,
        };
        return { ...t, toolCalls: t.toolCalls + 1, thinkingText: '', traceRows: [...t.traceRows, row], statusKind: 'running', statusText: `${TOOL_LABELS[name] ?? name}…` };
      });
    },
    [updateTurn],
  );

  const dispatchToolResult = useCallback(
    (turnId: string, id: string, name: string, ok: boolean, summary: string, content = '', durationMs = 0) => {
      updateTurn(turnId, (t) => {
        if (PROPOSE_TOOLS.has(name)) {
          if (ok) {
            const existing = t.traceRows.find((r) => r.type === 'aggregate') as Extract<TraceRow, { type: 'aggregate' }> | undefined;
            const rows = existing
              ? t.traceRows.map((r) => (r === existing ? { ...existing, okCount: existing.okCount + 1 } : r))
              : [...t.traceRows, { key: 'aggregate', type: 'aggregate' as const, okCount: 1 }];
            return { ...t, traceRows: rows };
          }
          const row: TraceRow = {
            key: `f${id}`,
            type: 'tool',
            id,
            name,
            args: '',
            state: 'fail',
            result: summary,
            startedAt: 0,
            fullArgs: {},
            fullResult: content,
            durationMs,
          };
          return { ...t, toolFails: t.toolFails + 1, traceRows: [...t.traceRows, row] };
        }
        const started = callStarted.current.get(id);
        const duration = started != null ? ` · ${formatDuration(Date.now() - started)}` : '';
        const nextState: 'ok' | 'fail' = ok ? 'ok' : 'fail';
        const rows = t.traceRows.map((r) =>
          r.type === 'tool' && r.id === id ? { ...r, state: nextState, result: `${summary}${duration}`, fullResult: content, durationMs } : r,
        );
        return { ...t, toolFails: t.toolFails + (ok ? 0 : 1), traceRows: rows };
      });
    },
    [updateTurn],
  );

  const dispatchMeta = useCallback(
    (turnId: string, presetName: string, model: string) => updateTurn(turnId, (t) => ({ ...t, meta: { presetName, model } })),
    [updateTurn],
  );

  const dispatchUsage = useCallback(
    (turnId: string, promptTokens: number, completionTokens: number, totalTokens: number) =>
      updateTurn(turnId, (t) => {
        const prev = t.tokens ?? { prompt: 0, completion: 0, total: 0 };
        return { ...t, tokens: { prompt: prev.prompt + promptTokens, completion: prev.completion + completionTokens, total: prev.total + totalTokens } };
      }),
    [updateTurn],
  );

  const dispatchAnswerDelta = useCallback(
    (turnId: string, chunk: string) => updateTurn(turnId, (t) => ({ ...t, answer: t.answer + chunk })),
    [updateTurn],
  );

  const dispatchPlan = useCallback(
    (turnId: string, items: string[]) => updateTurn(turnId, (t) => ({ ...t, plan: items })),
    [updateTurn],
  );

  const dispatchSources = useCallback(
    (turnId: string, sources: SourceChunk[]) => {
      if (sources.length === 0) return;
      updateTurn(turnId, (t) => ({ ...t, sources }));
    },
    [updateTurn],
  );

  const dispatchError = useCallback(
    (turnId: string, message: string) => updateTurn(turnId, (t) => ({ ...t, statusKind: 'error', statusText: message })),
    [updateTurn],
  );

  const registerProposal = useCallback((proposalId: string, turnId: string) => {
    proposalOwner.current.set(proposalId, turnId);
  }, []);

  const addEdit = useCallback(
    (turnId: string, edit: EditProposal, state: EditCardState) => {
      registerProposal(edit.id, turnId);
      updateTurn(turnId, (t) => ({ ...t, edits: [...t.edits, { edit, state, linked: false }] }));
    },
    [registerProposal, updateTurn],
  );

  const setEditState = useCallback(
    (proposalId: string, state: EditCardState) => {
      const turnId = proposalOwner.current.get(proposalId);
      if (!turnId) return;
      updateTurn(turnId, (t) => ({ ...t, edits: t.edits.map((e) => (e.edit.id === proposalId ? { ...e, state } : e)) }));
    },
    [updateTurn],
  );

  const setEditHighlight = useCallback(
    (proposalId: string, on: boolean) => {
      const turnId = proposalOwner.current.get(proposalId);
      if (!turnId) return;
      updateTurn(turnId, (t) => ({ ...t, edits: t.edits.map((e) => (e.edit.id === proposalId ? { ...e, linked: on } : e)) }));
    },
    [updateTurn],
  );

  const finishTurn = useCallback(
    (turnId: string, summary: string, kind: 'done' | 'stopped' = 'done') => {
      setTurns((prev) => {
        const t = prev[turnId];
        if (!t) return prev;
        if (t.answer.trim()) setHistory((h) => [...h, { role: 'assistant', content: t.answer.trim() }]);
        const collapse = !t.traceLocked && t.traceRows.length > 0;
        return { ...prev, [turnId]: { ...t, statusKind: kind, statusText: summary, traceOpen: collapse ? false : t.traceOpen } };
      });
    },
    [],
  );

  const lockTrace = useCallback(
    (turnId: string) => updateTurn(turnId, (t) => ({ ...t, traceLocked: true })),
    [updateTurn],
  );
  const setTraceOpen = useCallback(
    (turnId: string, open: boolean) => updateTurn(turnId, (t) => ({ ...t, traceOpen: open, traceLocked: true })),
    [updateTurn],
  );

  /**
   * 「重新生成」：把最后一轮（用户消息 + Agent 回复）从会话里摘掉，返回原始指令供调用方重新 run()。
   * 只支持摘最后一轮——history/messages 是按追加顺序维护的，从末尾弹出天然对齐，不用为了支持
   * 摘中间某一轮去反向重建整个 history 数组（那样还要精确复原「finishTurn 时 answer 是否为空」
   * 这类分支，收益不成比例）。调用方（TurnCard）也只在最后一条 assistant 卡片上给这个按钮。
   */
  const regenerateFrom = useCallback(
    (turnId: string): { text: string; contextLabel?: string } | null => {
      const msgs = messages;
      const turnIdx = msgs.findIndex((m) => m.role === 'turn' && m.turnId === turnId);
      if (turnIdx === -1 || turnIdx !== msgs.length - 1) return null;
      let userIdx = turnIdx - 1;
      while (userIdx >= 0 && msgs[userIdx]?.role !== 'user') userIdx--;
      const userMsg = userIdx >= 0 ? msgs[userIdx] : undefined;
      if (!userMsg) return null;
      const removedTurn = turns[turnId];

      setMessages((prev) => prev.slice(0, userIdx));
      setTurns((prev) => {
        const next = { ...prev };
        delete next[turnId];
        return next;
      });
      setHistory((prev) => {
        let next = prev;
        if (removedTurn?.answer.trim() && next[next.length - 1]?.role === 'assistant') next = next.slice(0, -1);
        if (next[next.length - 1]?.role === 'user') next = next.slice(0, -1);
        return next;
      });

      return { text: userMsg.text ?? '', contextLabel: userMsg.contextLabel };
    },
    [messages, turns],
  );

  const clear = useCallback(() => {
    setMessages([]);
    setTurns({});
    setHistory([]);
    proposalOwner.current.clear();
    callStarted.current.clear();
  }, []);

  /**
   * 用服务端存下的历史消息重建会话（刷新页面 / 切换会话后调用）。
   * 只恢复对话文本，不恢复执行轨迹与提案卡片——那些是运行期产物，随编辑器内容一起
   * 在本次会话结束时就已经不可复现（文档本身也没有持久化），恢复成纯文本回答已经
   * 足以让用户接上上次的话题。
   */
  const restore = useCallback((rows: Array<{ role: 'user' | 'assistant'; content: string; turnId: string | null; sources?: SourceChunk[] }>) => {
    const nextMessages: ChatMessage[] = [];
    const nextTurns: Record<string, TurnData> = {};
    const nextHistory: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    for (const row of rows) {
      const mid = `m${++seq.current}`;
      if (row.role === 'user') {
        nextMessages.push({ id: mid, role: 'user', text: row.content });
      } else {
        const turnId = row.turnId ?? `restored-${mid}`;
        nextTurns[turnId] = { ...newTurn(turnId), statusKind: 'done', statusText: '完成', answer: row.content, sources: row.sources ?? [], traceOpen: false };
        nextMessages.push({ id: mid, role: 'turn', turnId });
      }
      nextHistory.push({ role: row.role, content: row.content });
    }
    setMessages(nextMessages);
    setTurns(nextTurns);
    setHistory(nextHistory);
  }, []);

  return {
    messages,
    turns,
    history,
    addUserMessage,
    startTurn,
    dispatchStep,
    dispatchThinking,
    dispatchToolCall,
    dispatchToolResult,
    dispatchMeta,
    dispatchUsage,
    dispatchAnswerDelta,
    dispatchSources,
    dispatchPlan,
    dispatchError,
    addEdit,
    setEditState,
    setEditHighlight,
    finishTurn,
    lockTrace,
    setTraceOpen,
    regenerateFrom,
    clear,
    restore,
  };
}

export type AgentSession = ReturnType<typeof useAgentSession>;
