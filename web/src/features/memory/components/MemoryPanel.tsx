import { useEffect, useState } from 'react';
import { BrainIcon, CircleNotchIcon } from '@phosphor-icons/react';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import type { MemoryRow } from '@/features/memory/api/memories';
import { deleteMemory, fetchMemories } from '@/features/memory/api/memories';
import { confirmDialog } from '@/components/overlays/ConfirmHost';
import { toast } from '@/components/overlays/ToastHost';
import { Button } from '@/components/ui/button';

const KIND_LABEL: Record<string, string> = {
  agent_note: 'Agent 主动记住',
  reject_feedback: '来自一次 Reject',
};

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/**
 * 长期记忆的透明化管理：每条记忆都会被塞进后续每一轮的系统提示词，
 * 用户应该能看到 Agent 到底"记住"了什么、并能删掉记错或过期的条目，
 * 而不是一个只增不减、用户看不见的黑盒。
 */
export function MemoryPanel({ projectId }: { projectId?: string }) {
  const [rows, setRows] = useState<MemoryRow[] | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  useEffect(() => {
    void fetchMemories(projectId).then(setRows);
  }, [projectId]);

  async function remove(id: number): Promise<void> {
    const ok = await confirmDialog({ title: '删除这条记忆？', body: '删除后 Agent 不会再自动想起这条偏好。', okLabel: '删除', danger: true });
    if (!ok) return;
    setDeletingId(id);
    try {
      await deleteMemory(id);
      setRows((prev) => prev?.filter((r) => r.id !== id) ?? null);
      toast('已删除', 'ok');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="ed-scroll flex flex-1 flex-col gap-2 overflow-y-auto p-3.5">
      <p className="text-[11.5px] leading-[1.6] text-ed-text-faint">
        Agent 主动记住的偏好，以及你 Reject 修改时留下的理由，每轮对话都会自动提醒给它，无需重复说明。
        这里列出的就是<b className="font-semibold text-ed-text-secondary">当前项目实际会用到的那些</b>：
        本项目学到的，加上标着「全局」的早期条目。
      </p>
      {rows === null ? (
        <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-6 py-10 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">
          <CircleNotchIcon className="h-5 w-5 animate-spin text-ed-primary" />
          正在加载…
        </div>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-6 py-10 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">
          <span className="grid h-10 w-10 place-items-center rounded-full bg-ed-primary-tint text-ed-primary">
            <BrainIcon className="h-5 w-5" />
          </span>
          还没有记住任何偏好。
        </div>
      ) : (
        <StaggerList className="contents">
        {rows.map((r) => (
          <StaggerItem
            key={r.id}
            className="group flex items-start gap-2 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:bg-ed-panel hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)]"
          >
            <span className="mt-0.5 flex-none text-ed-primary/70 transition-colors group-hover:text-ed-primary">
              <BrainIcon className="h-3.5 w-3.5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-ed-text-faint">
                <span className="rounded-full bg-ed-primary-soft px-1.5 py-px font-bold text-ed-primary">{KIND_LABEL[r.kind] ?? r.kind}</span>
                <span title={new Date(r.createdAt).toLocaleString('zh-CN')}>{formatDate(r.createdAt)}</span>
                {!r.projectId && (
                  <span
                    className="rounded-full bg-ed-panel-sunk px-1.5 py-px font-bold text-ed-text-faint"
                    title="项目隔离上线之前记下的，无从判断该归给谁，所以对所有项目都生效"
                  >
                    全局
                  </span>
                )}
              </div>
              <div className="break-words text-[12.5px] leading-[1.55] text-ed-text">{r.content}</div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="flex-none text-ed-text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:bg-ed-danger-bg hover:text-ed-danger"
              disabled={deletingId === r.id}
              onClick={() => void remove(r.id)}
            >
              {deletingId === r.id ? '删除中…' : '删除'}
            </Button>
          </StaggerItem>
        ))}
        </StaggerList>
      )}
    </div>
  );
}
