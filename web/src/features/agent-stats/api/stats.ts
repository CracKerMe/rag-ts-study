import type { ProposalHistoryItem, ProposalStatsResponse } from '@/types/agent';

export async function fetchProposalStats(projectId: string, since?: string): Promise<ProposalStatsResponse | null> {
  const qs = since ? `?since=${encodeURIComponent(since)}` : '';
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/stats/proposals${qs}`);
  if (!res.ok) return null;
  const data = (await res.json()) as { overall?: ProposalStatsResponse['overall']; byPreset?: ProposalStatsResponse['byPreset']; byDay?: ProposalStatsResponse['byDay']; rejectReasons?: ProposalStatsResponse['rejectReasons'] };
  if (!data.overall) return null;
  return { overall: data.overall, byPreset: data.byPreset ?? [], byDay: data.byDay ?? [], rejectReasons: data.rejectReasons ?? [] };
}

export async function fetchProposalHistory(projectId: string, limit = 50): Promise<ProposalHistoryItem[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/proposals?limit=${limit}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { proposals?: ProposalHistoryItem[] };
  return data.proposals ?? [];
}

export interface TokenUsageStats {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface TokenUsageResponse {
  overall: TokenUsageStats;
  byModel: Array<TokenUsageStats & { model: string }>;
  byDay: Array<TokenUsageStats & { day: string }>;
}

/**
 * 额度统计。上游网关不返回 usage（需要 stream_options.include_usage 支持）时
 * overall.calls 会是 0——面板据此显示"暂无数据"，而不是把 0 当成"没花钱"。
 */
export async function fetchTokenUsage(projectId: string): Promise<TokenUsageResponse | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/stats/tokens`);
  if (!res.ok) return null;
  const data = (await res.json()) as Partial<TokenUsageResponse>;
  if (!data.overall) return null;
  return { overall: data.overall, byModel: data.byModel ?? [], byDay: data.byDay ?? [] };
}
