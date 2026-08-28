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
