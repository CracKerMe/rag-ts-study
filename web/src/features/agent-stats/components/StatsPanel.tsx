import { useCallback, useEffect, useState } from 'react';
import { CheckCircleIcon, CircleNotchIcon, TrayIcon, TrendUpIcon, WarningIcon, XCircleIcon } from '@phosphor-icons/react';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import type { ProposalHistoryItem, ProposalStatsResponse } from '@/types/agent';
import { fetchProposalHistory, fetchProposalStats, fetchTokenUsage, type TokenUsageResponse } from '@/features/agent-stats/api/stats';
import { DiffSnippet } from '@/features/agent/components/DiffSnippet';
import { Button } from '@/components/ui/button';

const STATUS_LABEL: Record<ProposalHistoryItem['status'], string> = { pending: '待审阅', accepted: '已采纳', rejected: '已拒绝' };

function pct(n: number): string {
  return `${Math.round(n * 100)}%`;
}

/** 大数字读起来费劲：1234567 -> 1.2M。统计面板要的是量级感，不是精确到个位 */
function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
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
        <div
          className="h-full rounded-full bg-gradient-to-r from-ed-primary to-ed-accent transition-[width] duration-500 ease-out"
          style={{ width: `${Math.round(ratio * 100)}%` }}
        />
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
  const [usage, setUsage] = useState<TokenUsageResponse | null>(null);
  const [history, setHistory] = useState<ProposalHistoryItem[] | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadStats = useCallback(() => {
    setStatsError(null);
    return fetchProposalStats(projectId)
      .then(setStats)
      .catch((err) => setStatsError(err instanceof Error ? err.message : String(err)));
  }, [projectId]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  // 额度统计单独取：它可能整个是空的（上游网关不返回 usage），不该让它的缺失
  // 连累采纳率那半边也显示不出来
  useEffect(() => {
    void fetchTokenUsage(projectId).then(setUsage).catch(() => setUsage(null));
  }, [projectId]);

  useEffect(() => {
    if (showHistory && history === null) {
      setHistoryLoading(true);
      fetchProposalHistory(projectId)
        .then(setHistory)
        .catch((err) => setStatsError(err instanceof Error ? err.message : String(err)))
        .finally(() => setHistoryLoading(false));
    }
  }, [projectId, showHistory, history]);

  async function retry(): Promise<void> {
    setRetrying(true);
    try {
      await loadStats();
    } finally {
      setRetrying(false);
    }
  }

  if (statsError) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-3.5 text-center">
        <div className="flex w-full flex-col items-center gap-2.5 rounded-lg border border-dashed border-ed-danger/30 bg-ed-danger-bg px-4 py-8 text-ed-danger">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-white/40">
            <WarningIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="text-[12.5px] leading-[1.6]">统计加载失败，{statsError}</div>
          <Button type="button" variant="outline" size="sm" onClick={() => void retry()} disabled={retrying}>
            {retrying ? '重试中…' : '重试'}
          </Button>
        </div>
      </div>
    );
  }

  if (!stats) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-3.5 text-center text-ed-text-faint">
        <CircleNotchIcon className="h-5 w-5 animate-spin" aria-hidden="true" />
        <div className="text-[12.5px]">正在加载统计…</div>
      </div>
    );
  }

  const { overall, byPreset, rejectReasons } = stats;

  return (
    <div className="ed-scroll flex flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
      <StaggerList className="grid grid-cols-2 gap-2">
        {[
          { label: '总提案数', value: overall.total, Icon: TrayIcon, tone: 'text-ed-primary bg-ed-primary-tint' },
          { label: '采纳率', value: pct(overall.acceptanceRate), Icon: TrendUpIcon, tone: 'text-ed-accent bg-ed-primary-tint' },
          { label: '已采纳', value: overall.accepted, Icon: CheckCircleIcon, tone: 'text-ed-success bg-ed-success-bg' },
          { label: '已拒绝', value: overall.rejected, Icon: XCircleIcon, tone: 'text-ed-danger bg-ed-danger-bg' },
        ].map((tile) => (
          <StaggerItem
            key={tile.label}
            className="group flex items-center gap-2.5 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2.5 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:bg-ed-panel hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)]"
          >
            <span className={`grid h-8 w-8 flex-none place-items-center rounded-lg transition-transform duration-200 ease-out group-hover:scale-105 ${tile.tone}`}>
              <tile.Icon className="h-4 w-4" weight="bold" />
            </span>
            <div className="min-w-0">
              <div className="text-[10.5px] text-ed-text-faint">{tile.label}</div>
              <div className="mt-0.5 text-[17px] font-bold tabular-nums text-ed-text">{tile.value}</div>
            </div>
          </StaggerItem>
        ))}
      </StaggerList>

      {usage && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[11.5px] font-bold text-ed-text-secondary">额度消耗</div>
          {usage.overall.calls === 0 ? (
            <p className="rounded-lg border border-dashed border-ed-border bg-ed-panel-soft p-2.5 text-[11.5px] leading-relaxed text-ed-text-faint">
              暂无数据。额度要靠上游返回 <code className="text-[11px]">usage</code> 才统计得到
              （需要网关支持 <code className="text-[11px]">stream_options.include_usage</code>）——
              这里宁可空着，也不显示一个偏低的假数字。
            </p>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-lg border border-ed-border bg-ed-panel-soft p-2.5">
              <div className="flex items-baseline gap-2 text-[11.5px] text-ed-text-secondary">
                <span className="text-[17px] font-bold tabular-nums text-ed-text">
                  {formatTokens(usage.overall.totalTokens)}
                </span>
                <span>tokens · {usage.overall.calls} 次调用</span>
              </div>
              <div className="text-[11px] tabular-nums text-ed-text-faint">
                输入 {formatTokens(usage.overall.promptTokens)} · 输出 {formatTokens(usage.overall.completionTokens)}
              </div>
              {usage.byModel.length > 1 && (
                <div className="mt-1 flex flex-col gap-1 border-t border-ed-border pt-1.5">
                  {usage.byModel.map((m) => (
                    <div key={m.model} className="flex items-center gap-2 text-[11px]">
                      <span className="min-w-0 flex-1 truncate text-ed-text-secondary" title={m.model}>
                        {m.model}
                      </span>
                      <span className="flex-none tabular-nums text-ed-text-faint">
                        {formatTokens(m.totalTokens)} · {m.calls} 次
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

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
        <Button
          type="button"
          variant="link"
          className="h-auto self-start p-0 text-[11.5px] font-bold"
          onClick={() => setShowHistory((v) => !v)}
        >
          {showHistory ? '收起编辑历史' : '查看编辑历史 →'}
        </Button>
        {showHistory && (
          <div className="flex flex-col gap-1.5">
            {historyLoading || history === null ? (
              <div className="flex items-center gap-1.5 text-[12px] text-ed-text-faint">
                <CircleNotchIcon className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                加载中…
              </div>
            ) : history.length === 0 ? (
              <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-4 py-6 text-center text-[12px] text-ed-text-faint">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-ed-panel-sunk">
                  <TrayIcon className="h-4.5 w-4.5" aria-hidden="true" />
                </span>
                还没有提案记录
              </div>
            ) : (
              <StaggerList className="contents">
              {history.map((item) => (
                <StaggerItem
                  key={item.id}
                  className="rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:bg-ed-panel hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)]"
                >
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
                </StaggerItem>
              ))}
              </StaggerList>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
