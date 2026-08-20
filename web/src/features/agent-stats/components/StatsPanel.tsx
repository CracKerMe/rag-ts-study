import { useEffect, useState } from 'react';
import type { ProposalHistoryItem, ProposalStatsResponse } from '@/types/agent';
import { fetchProposalHistory, fetchProposalStats } from '@/features/agent-stats/api/stats';
import { DiffSnippet } from '@/features/agent/components/DiffSnippet';

const STATUS_LABEL: Record<ProposalHistoryItem['status'], string> = { pending: '待审阅', accepted: '已采纳', rejected: '已拒绝' };

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

function Bar({ label, ratio, count }: { label: string; ratio: number; count: number }) {
  return (
    <div className="flex items-center gap-2 text-[11.5px]">
      <span className="w-20 flex-none truncate text-ed-text-secondary" title={label}>
        {label}
      </span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-ed-panel-sunk">
        <div className="h-full rounded-full bg-ed-primary" style={{ width: `${Math.round(ratio * 100)}%` }} />
      </div>
      <span className="w-16 flex-none text-right tabular-nums text-ed-text-faint">
        {pct(ratio)} · {count}
      </span>
    </div>
  );
}

/** Accept/Reject 采纳率统计 + 编辑历史；均只统计正式会话（沙盒预览排除在外，见后端 getProposalStats*） */
export function StatsPanel({ projectId }: { projectId: string }) {
  const [stats, setStats] = useState<ProposalStatsResponse | null>(null);
  const [history, setHistory] = useState<ProposalHistoryItem[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    void fetchProposalStats(projectId).then(setStats);
  }, [projectId]);

  useEffect(() => {
    if (showHistory && history === null) void fetchProposalHistory(projectId).then(setHistory);
  }, [projectId, showHistory, history]);

  if (!stats) {
    return <div className="p-3.5 text-[12.5px] text-ed-text-faint">加载中…</div>;
  }

  const { overall, byPreset, rejectReasons } = stats;

  return (
    <div className="ed-scroll flex flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
      <div className="grid grid-cols-2 gap-2">
        {[
          { label: '总提案数', value: overall.total },
          { label: '采纳率', value: pct(overall.acceptanceRate) },
          { label: '已采纳', value: overall.accepted },
          { label: '已拒绝', value: overall.rejected },
        ].map((tile) => (
          <div key={tile.label} className="rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2">
            <div className="text-[10.5px] text-ed-text-faint">{tile.label}</div>
            <div className="mt-0.5 text-[17px] font-bold tabular-nums text-ed-text">{tile.value}</div>
          </div>
        ))}
      </div>

      {byPreset.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[11.5px] font-bold text-ed-text-secondary">按预设分布</div>
          <div className="flex flex-col gap-1.5 rounded-lg border border-ed-border bg-ed-panel-soft p-2.5">
            {byPreset.map((p) => (
              <Bar key={p.presetId ?? 'none'} label={p.presetName} ratio={p.acceptanceRate} count={p.total} />
            ))}
          </div>
        </div>
      )}

      {rejectReasons.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[11.5px] font-bold text-ed-text-secondary">最近的拒绝理由</div>
          <div className="flex flex-col gap-1.5">
            {rejectReasons.slice(0, 10).map((r, i) => (
              <div key={i} className="rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2 text-[12px] text-ed-text">
                <div className="mb-0.5 text-[10.5px] text-ed-text-faint">{formatDate(r.createdAt)}</div>
                {r.reason}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-col gap-1.5">
        <button
          type="button"
          className="self-start text-[11.5px] font-bold text-ed-primary hover:underline"
          onClick={() => setShowHistory((v) => !v)}
        >
          {showHistory ? '收起编辑历史' : '查看编辑历史 →'}
        </button>
        {showHistory && (
          <div className="flex flex-col gap-1.5">
            {history === null ? (
              <div className="text-[12px] text-ed-text-faint">加载中…</div>
            ) : history.length === 0 ? (
              <div className="text-[12px] text-ed-text-faint">还没有提案记录。</div>
            ) : (
              history.map((item) => (
                <div key={item.id} className="rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2">
                  <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-ed-text-faint">
                    <span>{formatDate(item.createdAt)}</span>
                    <span
                      className={
                        item.status === 'accepted'
                          ? 'font-bold text-ed-success'
                          : item.status === 'rejected'
                            ? 'font-bold text-ed-text-faint line-through'
                            : 'font-bold text-ed-primary'
                      }
                    >
                      {STATUS_LABEL[item.status]}
                    </span>
                  </div>
                  <DiffSnippet edit={item.edit} max={140} />
                  {item.rejectReason && <div className="mt-1 text-[11px] text-ed-text-faint">理由：{item.rejectReason}</div>}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
