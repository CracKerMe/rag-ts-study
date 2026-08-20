import { useEffect, useState } from 'react';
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
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'short', day: 'numeric' });
}

/**
 * 长期记忆的透明化管理：每条记忆都会被塞进后续每一轮的系统提示词，
 * 用户应该能看到 Agent 到底"记住"了什么、并能删掉记错或过期的条目，
 * 而不是一个只增不减、用户看不见的黑盒。
 */
export function MemoryPanel() {
  const [rows, setRows] = useState<MemoryRow[] | null>(null);

  useEffect(() => {
    void fetchMemories().then(setRows);
  }, []);

  async function remove(id: number): Promise<void> {
    const ok = await confirmDialog({ title: '删除这条记忆？', body: '删除后 Agent 不会再自动想起这条偏好。', okLabel: '删除', danger: true });
    if (!ok) return;
    await deleteMemory(id);
    setRows((prev) => prev?.filter((r) => r.id !== id) ?? null);
    toast('已删除', 'ok');
  }

  return (
    <div className="ed-scroll flex flex-1 flex-col gap-2 overflow-y-auto p-3.5">
      <p className="text-[11.5px] leading-[1.6] text-ed-text-faint">
        Agent 主动记住的偏好，以及你 Reject 修改时留下的理由——每轮对话都会自动提醒给它，无需重复说明。
      </p>
      {rows === null ? (
        <div className="text-[12.5px] text-ed-text-faint">加载中…</div>
      ) : rows.length === 0 ? (
        <div className="text-[12.5px] text-ed-text-faint">还没有记住任何偏好。</div>
      ) : (
        rows.map((r) => (
          <div key={r.id} className="flex items-start gap-2 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2">
            <div className="min-w-0 flex-1">
              <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-ed-text-faint">
                <span className="rounded-full bg-ed-primary-soft px-1.5 py-px font-bold text-ed-primary">{KIND_LABEL[r.kind] ?? r.kind}</span>
                <span>{formatDate(r.createdAt)}</span>
              </div>
              <div className="break-words text-[12.5px] leading-[1.55] text-ed-text">{r.content}</div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="flex-none text-ed-text-faint hover:bg-ed-danger-bg hover:text-ed-danger"
              onClick={() => void remove(r.id)}
            >
              删除
            </Button>
          </div>
        ))
      )}
    </div>
  );
}
