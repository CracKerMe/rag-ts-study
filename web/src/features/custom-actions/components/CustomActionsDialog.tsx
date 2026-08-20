import { useState } from 'react';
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
    const result = await deleteCustomAction(projectId, action.id);
    if (!result) {
      toast('删除失败', 'err');
      return;
    }
    toast('已删除', 'ok');
    onChanged();
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="w-[min(480px,92vw)] max-w-[min(480px,92vw)] gap-0 overflow-hidden rounded-2xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg">
        <DialogHeader className="border-b border-ed-border px-4 py-3.5">
          <DialogTitle className="text-[14px] font-bold text-ed-text">自定义选区指令</DialogTitle>
        </DialogHeader>
        <div className="ed-scroll flex max-h-[70vh] flex-col gap-3.5 overflow-y-auto p-4">
          <div className="flex flex-col gap-2">
            {actions.length === 0 ? (
              <div className="text-[12px] text-ed-text-faint">还没有自定义指令。</div>
            ) : (
              actions.map((a) => (
                <div key={a.id} className="flex items-start gap-2 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-semibold text-ed-text">{a.label}</div>
                    <div className="mt-0.5 line-clamp-2 text-[11.5px] text-ed-text-faint">{a.prompt}</div>
                  </div>
                  <Button type="button" variant="ghost" size="xs" className="flex-none text-ed-text-faint hover:bg-ed-danger-bg hover:text-ed-danger" onClick={() => void remove(a)}>
                    删除
                  </Button>
                </div>
              ))
            )}
          </div>

          <div className="flex flex-col gap-2 border-t border-ed-border pt-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-action-label">名称</Label>
              <Input id="custom-action-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="例如：转成客服口吻" />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="custom-action-prompt">指令内容</Label>
              <Textarea id="custom-action-prompt" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="发送给 Agent 的完整指令，会自动带上当前选区内容" />
            </div>
            <Button type="button" onClick={() => void add()} disabled={saving} className="self-end">
              + 添加
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
