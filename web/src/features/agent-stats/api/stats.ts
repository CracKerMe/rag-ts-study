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
