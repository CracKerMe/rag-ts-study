import { useEffect, useState } from 'react';
import { TOOL_LABELS } from '@/features/agent/model/tool-labels';
import { md } from '@/lib/markdown';
import type { EditCardState, TraceRow, TurnData } from '@/features/agent/hooks/useAgentSession';
import { Button } from '@/components/ui/button';

const STATE_LABEL: Record<EditCardState, string> = { pending: '待审阅', accepted: '已采纳', rejected: '已拒绝', unresolved: '无法定位' };

function formatDuration(ms: number): string {
  return ms < 950 ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function clip(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function StatusLine({ turn, now }: { turn: TurnData; now: number }) {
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
}

function TraceRowView({ row }: { row: TraceRow }) {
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
        <span className="flex-none font-bold text-ed-text">{TOOL_LABELS.propose_replace}</span>
        <span className="flex-1" />
        <span className="flex-none font-bold tabular-nums text-ed-accent">{row.okCount} 处</span>
      </div>
    );
  }
  const dot = row.state === 'running' ? 'animate-[pulse_1s_infinite] bg-ed-primary' : row.state === 'ok' ? 'bg-ed-success' : 'bg-ed-danger';
  return (
    <div className="trace-item flex items-baseline gap-1.5 py-[3px] text-xs">
      <span className={`h-1.5 w-1.5 flex-none self-center rounded-full ${dot}`} />
      <span className="flex-none font-bold text-ed-text">{TOOL_LABELS[row.name] ?? row.name}</span>
      <span className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-ed-text-secondary">{row.args}</span>
      <span className="flex-none text-[11px] tabular-nums text-ed-text-faint">{row.result}</span>
    </div>
  );
}

