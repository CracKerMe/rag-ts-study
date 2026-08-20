import type { AgentPreset, AgentToolMeta } from '@/types/agent';

export interface PresetInput {
  name: string;
  systemPrompt?: string | null;
  tools?: string[] | null;
  model?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
}

export async function fetchPresets(projectId: string): Promise<AgentPreset[]> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/agent-presets`);
  if (!res.ok) return [];
  const data = (await res.json()) as { presets?: AgentPreset[] };
  return data.presets ?? [];
}

export async function createPreset(projectId: string, input: PresetInput): Promise<AgentPreset | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/agent-presets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { preset?: AgentPreset };
  return data.preset ?? null;
}

export async function updatePreset(projectId: string, id: string, patch: Partial<PresetInput>): Promise<AgentPreset | null> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/agent-presets/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { preset?: AgentPreset };
  return data.preset ?? null;
}

export async function deletePreset(projectId: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/agent-presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (res.ok) return { ok: true };
  const info = (await res.json().catch(() => ({}))) as { error?: string };
  return { ok: false, error: info.error };
}

export async function fetchToolCatalog(): Promise<AgentToolMeta[]> {
  const res = await fetch('/api/agent-tools/catalog');
  if (!res.ok) return [];
  const data = (await res.json()) as { tools?: AgentToolMeta[] };
  return data.tools ?? [];
}
