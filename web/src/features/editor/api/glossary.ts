export interface GlossaryTerm {
  id: string;
  term: string;
  definition: string;
  createdAt: number;
}

export interface GlossaryData {
  styleGuide: string;
  terms: GlossaryTerm[];
}

export async function fetchGlossary(projectId: string): Promise<GlossaryData> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/glossary`);
  const data = (await res.json().catch(() => ({}))) as { error?: string; styleGuide?: string; terms?: GlossaryTerm[] };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return { styleGuide: data.styleGuide ?? '', terms: data.terms ?? [] };
}

export async function saveStyleGuide(projectId: string, content: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/glossary/style`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export async function addGlossaryTerm(projectId: string, term: string, definition: string): Promise<GlossaryTerm> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/glossary/terms`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ term, definition }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; term?: GlossaryTerm };
  if (!res.ok || !data.term) throw new Error(data.error || `HTTP ${res.status}`);
  return data.term;
}

export async function updateGlossaryTerm(projectId: string, id: string, patch: { term?: string; definition?: string }): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/glossary/terms/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}

export async function deleteGlossaryTerm(projectId: string, id: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/glossary/terms/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}
