export interface ProjectRow {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export async function fetchProjects(): Promise<ProjectRow[]> {
  const res = await fetch('/api/projects');
  const data = (await res.json().catch(() => ({}))) as { error?: string; projects?: ProjectRow[] };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.projects ?? [];
}

export async function createProject(name: string): Promise<ProjectRow> {
  const res = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; project?: ProjectRow };
  if (!res.ok || !data.project) throw new Error(data.error || `HTTP ${res.status}`);
  return data.project;
}

export async function deleteProject(projectId: string): Promise<void> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
}
