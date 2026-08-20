import type { CustomQuickAction } from '@/types/agent';

export interface CustomActionInput {
  label: string;
  prompt: string;
  needsSelection?: boolean;
  sortOrder?: number;
}

export async function fetchCustomActions(projectId: string): Promise<CustomQuickAction[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/custom-actions`);
  if (!res.ok) return [];
  const data = (await res.json()) as { actions?: CustomQuickAction[] };
  return data.actions ?? [];
}

export async function createCustomAction(projectId: string, input: CustomActionInput): Promise<CustomQuickAction | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/custom-actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { action?: CustomQuickAction };
  return data.action ?? null;
}

export async function updateCustomAction(projectId: string, id: string, patch: Partial<CustomActionInput>): Promise<boolean> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/custom-actions/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return res.ok;
}

export async function deleteCustomAction(projectId: string, id: string): Promise<boolean> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/custom-actions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return res.ok;
}
