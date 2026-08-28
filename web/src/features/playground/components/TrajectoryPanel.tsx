import { useEffect, useMemo, useState } from 'react';
import { CaretRightIcon, DownloadSimpleIcon, PathIcon } from '@phosphor-icons/react';
import type { ChatMessage } from '@/features/playground/storage';
import type { TrajectoryEvent, TrajectorySurface, TrajectoryEventType } from '@/types/agent';
import { trajectoryDownloadUrl } from '@/features/playground/api/playground';

/**
 * 轨迹面板：把一轮问答的事件流按时间摊开，随对话实时增长。
 *
 * 与「检索过程」卡片分工明确——那张卡回答"召回这一步的指标好不好看"，
 * 这里回答"模型到底看到了什么"：哪些资料真进了 prompt、哪些历史被截断遮蔽、
 * 哪些只是观测数据从没进过上下文。三种 surface 是这个面板的核心信息，不是装饰。
 *
 * 之所以做成常驻侧栏而不是消息下面的折叠卡：事件在第一个 token 之前就开始产生，
 * 用户最想看它的时刻恰恰是"还在等回答"的那几秒，那时消息体里根本没有可展开的东西。
 */

const TYPE_LABEL: Record<TrajectoryEventType, string> = {
  turn_start: '轮次开始',
  user_message: '用户提问',
  system_prompt: '系统提示词',
  history_injection: '历史轮次',
  query_rewrite: '查询改写',
  retrieval: '召回',
  context_injection: '上下文注入',
  model_request: '发出模型请求',
  reasoning: '模型思考',
  assistant_message: '模型回答',
  usage: 'Token 用量',
  compaction: '压缩遮蔽',
  turn_end: '轮次结束',
  error: '出错',
};

const SURFACE_LABEL: Record<TrajectorySurface, string> = {
  current: '进入上下文',
  shadowed: '已被遮蔽',
  'log-only': '仅日志',
};

const SURFACE_STYLE: Record<TrajectorySurface, string> = {
  current: 'border-ed-primary/40 text-ed-primary',
  shadowed: 'border-ed-border text-ed-text-faint line-through',
  'log-only': 'border-ed-border text-ed-text-faint',
};

type SurfaceFilter = TrajectorySurface | 'all';

const FILTERS: Array<{ key: SurfaceFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'current', label: '进入上下文' },
  { key: 'shadowed', label: '已被遮蔽' },
  { key: 'log-only', label: '仅日志' },
];

function num(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === 'number' ? value : undefined;
}

function str(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
}

/** 每类事件的一行摘要：展开看原始 payload 之前，先让人一眼看懂这步干了什么 */
function summarize(event: TrajectoryEvent): string {
  const p = event.payload;
  switch (event.type) {
    case 'turn_start':
      return `topK=${num(p, 'topK') ?? '-'} · ${str(p, 'searchMode') === 'hybrid' ? '混合检索' : '向量检索'}`;
    case 'user_message':
    case 'system_prompt':
    case 'assistant_message':
    case 'reasoning':
      return `${num(p, 'chars') ?? 0} 字符`;
    case 'history_injection':
      return `${str(p, 'role') === 'user' ? '用户' : '助手'} · ${num(p, 'chars') ?? 0} 字符`;
    case 'query_rewrite':
      return str(p, 'rewritten') ?? '';
    case 'retrieval':
      return `${num(p, 'candidates') ?? 0} 候选 → ${num(p, 'hits') ?? 0} 命中 · ${num(p, 'retrieveMs') ?? 0}ms`;
    case 'context_injection':
      return `${num(p, 'injected') ?? 0} 块资料 · ${num(p, 'chars') ?? 0} 字符`;
    case 'model_request':
      return `${str(p, 'model') ?? ''} · prompt ${num(p, 'promptChars') ?? 0} 字符`;
    case 'usage':
      return `prompt ${num(p, 'promptTokens') ?? 0} + 输出 ${num(p, 'completionTokens') ?? 0} = ${num(p, 'totalTokens') ?? 0}`;
    case 'compaction':
      return `遮蔽 ${num(p, 'shadowed') ?? 0} 条 · ${str(p, 'reason') ?? ''}`;
    case 'turn_end':
      return `${num(p, 'durationMs') ?? 0}ms · 回答 ${num(p, 'answerChars') ?? 0} 字符`;
    case 'error':
      return str(p, 'message') ?? '';
    default:
      return '';
  }
}

