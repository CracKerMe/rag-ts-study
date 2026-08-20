import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { fetchProjects } from '@/features/projects/api/projects';
import { toast } from '@/components/overlays/ToastHost';

/**
 * 校验项目存在并取回项目名。项目已被删除时提示并退回列表页 ——
 * 让用户对着一个空壳工作区编辑半天，比直接退回去糟得多。
 *
 * 网络失败不算「不存在」：那种情况只是标题栏暂时没有项目名，不该把人踢走。
 */
export function useProject(projectId: string): string {
  const navigate = useNavigate();
  const [name, setName] = useState('');

  useEffect(() => {
    let cancelled = false;
    setName('');
    void (async () => {
      let projects;
      try {
        projects = await fetchProjects();
      } catch {
        return; /* 见上：网络失败不判定项目不存在 */
      }
      if (cancelled) return;
      const project = projects.find((p) => p.id === projectId);
      if (!project) {
        toast('这个项目不存在或已被删除', 'err');
        void navigate({ to: '/projects' });
        return;
      }
      setName(project.name);
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, navigate]);

  return name;
}
