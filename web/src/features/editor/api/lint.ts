export interface LintIssue {
  quote: string;
  message: string;
  severity: 'suggestion' | 'warning';
}

export async function requestLint(
  input: { text: string; heading?: string; projectId?: string },
  signal: AbortSignal,
): Promise<LintIssue[]> {
  const res = await fetch('/lint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json().catch(() => ({}))) as { issues?: LintIssue[] };
  return data.issues ?? [];
}

export type ConsistencyKind = 'conflict' | 'glossary' | 'contradiction';

export interface ConsistencyIssue {
  quote: string;
  message: string;
  kind: ConsistencyKind;
  /** 与之冲突的知识库来源（仅 conflict） */
  source?: { docId: string; filename: string; chunkIndex: number; snippet: string };
}

/**
 * 一致性巡检：比 /lint 多一次知识库检索，因此是独立端点、独立开关。
 * 与 requestLint 同样由调用方传 signal——用户继续打字时这次结果就作废了。
 */
export async function requestConsistency(
  input: { text: string; heading?: string; projectId: string; enabledSources?: string[] },
  signal: AbortSignal,
): Promise<ConsistencyIssue[]> {
  const res = await fetch('/consistency', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json().catch(() => ({}))) as { issues?: ConsistencyIssue[] };
  return data.issues ?? [];
}