function EventRow({ event, seeded }: { event: TrajectoryEvent; seeded: boolean }) {
  const [open, setOpen] = useState(false);
  const preview = str(event.payload, 'preview');

  return (
    <li className="border-t border-ed-border/60 first:border-t-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-start gap-2 py-1.5 text-left transition-colors hover:bg-ed-panel/60"
      >
        <span className="w-7 flex-none pt-0.5 text-right text-[10.5px] tabular-nums text-ed-text-faint">{event.seq}</span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className={`text-[12px] font-medium ${event.surface === 'shadowed' ? 'text-ed-text-faint' : 'text-ed-text'}`}>
              {TYPE_LABEL[event.type] ?? event.type}
            </span>
            <span className={`rounded border px-1 py-px text-[10px] leading-4 ${SURFACE_STYLE[event.surface]}`}>
              {SURFACE_LABEL[event.surface]}
            </span>
            {seeded ? <span className="rounded border border-ed-border px-1 py-px text-[10px] leading-4 text-ed-text-faint">继承</span> : null}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-ed-text-secondary">{summarize(event)}</span>
        </span>
        <CaretRightIcon className={`mt-0.5 size-3 flex-none text-ed-text-faint transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
      </button>
      {open && (
        <div className="pb-2 pl-9 pr-1">
          {preview ? (
            <pre className="mb-1.5 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ed-panel px-2 py-1.5 text-[11.5px] leading-relaxed text-ed-text-secondary">
              {preview}
              {event.payload.truncated ? '\n…（已截断，完整内容见服务端 JSONL）' : ''}
            </pre>
          ) : null}
          <pre className="max-h-64 overflow-auto rounded-md bg-ed-panel px-2 py-1.5 text-[11px] leading-relaxed text-ed-text-faint">
            {JSON.stringify(event.payload, null, 2)}
          </pre>
        </div>
      )}
    </li>
  );
}

export interface TrajectoryTurn {
  messageId: number;
  /** 该轮对应的用户提问，用作轮次选择器上的标题 */
  question: string;
  events: TrajectoryEvent[];
  /** 是否是正在进行中的那一轮 */
  live: boolean;
}

export function TrajectoryPanel({ turns, sessionId }: { turns: TrajectoryTurn[]; sessionId?: string }) {
  const [filter, setFilter] = useState<SurfaceFilter>('all');
  const [selected, setSelected] = useState<number | null>(null);

  // 新一轮开始时自动跟过去；用户手动翻看旧轮次后，那一轮仍在列表里就尊重他的选择
  const latest = turns.at(-1);
  const liveId = turns.find((turn) => turn.live)?.messageId;
  useEffect(() => {
    if (liveId !== undefined) setSelected(liveId);
  }, [liveId]);

  const active = turns.find((turn) => turn.messageId === selected) ?? latest;
  const events = active?.events ?? [];

  const stats = useMemo(() => {
    const usage = events.find((event) => event.type === 'usage');
    const request = events.find((event) => event.type === 'model_request');
    return {
      inContext: events.filter((event) => event.surface === 'current').length,
      shadowed: events.filter((event) => event.surface === 'shadowed').length,
      totalTokens: usage ? num(usage.payload, 'totalTokens') : undefined,
      promptChars: request ? num(request.payload, 'promptChars') : undefined,
    };
  }, [events]);

  const shown = filter === 'all' ? events : events.filter((event) => event.surface === filter);

  return (
    <aside className="flex max-h-[calc(100vh-140px)] flex-col overflow-hidden rounded-xl border border-ed-border bg-ed-panel">
      <header className="flex items-center gap-1.5 border-b border-ed-border px-3.5 py-2.5">
        <PathIcon className="size-4 flex-none text-ed-primary" />
        <span className="text-[13px] font-semibold text-ed-text">轨迹</span>
        {active?.live ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-ed-primary">
            <span className="size-1.5 animate-pulse rounded-full bg-ed-primary" />
            进行中
          </span>
        ) : null}
        <span className="ml-auto text-[11px] tabular-nums text-ed-text-faint">
          {events.length} 条事件
          {stats.totalTokens !== undefined ? ` · ${stats.totalTokens} tokens` : ''}
        </span>
      </header>

      {turns.length > 1 ? (
        <div className="flex gap-1 overflow-x-auto border-b border-ed-border px-3.5 py-2">
          {turns.map((turn, index) => (
            <button
              key={turn.messageId}
              type="button"
              onClick={() => setSelected(turn.messageId)}
              title={turn.question}
              className={`flex-none rounded-md border px-1.5 py-0.5 text-[11px] tabular-nums transition-colors ${
                active?.messageId === turn.messageId
                  ? 'border-ed-primary/50 bg-ed-primary/10 text-ed-primary'
                  : 'border-ed-border text-ed-text-faint hover:text-ed-text'
              }`}
            >
              第 {index + 1} 轮
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5 border-b border-ed-border px-3.5 py-2">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setFilter(item.key)}
            className={`rounded-md border px-1.5 py-0.5 text-[11px] transition-colors ${
              filter === item.key
                ? 'border-ed-primary/50 bg-ed-primary/10 text-ed-primary'
                : 'border-ed-border text-ed-text-faint hover:text-ed-text'
            }`}
          >
            {item.label}
          </button>
        ))}
        {sessionId ? (
          <a
            href={trajectoryDownloadUrl(sessionId)}
            download
            title="下载服务端落盘的完整会话日志"
            className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-ed-text-faint transition-colors hover:bg-ed-panel-sunk hover:text-ed-text"
          >
            <DownloadSimpleIcon className="size-3" />
            JSONL
          </a>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2">
        {stats.promptChars !== undefined ? (
          <p className="m-0 mb-1.5 text-[11px] leading-relaxed text-ed-text-faint">
            本轮发给模型的 prompt 共 {stats.promptChars} 字符
            {stats.shadowed > 0 ? `；另有 ${stats.shadowed} 条内容因超出历史窗口被遮蔽，未进入本次请求` : ''}。
          </p>
        ) : null}
        {shown.length === 0 ? (
          <p className="m-0 py-3 text-[11.5px] leading-relaxed text-ed-text-faint">
            {events.length === 0 ? '等待本轮的第一条事件…' : '该筛选下没有事件。'}
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {shown.map((event) => (
              <EventRow key={event.seq} event={event} seeded={event.type === 'history_injection'} />
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

/** 从消息列表 + 进行中的那一轮拼出轮次列表：历史轮次的轨迹存在消息里，当前轮在 live 里 */
export function turnsOf(messages: ChatMessage[], live: { messageId: number; events: TrajectoryEvent[] } | null): TrajectoryTurn[] {
  const turns: TrajectoryTurn[] = [];
  messages.forEach((message, index) => {
    if (message.role !== 'ai') return;
    const isLive = live?.messageId === message.id;
    const events = isLive ? live.events : (message.trajectory ?? []);
    if (events.length === 0 && !isLive) return;
    const asked = messages[index - 1];
    const question = asked?.role === 'user' ? asked.text : '';
    turns.push({ messageId: message.id, question, events, live: isLive });
  });
  return turns;
}
