import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowsInLineVerticalIcon,
  ArrowsOutLineVerticalIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CopyIcon,
  DownloadSimpleIcon,
  MagnifyingGlassIcon,
  PathIcon,
  XIcon,
} from '@phosphor-icons/react';
import type { ChatMessage } from '@/features/playground/storage';
import type { TrajectoryEvent, TrajectorySurface, TrajectoryEventType } from '@/types/agent';
import { downloadTrajectoryJsonl } from '@/features/playground/api/playground';

/**
 * 轨迹面板：把一轮问答的事件流按时间摊开，随对话实时增长。
 *
 * 与「检索过程」卡片分工明确——那张卡回答"召回这一步的指标好不好看"，
 * 这里回答"模型到底看到了什么"：哪些资料真进了 prompt、哪些历史被截断遮蔽、
 * 哪些只是观测数据从没进过上下文。三种 surface 是这个面板的核心信息，不是装饰。
 *
 * 之所以做成常驻侧栏而不是消息下面的折叠卡：事件在第一个 token 之前就开始产生，
 * 用户最想看它的时刻恰恰是"还在等回答"的那几秒，那时消息体里根本没有可展开的东西。
 *
 * 视觉上刻意压到只剩三层：面板边框、几条分隔线、正文。指标不套盒子、筛选不描边、
 * surface 只用一个小色点——这是个从头看到尾的长列表，每多一道描边就多一次视线打断。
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

/** surface 在行内只用一个色点表达：实心=进上下文，描边=仅日志，划掉的标题=已遮蔽 */
const SURFACE_DOT: Record<TrajectorySurface, string> = {
  current: 'bg-ed-primary',
  shadowed: 'bg-ed-border-strong',
  'log-only': 'border border-ed-border-strong',
};

type SurfaceFilter = TrajectorySurface | 'all';

const FILTERS: Array<{ key: SurfaceFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'current', label: '进上下文' },
  { key: 'shadowed', label: '已遮蔽' },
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

/** 毫秒偏移的紧凑写法：一轮问答常横跨十几秒，纯毫秒读起来费劲 */
function offsetLabel(ms: number): string {
  if (ms < 1000) return `+${ms}ms`;
  return `+${(ms / 1000).toFixed(1)}s`;
}

function tokenLabel(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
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

function EventRow({
  event,
  offset,
  seeded,
  open,
  onToggle,
}: {
  event: TrajectoryEvent;
  offset: number;
  seeded: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const preview = str(event.payload, 'preview');
  const failed = event.type === 'error';

  const copy = async () => {
    await navigator.clipboard.writeText(JSON.stringify(event, null, 2));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-baseline gap-2 rounded-md py-1.5 pl-1 pr-1 text-left transition-colors hover:bg-ed-panel-sunk/70"
      >
        {/* 相对轮次开始的偏移放在最左侧固定列：竖着扫一眼就知道慢在哪一步 */}
        <span className="w-10 flex-none text-right text-[10.5px] tabular-nums text-ed-text-faint">{offsetLabel(offset)}</span>
        <span
          title={SURFACE_LABEL[event.surface]}
          className={`size-1.5 flex-none translate-y-[-1px] rounded-full ${SURFACE_DOT[event.surface]}`}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-1.5">
            <span
              className={`truncate text-[12px] font-medium ${
                failed ? 'text-ed-danger' : event.surface === 'shadowed' ? 'text-ed-text-faint line-through' : 'text-ed-text'
              }`}
            >
              {TYPE_LABEL[event.type] ?? event.type}
            </span>
            {seeded ? <span className="flex-none text-[10px] text-ed-text-faint">继承</span> : null}
          </span>
          <span className="mt-px block truncate text-[11.5px] text-ed-text-secondary">{summarize(event)}</span>
        </span>
        <CaretRightIcon
          className={`size-3 flex-none translate-y-0.5 text-ed-text-faint transition-transform duration-200 ${open ? 'rotate-90' : ''}`}
        />
      </button>
      {open && (
        <div className="mb-1 ml-[3.25rem] mr-1 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[10.5px] text-ed-text-faint">
            <span>#{event.seq}</span>
            <span>·</span>
            <span>{SURFACE_LABEL[event.surface]}</span>
            <button
              type="button"
              onClick={copy}
              className="ml-auto inline-flex items-center gap-1 text-ed-text-faint transition-colors hover:text-ed-text"
            >
              <CopyIcon className="size-3" />
              {copied ? '已复制' : '复制 JSON'}
            </button>
          </div>
          {preview ? (
            <pre className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ed-panel-sunk px-2 py-1.5 text-[11.5px] leading-relaxed text-ed-text-secondary">
              {preview}
              {event.payload.truncated ? '\n…（已截断，完整内容见服务端 JSONL）' : ''}
            </pre>
          ) : null}
          <pre className="m-0 max-h-64 overflow-auto rounded-md bg-ed-panel-sunk/60 px-2 py-1.5 text-[11px] leading-relaxed text-ed-text-faint">
            {JSON.stringify(event.payload, null, 2)}
          </pre>
        </div>
      )}
    </li>
  );
}

/** 指标：和「检索过程」卡片同一套写法——标签在上、数值在下，不套盒子 */
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[10.5px] leading-4 text-ed-text-faint">{label}</div>
      <div className="truncate text-[12px] font-semibold leading-4 tabular-nums text-ed-text">{value}</div>
    </div>
  );
}

