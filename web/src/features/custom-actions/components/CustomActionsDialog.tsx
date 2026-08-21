import { useState } from 'react';
import { PlusIcon, SparkleIcon } from '@phosphor-icons/react';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import type { CustomQuickAction } from '@/types/agent';
import { createCustomAction, deleteCustomAction } from '@/features/custom-actions/api/custom-actions';
import { confirmDialog } from '@/components/overlays/ConfirmHost';
import { toast } from '@/components/overlays/ToastHost';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

/** 项目级自定义选区快捷指令的管理面板：对齐 PresetSettingsDialog 的列表+表单单屏布局 */
export function CustomActionsDialog({
  open,
  projectId,
  actions,
  onClose,
  onChanged,
}: {
  open: boolean;
  projectId: string;
  actions: CustomQuickAction[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [label, setLabel] = useState('');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function add(): Promise<void> {
    if (!label.trim() || !prompt.trim()) {
      toast('请填写名称和指令内容', 'err');
      return;
    }
    setSaving(true);
    try {
      const result = await createCustomAction(projectId, { label: label.trim(), prompt: prompt.trim() });
      if (!result) {
        toast('保存失败', 'err');
        return;
      }
      setLabel('');
      setPrompt('');
      toast('已添加', 'ok');
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  async function remove(action: CustomQuickAction): Promise<void> {
    const ok = await confirmDialog({ title: `删除指令「${action.label}」？`, body: '删除后将不再出现在选区气泡与命令面板中。', okLabel: '删除', danger: true });
    if (!ok) return;
    setDeletingId(action.id);
    try {
      const result = await deleteCustomAction(projectId, action.id);
      if (!result) {
        toast('删除失败', 'err');
        return;
      }
      toast('已删除', 'ok');
      onChanged();
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="w-[min(480px,92vw)] max-w-[min(480px,92vw)] gap-0 overflow-hidden rounded-xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg">
        <DialogHeader className="border-b border-ed-border px-4 py-3.5">
          <DialogTitle className="text-[14px] font-bold text-ed-text">自定义选区指令</DialogTitle>
        </DialogHeader>
        <div className="ed-scroll flex max-h-[70vh] flex-col gap-3.5 overflow-y-auto p-4">
          <StaggerList className="flex flex-col gap-2">
            {actions.length === 0 ? (
              <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-4 py-7 text-center text-[12px] text-ed-text-faint">
                <span className="grid h-9 w-9 place-items-center rounded-full bg-ed-primary-tint text-ed-primary">
                  <SparkleIcon className="h-4.5 w-4.5" />
                </span>
                还没有自定义指令。
              </div>
            ) : (
              actions.map((a) => (
                <StaggerItem
                  key={a.id}
                  className="group flex items-start gap-2.5 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2.5 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:bg-ed-panel hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)]"
                >
                  <span className="mt-0.5 grid h-7 w-7 flex-none place-items-center rounded-md bg-ed-primary-tint text-ed-primary transition-transform duration-200 ease-out group-hover:scale-105">
                    <SparkleIcon className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold text-ed-text">{a.label}</div>
                    <div className="mt-0.5 line-clamp-2 text-[11.5px] text-ed-text-faint">{a.prompt}</div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="flex-none text-ed-text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:bg-ed-danger-bg hover:text-ed-danger"
                    disabled={deletingId === a.id}
                    onClick={() => void remove(a)}
                  >
                    {deletingId === a.id ? '删除中…' : '删除'}
                  </Button>
                </StaggerItem>
              ))
            )}
          </StaggerList>

          <div className="flex flex-col gap-2 border-t border-ed-border pt-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-action-label">名称</Label>
              <Input id="custom-action-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：转成客服口吻" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-action-prompt">指令内容</Label>
              <Textarea id="custom-action-prompt" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="发送给 Agent 的完整指令，会自动带上当前选区内容" />
            </div>
            <Button type="button" onClick={() => void add()} disabled={saving} className="gap-1.5 self-end">
              <PlusIcon className="size-4" />
              {saving ? '添加中…' : '添加'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
