import type { DocBlock } from '@/types/agent';

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

export interface AgentJob {
  id: string;
  projectId: string;
  sessionId: string;
  instruction: string;
  status: JobStatus;
  blocks: DocBlock[];
  presetId: string | null;
  error: string | null;
  steps: number;
  edits: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

const base = (projectId: string): string => `/api/projects/${encodeURIComponent(projectId)}/jobs`;

export async function createJob(
  projectId: string,
  instruction: string,
  blocks: DocBlock[],
  presetId?: string,
): Promise<AgentJob | null> {
  const res = await fetch(base(projectId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instruction, blocks, presetId }),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { job?: AgentJob };
  return data.job ?? null;
}

export async function fetchJobs(projectId: string, limit = 30): Promise<AgentJob[]> {
  const res = await fetch(`${base(projectId)}?limit=${limit}`);
  if (!res.ok) return [];
  const data = (await res.json()) as { jobs?: AgentJob[] };
  return data.jobs ?? [];
}

export async function cancelJob(projectId: string, jobId: string): Promise<boolean> {
  const res = await fetch(`${base(projectId)}/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
  if (!res.ok) return false;
  const data = (await res.json()) as { cancelled?: boolean };
  return Boolean(data.cancelled);
}

/** 还没跑完的任务：列表在这几种状态下才需要继续轮询 */
export function isActive(status: JobStatus): boolean {
  return status === 'queued' || status === 'running';
}