function EditCard({ item, onAction, onHover }: { item: TurnData['edits'][number]; onAction: (action: 'focus' | 'accept' | 'reject') => void; onHover: (hovering: boolean) => void }) {
  const { edit, state, linked } = item;
  const [open, setOpen] = useState(state === 'pending' || state === 'unresolved');
  useEffect(() => {
    if (state !== 'pending' && state !== 'unresolved') setOpen(false);
  }, [state]);

  const kindLabel = edit.kind === 'insert' ? '新增' : edit.kind === 'delete' ? '删除' : '修改';
  const kindTone = edit.kind === 'replace' ? 'bg-ed-primary-soft text-ed-primary' : edit.kind === 'insert' ? 'bg-ed-success-bg text-ed-success' : 'bg-ed-danger-bg text-ed-danger';
  const before = edit.kind === 'insert' ? '' : (edit.find ?? edit.blockText);
  const after = edit.kind === 'delete' ? '' : edit.replacement;
  const stateTone = state === 'accepted' ? 'text-ed-success' : state === 'rejected' ? 'text-ed-text-faint line-through' : state === 'unresolved' ? 'text-ed-warn' : 'text-ed-text-faint';

  return (
    <div
      className={`edit-card overflow-hidden rounded-[11px] border transition-[border-color,opacity,box-shadow] animate-[rise_0.26s_cubic-bezier(0.2,0.8,0.3,1)_both] ${
        state === 'accepted' ? 'border-[rgba(23,147,107,0.4)] bg-ed-panel opacity-[0.62]' : state === 'rejected' ? 'bg-ed-panel opacity-50' : 'border-ed-border bg-ed-panel hover:border-ed-border-strong'
      } ${state === 'pending' ? 'border-[rgba(123,92,255,0.35)] bg-[rgba(123,92,255,0.035)]' : ''} ${linked ? 'border-ed-accent shadow-[0_0_0_3px_rgba(123,92,255,0.16)]' : ''}`}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
    >
      <Button
        type="button"
        variant="ghost"
        className="edit-head h-auto w-full justify-start gap-1.5 rounded-[11px] px-[11px] py-2 text-left text-[11px] font-normal hover:bg-black/[0.035]"
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`flex-none text-ed-text-faint transition-transform ${open ? 'rotate-90' : ''}`}>›</span>
        <span className={`rounded px-[7px] py-px font-extrabold tracking-wide ${kindTone}`}>{kindLabel}</span>
        <span className="tabular-nums text-ed-text-faint">块 {edit.blockId < 0 ? '开头' : edit.blockId}</span>
        <span className={`ml-auto font-bold ${stateTone}`}>{STATE_LABEL[state]}</span>
      </Button>
      {open && (
        <div className="px-[11px] pb-[11px]">
          <div className="mb-[7px] text-[12.5px] leading-[1.6] text-ed-text">{edit.reason}</div>
          {before && <div className="mb-1 break-words rounded-md bg-ed-diff-del-bg px-2 py-[5px] text-[11.5px] leading-[1.6] text-ed-diff-del-text line-through decoration-ed-diff-del-line">{clip(before)}</div>}
          {after && <div className="mb-1 break-words rounded-md bg-ed-diff-add-bg px-2 py-[5px] text-[11.5px] leading-[1.6] text-ed-diff-add-text">{clip(after)}</div>}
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
}

export function TurnCard({
  turn,
  now,
  onEditAction,
  onEditHover,
  onToggleTrace,
}: {
  turn: TurnData;
  now: number;
  onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
  onEditHover: (proposalId: string, hovering: boolean) => void;
  onToggleTrace: (open: boolean) => void;
}) {
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const traceSummaryParts: string[] = [];
  if (turn.steps > 0) traceSummaryParts.push(`${turn.steps} 步`);
  if (turn.toolCalls > 0) traceSummaryParts.push(`${turn.toolCalls} 次工具调用`);
  if (turn.toolFails > 0) traceSummaryParts.push(`${turn.toolFails} 次失败`);
  const hasTrace = turn.traceRows.length > 0 || turn.thinkingText;

  return (
    <div className="msg agent flex flex-col gap-[9px] animate-[rise_0.26s_cubic-bezier(0.2,0.8,0.3,1)_both]">
      <StatusLine turn={turn} now={now} />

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

      {turn.answer && <div className="answer text-[13.5px] leading-[1.75] text-ed-text [&_p]:mb-2 [&_ul]:mb-2 [&_ul]:pl-5 [&_ol]:mb-2 [&_ol]:pl-5 [&_code]:rounded [&_code]:bg-ed-panel-sunk [&_code]:px-1.5 [&_code]:py-px [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-[#1e2230] [&_pre]:p-2.5 [&_pre]:text-[#e6e8f0]" dangerouslySetInnerHTML={{ __html: md.render(turn.answer) }} />}

      {turn.edits.length > 0 && (
        <div className="edit-list flex flex-col gap-[7px]">
          {turn.edits.map((item) => (
            <EditCard key={item.edit.id} item={item} onAction={(action) => onEditAction(item.edit.id, action)} onHover={(h) => onEditHover(item.edit.id, h)} />
          ))}
        </div>
      )}

      {turn.sources.length > 0 && (
        <details open={sourcesOpen} onToggle={(e) => setSourcesOpen((e.target as HTMLDetailsElement).open)} className="sources text-[11.5px] text-ed-text-secondary">
          <summary className="cursor-pointer font-bold text-ed-text-secondary">参考来源（{turn.sources.length}）</summary>
          {turn.sources.map((s, i) => {
            const metric = typeof s.score === 'number' ? `得分 ${s.score.toFixed(4)}` : typeof s.distance === 'number' ? `距离 ${s.distance.toFixed(4)}` : '—';
            return (
              <div key={i} className="mt-1.5 rounded-lg border border-ed-border bg-ed-panel-soft px-[9px] py-[7px]">
                <div className="mb-[3px] text-[10.5px] text-ed-text-faint">
                  [{i + 1}] {s.source} · 块 {s.chunkIndex} · {metric}
                  {s.stale && <span className="ml-1.5 rounded-full bg-ed-warn-bg px-1.5 py-px font-bold text-ed-warn">来源已更新</span>}
                </div>
                <div className="break-words leading-[1.55]">{clip(s.text, 160)}</div>
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}
