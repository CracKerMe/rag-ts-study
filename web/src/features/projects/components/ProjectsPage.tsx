import { Link } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { PlusIcon, TrashIcon } from '@phosphor-icons/react';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import type { ProjectRow } from '@/features/projects/api/projects';
import { createProject as createProjectApi, deleteProject as deleteProjectApi, fetchProjects } from '@/features/projects/api/projects';
import { ConfirmHost, confirmDialog, promptDialog } from '@/components/overlays/ConfirmHost';
import { toast, ToastHost } from '@/components/overlays/ToastHost';
import { Button } from '@/components/ui/button';

function formatDate(ms: number): string {
  return new Date(ms).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    document.title = '项目 · Agent Editor';
  }, []);

  async function refresh(): Promise<void> {
    setLoading(true);
    try {
      setProjects(await fetchProjects());
    } catch (err) {
      toast(`加载项目列表失败：${err instanceof Error ? err.message : String(err)}`, 'err');
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function createProject(): Promise<void> {
    if (creating) return;
    const name = await promptDialog({
      title: '新建项目',
      body: '项目内的知识库来源、上传文档与 Agent 对话都只属于这个项目，不会和其他项目混在一起。',
      placeholder: '例如「差旅报销制度」',
      okLabel: '创建',
    });
    if (name === null) return;
    setCreating(true);
    try {
      const project = await createProjectApi(name);
      toast(`已创建「${project.name}」`, 'ok');
      await refresh();
    } catch (err) {
      toast(`创建失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setCreating(false);
    }
  }

  async function removeProject(project: ProjectRow): Promise<void> {
    const ok = await confirmDialog({
      title: '删除这个项目？',
      body: `将彻底删除「<b>${project.name}</b>」及其全部知识库来源、上传文档与 Agent 对话记录，且<b>无法恢复</b>。`,
      okLabel: '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteProjectApi(project.id);
      toast(`已删除「${project.name}」`, 'ok');
      await refresh();
    } catch (err) {
      toast(`删除失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  return (
    <main className="ed-canvas min-h-screen text-ed-text antialiased">
      <div className="mx-auto max-w-[760px] px-5 pb-12 pt-6">
        <header className="flex items-center gap-3 py-2 pb-5">
          <div className="grid h-9 w-9 flex-none place-items-center rounded-lg bg-[image:var(--ed-grad)] text-lg font-bold text-white shadow-[0_4px_14px_rgba(109,91,252,0.35)]">AE</div>
          <div>
            <h1 className="m-0 text-xl font-bold text-ed-text-strong">项目</h1>
            <p className="m-0 text-[13px] text-ed-text-secondary">每个项目拥有独立的编辑器工作区与知识库，互不干扰</p>
          </div>
          <Button
            className="ml-auto h-9 gap-1.5 px-4 text-[13px]"
            disabled={creating}
            onClick={() => void createProject()}
          >
            <PlusIcon className="size-4" />
            新建项目
          </Button>
        </header>

        <StaggerList className="flex flex-col gap-2.5">
          {loading ? (
            <div className="rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-6 py-10 text-center text-[13px] text-ed-text-faint">
              正在加载项目列表…
            </div>
          ) : projects.length === 0 ? (
            <div className="rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-6 py-10 text-center text-[13px] text-ed-text-faint">
              还没有项目，点击右上角「新建项目」开始。
            </div>
          ) : (
            projects.map((p) => (
              <StaggerItem
                key={p.id}
                className="group flex items-center gap-3 rounded-lg border border-ed-border bg-ed-panel px-4 py-3.5 transition-all duration-200 ease-out hover:-translate-y-0.5 hover:border-ed-border-strong hover:shadow-[0_8px_24px_rgba(24,30,60,0.08)]"
              >
                <Link to="/editor/$projectId" params={{ projectId: p.id }} className="min-w-0 flex-1">
                  <div className="overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold text-ed-text transition-colors group-hover:text-ed-primary" title={p.name}>
                    {p.name}
                  </div>
                  <div className="mt-0.5 text-[11px] tabular-nums text-ed-text-faint">最近更新 {formatDate(p.updatedAt)}</div>
                </Link>
                <Button
                  variant="outline"
                  size="sm"
                  asChild
                  className="flex-none text-xs opacity-80 transition-opacity group-hover:opacity-100"
                >
                  <Link to="/editor/$projectId" params={{ projectId: p.id }}>
                    打开
                  </Link>
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="flex-none text-ed-text-faint transition-colors hover:bg-ed-danger-bg hover:text-ed-danger"
                  title="删除项目"
                  aria-label="删除项目"
                  onClick={() => void removeProject(p)}
                >
                  <TrashIcon className="size-3.5" />
                </Button>
              </StaggerItem>
            ))
          )}
        </StaggerList>
      </div>
      <ConfirmHost />
      <ToastHost />
    </main>
  );
}