/** 顶部小图标按钮：面板窄，动作只留图标，说明交给 title */
function IconButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="inline-flex size-6 flex-none items-center justify-center rounded-md text-ed-text-faint transition-colors hover:bg-ed-panel-sunk hover:text-ed-text disabled:opacity-50"
    >
      {children}
    </button>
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
  const [keyword, setKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [openSeqs, setOpenSeqs] = useState<ReadonlySet<number>>(() => new Set());
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  // 新一轮开始时自动跟过去；用户手动翻看旧轮次后，那一轮仍在列表里就尊重他的选择
  const latest = turns.at(-1);
  const liveId = turns.find((turn) => turn.live)?.messageId;
  useEffect(() => {
    if (liveId !== undefined) setSelected(liveId);
  }, [liveId]);

  // 选中的轮次没在列表里（比如刚被清空）就回落到最新一轮
  const found = turns.findIndex((turn) => turn.messageId === selected);
  const activeIndex = found >= 0 ? found : turns.length - 1;
  const active = turns[activeIndex] ?? latest;
  const events = active?.events ?? [];

  // 切轮次时清掉展开态：上一轮展开的 seq 在这一轮指向的是另一件事
  useEffect(() => {
    setOpenSeqs(new Set());
  }, [active?.messageId]);

  const toggle = useCallback((seq: number) => {
    setOpenSeqs((prev) => {
      const next = new Set(prev);
      if (!next.delete(seq)) next.add(seq);
      return next;
    });
  }, []);

  const stats = useMemo(() => {
    const usage = events.find((event) => event.type === 'usage');
    const request = events.find((event) => event.type === 'model_request');
    const end = events.find((event) => event.type === 'turn_end');
    const retrieval = events.find((event) => event.type === 'retrieval');
    const started = events[0]?.ts;
    return {
      startedAt: started,
      shadowed: events.filter((event) => event.surface === 'shadowed').length,
      totalTokens: usage ? num(usage.payload, 'totalTokens') : undefined,
      promptChars: request ? num(request.payload, 'promptChars') : undefined,
      // 轮次还在跑时没有 turn_end，退回用最后一条事件的时间戳估算，免得指标一直空着
      durationMs: end ? num(end.payload, 'durationMs') : started !== undefined ? events.at(-1)!.ts - started : undefined,
      retrieveMs: retrieval ? num(retrieval.payload, 'retrieveMs') : undefined,
      error: events.find((event) => event.type === 'error'),
    };
  }, [events]);

  const shown = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return events.filter((event) => {
      if (filter !== 'all' && event.surface !== filter) return false;
      if (!query) return true;
      // 关键词打在整条事件上：既能搜事件名，也能搜命中的文件名 / 改写后的 query
      const haystack = `${TYPE_LABEL[event.type] ?? event.type} ${event.type} ${summarize(event)} ${JSON.stringify(event.payload)}`;
      return haystack.toLowerCase().includes(query);
    });
  }, [events, filter, keyword]);

  const allOpen = shown.length > 0 && shown.every((event) => openSeqs.has(event.seq));

  const download = async () => {
    if (!sessionId) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      await downloadTrajectoryJsonl(sessionId);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : String(err));
    } finally {
      setDownloading(false);
    }
  };

  return (
    <aside className="flex max-h-[calc(100vh-140px)] flex-col overflow-hidden rounded-xl border border-ed-border bg-ed-panel">
      <header className="flex items-center gap-1.5 px-3 py-2.5">
        <PathIcon className="size-4 flex-none text-ed-primary" />
        <span className="text-[13px] font-semibold text-ed-text">轨迹</span>
        {active?.live ? <span className="size-1.5 flex-none animate-pulse rounded-full bg-ed-primary" title="进行中" /> : null}
        <span className="ml-auto text-[11px] tabular-nums text-ed-text-faint">
          {shown.length === events.length ? events.length : `${shown.length}/${events.length}`} 条
        </span>
        <IconButton label={searching ? '关闭搜索' : '搜索事件'} onClick={() => { setSearching((v) => !v); setKeyword(''); }}>
          <MagnifyingGlassIcon className="size-3.5" />
        </IconButton>
        <IconButton label={allOpen ? '收起全部' : '展开全部'} onClick={() => setOpenSeqs(allOpen ? new Set() : new Set(shown.map((e) => e.seq)))}>
          {allOpen ? <ArrowsInLineVerticalIcon className="size-3.5" /> : <ArrowsOutLineVerticalIcon className="size-3.5" />}
        </IconButton>
        {sessionId ? (
          <IconButton label="下载完整会话日志（JSONL）" onClick={download} disabled={downloading}>
            <DownloadSimpleIcon className={`size-3.5 ${downloading ? 'animate-pulse' : ''}`} />
          </IconButton>
        ) : null}
      </header>

      {turns.length > 1 && active ? (
        <div className="flex items-center gap-1.5 border-t border-ed-border-soft px-3 py-1.5">
          {/* 轮次导航做成「上一轮 / 下一轮 + 问题原文」：一排问题片段横着摆放会被截成看不懂的半句 */}
          <IconButton label="上一轮" onClick={() => setSelected(turns[activeIndex - 1]!.messageId)} disabled={activeIndex <= 0}>
            <CaretLeftIcon className="size-3" />
          </IconButton>
          <span className="flex-none text-[11px] tabular-nums text-ed-text-faint">
            {activeIndex + 1}/{turns.length}
          </span>
          <IconButton
            label="下一轮"
            onClick={() => setSelected(turns[activeIndex + 1]!.messageId)}
            disabled={activeIndex >= turns.length - 1}
          >
            <CaretRightIcon className="size-3" />
          </IconButton>
          <span className="min-w-0 flex-1 truncate text-[11.5px] text-ed-text-secondary" title={active.question}>
            {active.question || '本轮'}
          </span>
        </div>
      ) : null}

      {events.length > 0 ? (
        <div className="grid grid-cols-4 gap-2 border-t border-ed-border-soft px-3 py-2">
          <Metric label="耗时" value={stats.durationMs !== undefined ? `${(stats.durationMs / 1000).toFixed(1)}s` : '—'} />
          <Metric label="召回" value={stats.retrieveMs !== undefined ? `${stats.retrieveMs}ms` : '—'} />
          <Metric label="Tokens" value={stats.totalTokens !== undefined ? tokenLabel(stats.totalTokens) : '—'} />
          <Metric label="遮蔽" value={String(stats.shadowed)} />
        </div>
      ) : null}

      <div className="flex items-center gap-3 border-t border-ed-border-soft px-3 py-1.5">
        {FILTERS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setFilter(item.key)}
            className={`text-[11px] transition-colors ${
              filter === item.key ? 'font-medium text-ed-primary' : 'text-ed-text-faint hover:text-ed-text'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {searching ? (
        <div className="flex items-center gap-1.5 border-t border-ed-border-soft px-3 py-1.5">
          <MagnifyingGlassIcon className="size-3 flex-none text-ed-text-faint" />
          <input
            autoFocus
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && (setSearching(false), setKeyword(''))}
            placeholder="搜事件名 / 文件名 / payload…"
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-ed-text outline-none placeholder:text-ed-text-faint"
          />
          {keyword ? (
            <button type="button" onClick={() => setKeyword('')} className="flex-none text-ed-text-faint hover:text-ed-text" aria-label="清空">
              <XIcon className="size-3" />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto border-t border-ed-border-soft px-2 py-1.5">
        {downloadError ? (
          <p className="m-0 mb-1.5 px-1 text-[11px] leading-relaxed text-ed-danger">下载失败：{downloadError}</p>
        ) : null}
        {stats.error ? (
          <p className="m-0 mb-1.5 px-1 text-[11px] leading-relaxed text-ed-danger">
            本轮出错：{str(stats.error.payload, 'message') ?? '未知原因'}
          </p>
        ) : null}
        {shown.length === 0 ? (
          <p className="m-0 px-1 py-3 text-[11.5px] leading-relaxed text-ed-text-faint">
            {events.length === 0 ? '等待本轮的第一条事件…' : keyword.trim() ? '没有匹配的事件。' : '该筛选下没有事件。'}
          </p>
        ) : (
          <ul className="m-0 list-none p-0">
            {shown.map((event) => (
              <EventRow
                key={event.seq}
                event={event}
                offset={stats.startedAt !== undefined ? event.ts - stats.startedAt : 0}
                seeded={event.type === 'history_injection'}
                open={openSeqs.has(event.seq)}
                onToggle={() => toggle(event.seq)}
              />
            ))}
          </ul>
        )}
        {stats.promptChars !== undefined ? (
          <p className="m-0 px-1 py-2 text-[11px] leading-relaxed text-ed-text-faint">
            本轮发给模型的 prompt 共 {stats.promptChars} 字符
            {stats.shadowed > 0 ? `；另有 ${stats.shadowed} 条内容因超出历史窗口被遮蔽，未进入本次请求` : ''}。
          </p>
        ) : null}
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
