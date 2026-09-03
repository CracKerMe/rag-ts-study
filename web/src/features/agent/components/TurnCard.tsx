import { memo, useEffect, useMemo, useState } from 'react';
import { ArchiveIcon } from '@phosphor-icons/react';
import { TOOL_LABELS } from '@/features/agent/model/tool-labels';
import type { AgentMode } from '@/types/agent';
import { md } from '@/lib/markdown';
import type { EditCardState, TraceRow, TurnData } from '@/features/agent/hooks/useAgentSession';
import { DiffSnippet } from '@/features/agent/components/DiffSnippet';
import { followUpsFor } from '@/features/agent/lib/follow-ups';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ChunkCard } from '@/components/chunks/ChunkCard';
import { sourceLabel } from '@/lib/sourceLabel';

const STATE_LABEL: Record<EditCardState, string> = { pending: '待审阅', accepted: '已采纳', rejected: '已拒绝', unresolved: '无法定位' };

function formatDuration(ms: number): string {
  return ms < 950 ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function clip(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

const StatusLine = memo(function StatusLine({ turn, now }: { turn: TurnData; now: number }) {
  const elapsedMs = now - turn.stepStartedAt;
  const showElapsed = turn.statusKind === 'running' && elapsedMs >= 1000;
  const tone =
    turn.statusKind === 'running'
      ? 'bg-ed-primary-soft text-ed-primary'
      : turn.statusKind === 'done'
        ? 'bg-ed-success-bg text-ed-success'
        : turn.statusKind === 'error'
          ? 'bg-ed-danger-bg text-ed-danger'
          : 'bg-ed-warn-bg text-ed-warn';
  return (
    <div className={`turn-status inline-flex flex-none items-center gap-1.5 self-start rounded-full px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {turn.statusKind === 'running' && <span className="h-[11px] w-[11px] animate-[spin_0.7s_linear_infinite] rounded-full border-2 border-current border-t-transparent" />}
      <span>{turn.statusText}</span>
      {showElapsed && <span className="font-bold tabular-nums opacity-70"> · {formatDuration(elapsedMs)}</span>}
    </div>
  );
});

const TraceRowView = memo(function TraceRowView({ row }: { row: TraceRow }) {
  const [open, setOpen] = useState(false);

  if (row.type === 'divider') {
    return (
      <div className="my-[5px] mt-[5px] flex items-center gap-2 text-[10.5px] font-extrabold uppercase tracking-wide text-ed-text-faint">
        <span>第 {row.step} 步</span>
        <span className="h-px flex-1 bg-ed-border" />
      </div>
    );
  }
  if (row.type === 'aggregate') {
    return (
      <div className="trace-item trace-aggregate -ml-2 flex items-baseline gap-1.5 border-l-2 border-ed-accent py-[3px] pl-2 text-xs">
        <span className="h-1.5 w-1.5 flex-none self-center rounded-full bg-ed-success" />
        <span className="flex-none font-bold text-ed-text text-xs">{TOOL_LABELS.propose_replace}</span>
        <span className="flex-1 text-xs" />
        <span className="flex-none font-bold tabular-nums text-ed-accent">{row.okCount} 处</span>
      </div>
    );
  }
  const dot = row.state === 'running' ? 'animate-[pulse_1s_infinite] bg-ed-primary' : row.state === 'ok' ? 'bg-ed-success' : 'bg-ed-danger';
  const canExpand = row.state !== 'running' && (row.fullResult || Object.keys(row.fullArgs).length > 0);
  return (
    <div className="trace-item flex flex-col">
      <button
        type="button"
        disabled={!canExpand}
        className={`flex items-baseline gap-1.5 rounded-md px-1 -mx-1 py-[3px] text-left text-xs transition-colors disabled:cursor-default ${
          canExpand ? 'cursor-pointer hover:bg-ed-panel-sunk/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ed-primary/40' : ''
        }`}
        onClick={() => canExpand && setOpen((v) => !v)}
      >
        <span className={`h-1.5 w-1.5 flex-none self-center rounded-full ${dot}`} />
        <span className="flex-none font-bold text-ed-text text-xs">{TOOL_LABELS[row.name] ?? row.name}</span>
        <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-ed-text-secondary text-xs">{row.args}</span>
        <span className="flex-none text-[11px] tabular-nums text-ed-text-faint">{row.result}</span>
        {canExpand && <span className={`flex-none text-ed-text-faint transition-transform ${open ? 'rotate-90' : ''}`}>›</span>}
      </button>
      {open && canExpand && (
        <div className="ml-3 mb-1.5 flex flex-col gap-1 rounded-md bg-ed-panel-sunk p-2 text-[11px]">
          {Object.keys(row.fullArgs).length > 0 && (
            <div>
              <div className="mb-0.5 font-bold text-ed-text-faint">入参</div>
              <pre className="ed-scroll max-h-32 overflow-auto whitespace-pre-wrap break-words text-ed-text-secondary">{JSON.stringify(row.fullArgs, null, 2)}</pre>
            </div>
          )}
          {row.fullResult && (
            <div>
              <div className="mb-0.5 font-bold text-ed-text-faint">出参</div>
              <pre className="ed-scroll max-h-32 overflow-auto whitespace-pre-wrap break-words text-ed-text-secondary">{row.fullResult}</pre>
            </div>
          )}
          {row.durationMs > 0 && <div className="text-ed-text-faint">耗时 {formatDuration(row.durationMs)}</div>}
        </div>
      )}
    </div>
  );
});

const EditCard = memo(function EditCard({
  item,
  onAction,
  onHover,
  selectable,
  selected,
  onToggleSelect,
}: {
  item: TurnData['edits'][number];
  onAction: (action: 'focus' | 'accept' | 'reject') => void;
  onHover: (hovering: boolean) => void;
  selectable: boolean;
  selected: boolean;
  onToggleSelect: (checked: boolean) => void;
}) {
  const { edit, state, linked } = item;
  const [open, setOpen] = useState(state === 'pending' || state === 'unresolved');
  useEffect(() => {
    if (state !== 'pending' && state !== 'unresolved') setOpen(false);
  }, [state]);

  const kindLabel = edit.kind === 'insert' ? '新增' : edit.kind === 'delete' ? '删除' : '修改';
  const kindTone = edit.kind === 'replace' ? 'bg-ed-primary-soft text-ed-primary' : edit.kind === 'insert' ? 'bg-ed-success-bg text-ed-success' : 'bg-ed-danger-bg text-ed-danger';
  const stateTone = state === 'accepted' ? 'text-ed-success' : state === 'rejected' ? 'text-ed-text-faint line-through' : state === 'unresolved' ? 'text-ed-warn' : 'text-ed-text-faint';

  return (
    <div
      className={`edit-card overflow-hidden rounded-lg border transition-[border-color,opacity,box-shadow] animate-[rise_0.26s_cubic-bezier(0.2,0.8,0.3,1)_both] ${
        state === 'accepted' ? 'border-[rgba(23,147,107,0.4)] bg-ed-panel opacity-[0.62]' : state === 'rejected' ? 'bg-ed-panel opacity-50' : 'border-ed-border bg-ed-panel hover:border-ed-border-strong'
      } ${state === 'pending' ? 'border-[rgba(123,92,255,0.35)] bg-[rgba(123,92,255,0.035)]' : ''} ${linked ? 'border-ed-accent shadow-[0_0_0_3px_rgba(123,92,255,0.16)]' : ''}`}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <div className="flex items-center gap-1">
        {selectable && (
          <Checkbox className="ml-[11px]" checked={selected} onCheckedChange={(v) => onToggleSelect(v === true)} onClick={(e) => e.stopPropagation()} />
        )}
        <Button
          type="button"
          variant="ghost"
          className="edit-head h-auto flex-1 justify-start gap-1.5 rounded-lg px-[11px] py-2 text-left text-[11px] font-normal hover:bg-black/[0.035]"
          onClick={() => setOpen((v) => !v)}
        >
          <span className={`flex-none text-ed-text-faint transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
          <span className={`rounded px-[7px] py-px font-extrabold tracking-wide ${kindTone}`}>{kindLabel}</span>
          <span className="tabular-nums text-ed-text-faint">块 {edit.blockId < 0 ? '开头' : edit.blockId}</span>
          <span className={`ml-auto font-bold ${stateTone}`}>{STATE_LABEL[state]}</span>
        </Button>
      </div>
      {open && (
        <div className="px-[11px] pb-[11px]">
          <div className="mb-[7px] text-[12.5px] leading-[1.6] text-ed-text">{edit.reason}</div>
          <DiffSnippet edit={edit} />
          {edit.sources && edit.sources.length > 0 && (
            /* 依据来自知识库时把出处摆在卡片上：审阅时最该问的问题是"凭什么这么改" */
            <div className="mt-[7px] flex flex-wrap gap-1">
              {edit.sources.map((src) => (
                <span
                  key={`${src.docId}-${src.chunkIndex}`}
                  title={src.snippet}
                  className="max-w-full cursor-help truncate rounded border border-ed-border bg-ed-panel-sunk px-[6px] py-px text-[10.5px] text-ed-text-faint"
                >
                  依据 · {src.filename || '未命名来源'}
                </span>
              ))}
            </div>
          )}
          {state === 'pending' && (
            <div className="mt-2 flex gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 border-ed-border bg-ed-panel font-semibold text-ed-text-secondary hover:bg-ed-panel-sunk"
                onClick={() => onAction('focus')}
              >
                定位
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1 border-ed-border bg-ed-panel font-semibold text-ed-text-secondary hover:border-[rgba(229,72,77,0.3)] hover:bg-ed-danger-bg hover:text-ed-danger"
                onClick={() => onAction('reject')}
              >
                拒绝
              </Button>
              <Button
                type="button"
                size="sm"
                className="flex-1 border border-ed-success bg-ed-success font-semibold text-white hover:bg-[#12805d]"
                onClick={() => onAction('accept')}
              >
                采纳
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export const TurnCard = memo(function TurnCard({
  turn,
  now,
  onEditAction,
  onEditHover,
  onEditActionMany,
  onToggleTrace,
  isLatest,
  onRegenerate,
  onFollowUp,
  followUpsDisabled,
  onDistill,
}: {
  turn: TurnData;
  now: number;
  onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
  onEditHover: (proposalId: string, hovering: boolean) => void;
  onEditActionMany?: (proposalIds: string[], action: 'accept' | 'reject') => void;
  onToggleTrace: (open: boolean) => void;
  isLatest?: boolean;
  onRegenerate?: () => void;
  onFollowUp?: (prompt: string, mode: AgentMode) => void;
  followUpsDisabled?: boolean;
  /** 把这轮的结论沉淀回知识库；缺省表示当前上下文不提供这个入口 */
  onDistill?: (answer: string) => void | Promise<void>;
}) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const traceSummaryParts: string[] = [];
  if (turn.steps > 0) traceSummaryParts.push(`${turn.steps} 步`);
  if (turn.toolCalls > 0) traceSummaryParts.push(`${turn.toolCalls} 次工具调用`);
  if (turn.toolFails > 0) traceSummaryParts.push(`${turn.toolFails} 次失败`);
  if (turn.tokens && turn.tokens.total > 0) traceSummaryParts.push(`${(turn.tokens.total / 1000).toFixed(1)}k tokens`);
  const hasTrace = turn.traceRows.length > 0 || turn.thinkingText;
  const pendingIds = turn.edits.filter((e) => e.state === 'pending').map((e) => e.edit.id);
  const canBatch = !!onEditActionMany && pendingIds.length > 1;
  const answerHtml = useMemo(() => (turn.answer ? md.render(turn.answer) : ''), [turn.answer]);
  // 「下一步」只挂在最后一轮上：翻回历史里点它没有意义，上下文早就不是那时候了
  const followUps = useMemo(() => (isLatest && onFollowUp ? followUpsFor(turn) : []), [isLatest, onFollowUp, turn]);

  function toggleSelect(id: string, checked: boolean): void {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function runBatch(action: 'accept' | 'reject'): void {
    if (!onEditActionMany || selected.size === 0) return;
    onEditActionMany([...selected], action);
    setSelected(new Set());
  }

  return (
    <div className="msg agent flex flex-col gap-[9px] animate-[rise_0.26s_cubic-bezier(0.2,0.8,0.3,1)_both]">
      <div className="flex items-center gap-2">
        <StatusLine turn={turn} now={now} />
        {turn.meta && <span className="text-[10.5px] text-ed-text-faint">{turn.meta.presetName} · {turn.meta.model}</span>}
        {isLatest && onRegenerate && (turn.statusKind === 'done' || turn.statusKind === 'error') && (
          <Button type="button" variant="link" className="h-auto p-0 text-[11px] font-semibold" onClick={onRegenerate}>
            {turn.statusKind === 'error' ? '↻ 重试' : '↻ 重新生成'}
          </Button>
        )}
      </div>

      {turn.plan.length > 0 && (
        <ol className="plan-list flex flex-col gap-1 rounded-[9px] border border-ed-border bg-ed-panel-soft px-3 py-2 text-[12px] text-ed-text-secondary">
          {turn.plan.map((item, i) => (
            <li key={i} className="flex gap-1.5">
              <span className="flex-none font-bold text-ed-text-faint">{i + 1}.</span>
              <span>{item}</span>
            </li>
          ))}
        </ol>
      )}

      {hasTrace && (
        <details open={turn.traceOpen} className="trace-box overflow-hidden rounded-[9px] border border-ed-border bg-ed-panel-soft">
          <summary
            className="trace-head [&::-webkit-details-marker]:hidden flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 text-[11.5px] font-bold text-ed-text-secondary transition-colors hover:bg-ed-panel-sunk"
            onClick={(e) => {
              e.preventDefault();
              onToggleTrace(!turn.traceOpen);
            }}
          >
            <span className={`flex-none text-ed-text-faint transition-transform ${turn.traceOpen ? 'rotate-90' : ''}`}>›</span>
            <span>执行轨迹</span>
            <span className="ml-auto overflow-hidden text-ellipsis whitespace-nowrap font-semibold text-ed-text-faint">{traceSummaryParts.join(' · ')}</span>
          </summary>
          <div className="trace flex flex-col gap-1 px-2.5 pb-2 pt-0.5">
            {turn.traceRows.map((row) => (
              <TraceRowView key={row.key} row={row} />
            ))}
            {turn.thinkingText && <div className="py-0.5 pl-3.5 text-[11.5px] italic leading-[1.5] text-ed-text-faint">{clip(turn.thinkingText.replace(/\s+/g, ' ').trim(), 160)}</div>}
          </div>
        </details>
      )}

      {turn.answer && <div className="answer text-[13.5px] leading-[1.75] text-ed-text [&_p]:mb-2 [&_ul]:mb-2 [&_ul]:pl-5 [&_ol]:mb-2 [&_ol]:pl-5 [&_code]:rounded [&_code]:bg-ed-panel-sunk [&_code]:px-1.5 [&_code]:py-px [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[#1e2230] [&_pre]:p-2.5 [&_pre]:text-[#e6e8f0]" dangerouslySetInnerHTML={{ __html: answerHtml }} />}

      {/* 结论沉淀：Agent 检索了几份资料推出一个结论，用户觉得有用——在此之前只能手工复制粘贴
          再传一遍。只对"够长的、已经跑完的"回答给这个入口，一句话的回答沉淀进库只是噪声。 */}
      {onDistill && turn.answer && turn.answer.trim().length >= 60 && turn.statusKind === 'done' && (
        <div className="flex items-center gap-2 text-[11px] text-ed-text-faint">
          <ArchiveIcon className="h-3 w-3 flex-none" aria-hidden="true" />
          <span className="flex-1">这个结论以后还用得上？</span>
          <button
            type="button"
            className="rounded px-1.5 py-px font-semibold text-ed-primary transition-colors hover:bg-ed-primary-tint"
            onClick={() => void onDistill(turn.answer)}
          >
            存进知识库
          </button>
        </div>
      )}

      {turn.edits.length > 0 && (
        <div className="edit-list flex flex-col gap-[7px]">
          {canBatch && (
            <div className="flex items-center gap-2 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-1.5 text-[11.5px]">
              <label className="flex cursor-pointer items-center gap-1.5 font-semibold text-ed-text-secondary">
                <Checkbox
                  checked={selected.size > 0 && selected.size === pendingIds.length}
                  onCheckedChange={(v) => setSelected(v === true ? new Set(pendingIds) : new Set())}
                />
                全选本轮（{pendingIds.length}）
              </label>
              <div className="flex-1" />
              {selected.size > 0 && (
                <>
                  <Button type="button" variant="outline" size="xs" onClick={() => runBatch('reject')}>
                    拒绝所选 ({selected.size})
                  </Button>
                  <Button type="button" size="xs" className="bg-ed-success text-white hover:bg-[#12805d]" onClick={() => runBatch('accept')}>
                    采纳所选 ({selected.size})
                  </Button>
                </>
              )}
            </div>
          )}
          {turn.edits.map((item) => (
            <EditCard
              key={item.edit.id}
              item={item}
              onAction={(action) => onEditAction(item.edit.id, action)}
              onHover={(h) => onEditHover(item.edit.id, h)}
              selectable={canBatch && item.state === 'pending'}
              selected={selected.has(item.edit.id)}
              onToggleSelect={(checked) => toggleSelect(item.edit.id, checked)}
            />
          ))}
        </div>
      )}

      {turn.sources.length > 0 && (
        <details open={sourcesOpen} onToggle={(e) => setSourcesOpen((e.target as HTMLDetailsElement).open)} className="sources text-[11.5px] text-ed-text-secondary">
          <summary className="cursor-pointer font-bold text-ed-text-secondary">参考来源（{turn.sources.length}）</summary>
          <div className="mt-1.5 flex flex-col gap-2">
            {turn.sources.map((s, i) => {
              const metric = typeof s.score === 'number' ? `得分 ${s.score.toFixed(4)}` : typeof s.distance === 'number' ? `距离 ${s.distance.toFixed(4)}` : '—';
              return (
                <ChunkCard
                  key={i}
                  title={`[${i + 1}] 块 ${s.chunkIndex}`}
                  text={s.text}
                  source={{ filename: sourceLabel(s) }}
                  meta={
                    <>
                      <span className="whitespace-nowrap text-[11px] tabular-nums text-ed-text-faint">{metric}</span>
                      {s.stale && <span className="rounded-full bg-ed-warn-bg px-1.5 py-px text-[11px] font-bold text-ed-warn">来源已更新</span>}
                    </>
                  }
                />
              );
            })}
          </div>
        </details>
      )}

      {followUps.length > 0 && (
        <div className="follow-ups flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-[11px] font-semibold text-ed-text-faint">下一步</span>
          {followUps.map((f) => (
            <button
              key={f.id}
              type="button"
              disabled={followUpsDisabled}
              className="rounded-full border border-ed-border bg-ed-panel-soft px-2.5 py-1 text-[11.5px] font-semibold text-ed-text-secondary transition-colors hover:border-[rgba(91,91,214,0.35)] hover:bg-ed-primary-tint hover:text-ed-primary disabled:pointer-events-none disabled:opacity-45"
              title={f.prompt}
              onClick={() => onFollowUp?.(f.prompt, f.mode)}
            >
              {f.mode === 'ask' && <span className="mr-1 opacity-60">?</span>}
              {f.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
