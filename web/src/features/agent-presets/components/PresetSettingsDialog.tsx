import { useEffect, useState } from 'react';
import { PlusIcon, SparkleIcon } from '@phosphor-icons/react';
import { StaggerItem, StaggerList } from '@/components/motion/StaggerList';
import type { AgentPreset, AgentToolMeta } from '@/types/agent';
import { createPreset, deletePreset, fetchToolCatalog, updatePreset, type PresetInput } from '@/features/agent-presets/api/presets';
import { confirmDialog } from '@/components/overlays/ConfirmHost';
import { toast } from '@/components/overlays/ToastHost';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

function emptyDraft(): PresetInput {
  return { name: '', systemPrompt: '', tools: null, model: '', temperature: null, maxTokens: null };
}

/**
 * Agent 预设的管理面板：列表 + 编辑表单在同一个 Dialog 里（对齐 CommandPalette 用的 Dialog 样式），
 * 而不是拆成「列表页/详情页」两级——预设数量通常很少，单屏够用。
 */
export function PresetSettingsDialog({
  open,
  projectId,
  presets,
  onClose,
  onChanged,
}: {
  open: boolean;
  projectId: string;
  presets: AgentPreset[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [catalog, setCatalog] = useState<AgentToolMeta[]>([]);
  const [editingId, setEditingId] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<PresetInput>(emptyDraft());
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    if (open) void fetchToolCatalog().then(setCatalog);
  }, [open]);

  useEffect(() => {
    if (!open) {
      setEditingId(null);
      setDraft(emptyDraft());
    }
  }, [open]);

  function startEdit(preset: AgentPreset): void {
    setEditingId(preset.id);
    setDraft({
      name: preset.name,
      systemPrompt: preset.systemPrompt ?? '',
      tools: preset.tools,
      model: preset.model ?? '',
      temperature: preset.temperature,
      maxTokens: preset.maxTokens,
    });
  }

  function startCreate(): void {
    setEditingId('new');
    setDraft(emptyDraft());
  }

  async function save(): Promise<void> {
    const name = draft.name.trim();
    if (!name) {
      toast('请填写预设名称', 'err');
      return;
    }
    setSaving(true);
    try {
      const payload: PresetInput = {
        name,
        systemPrompt: draft.systemPrompt?.trim() || null,
        tools: draft.tools,
        model: draft.model?.trim() || null,
        temperature: draft.temperature,
        maxTokens: draft.maxTokens,
      };
      const result = editingId === 'new' ? await createPreset(projectId, payload) : await updatePreset(projectId, editingId!, payload);
      if (!result) {
        toast('保存失败', 'err');
        return;
      }
      toast('已保存', 'ok');
      setEditingId(null);
      onChanged();
    } finally {
      setSaving(false);
    }
  }

  async function remove(preset: AgentPreset): Promise<void> {
    const ok = await confirmDialog({ title: `删除预设「${preset.name}」？`, body: '删除后无法恢复，历史提案里的记录仍会保留预设名称。', okLabel: '删除', danger: true });
    if (!ok) return;
    setDeletingId(preset.id);
    try {
      const result = await deletePreset(projectId, preset.id);
      if (!result.ok) {
        toast(result.error || '删除失败', 'err');
        return;
      }
      toast('已删除', 'ok');
      onChanged();
    } finally {
      setDeletingId(null);
    }
  }

  function toggleTool(name: string, checked: boolean): void {
    setDraft((d) => {
      const current = d.tools ?? catalog.map((t) => t.name);
      const next = checked ? [...new Set([...current, name])] : current.filter((n) => n !== name);
      return { ...d, tools: next.length === catalog.length ? null : next };
    });
  }

  const isToolEnabled = (name: string): boolean => !draft.tools || draft.tools.includes(name);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="w-[min(560px,92vw)] max-w-[min(560px,92vw)] gap-0 overflow-hidden rounded-xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg">
        <DialogHeader className="border-b border-ed-border px-4 py-3.5">
          <DialogTitle className="text-[14px] font-bold text-ed-text">Agent 预设</DialogTitle>
        </DialogHeader>

        <div className="ed-scroll max-h-[70vh] overflow-y-auto p-4">
          {editingId === null ? (
            <StaggerList className="flex flex-col gap-2">
              {presets.map((p) => (
                <StaggerItem
                  key={p.id}
                  className="group flex items-center gap-2.5 rounded-lg border border-ed-border bg-ed-panel-soft px-3 py-2.5 transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:bg-ed-panel hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)]"
                >
                  <span className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-ed-primary-tint text-ed-primary transition-transform duration-200 ease-out group-hover:scale-105">
                    <SparkleIcon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[13px] font-semibold text-ed-text">
                      {p.name}
                      {p.isDefault && <span className="rounded-full bg-ed-primary-soft px-1.5 py-px text-[10px] font-bold text-ed-primary">默认</span>}
                    </div>
                    <div className="mt-0.5 text-[11px] text-ed-text-faint">
                      {p.model || '默认模型'} · {p.tools ? `${p.tools.length} 个工具` : '全部工具'}
                      {p.systemPrompt ? ' · 自定义提示词' : ''}
                    </div>
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={() => startEdit(p)} disabled={deletingId === p.id}>
                    编辑
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-ed-text-faint opacity-0 transition-opacity group-hover:opacity-100 hover:bg-ed-danger-bg hover:text-ed-danger"
                    onClick={() => void remove(p)}
                    disabled={deletingId === p.id}
                  >
                    {deletingId === p.id ? '删除中…' : '删除'}
                  </Button>
                </StaggerItem>
              ))}
              <Button type="button" variant="outline" className="mt-1 gap-1.5" onClick={startCreate}>
                <PlusIcon className="size-4" />
                新建预设
              </Button>
            </StaggerList>
          ) : (
            <div className="flex flex-col gap-3.5">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="preset-name">名称</Label>
                <Input id="preset-name" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} placeholder="例如：正式改写 / 简体口语化" />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="preset-prompt">系统提示词</Label>
                <Textarea
                  id="preset-prompt"
                  rows={5}
                  value={draft.systemPrompt ?? ''}
                  onChange={(e) => setDraft((d) => ({ ...d, systemPrompt: e.target.value }))}
                  placeholder="留空则使用内置默认人设与规则"
                  className="text-[12.5px]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label>可用工具</Label>
                <div className="flex flex-col gap-1.5 rounded-lg border border-ed-border bg-ed-panel-soft p-2.5">
                  {catalog.map((tool) => (
                    <label key={tool.name} className="flex cursor-pointer items-center gap-2 text-[12.5px] text-ed-text">
                      <Checkbox checked={isToolEnabled(tool.name)} onCheckedChange={(v) => toggleTool(tool.name, v === true)} />
                      <span className="font-medium">{tool.label}</span>
                      <span className="text-ed-text-faint">{tool.description}</span>
                      {tool.mutating && <span className="ml-auto rounded-full bg-ed-warn-bg px-1.5 py-px text-[10px] font-bold text-ed-warn">改文档</span>}
                    </label>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="preset-model">模型</Label>
                  <Input id="preset-model" value={draft.model ?? ''} onChange={(e) => setDraft((d) => ({ ...d, model: e.target.value }))} placeholder="留空用全局默认" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="preset-max-tokens">最大 token 数</Label>
                  <Input
                    id="preset-max-tokens"
                    type="number"
                    value={draft.maxTokens ?? ''}
                    onChange={(e) => setDraft((d) => ({ ...d, maxTokens: e.target.value === '' ? null : Number(e.target.value) }))}
                    placeholder="留空用全局默认"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="preset-temperature">温度：{draft.temperature ?? '默认'}</Label>
                <input
                  id="preset-temperature"
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={draft.temperature ?? 1}
                  onChange={(e) => setDraft((d) => ({ ...d, temperature: Number(e.target.value) }))}
                  className="w-full accent-ed-primary"
                />
              </div>

              <div className="mt-1 flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setEditingId(null)} disabled={saving}>
                  取消
                </Button>
                <Button type="button" onClick={() => void save()} disabled={saving}>
                  {saving ? '保存中…' : '保存'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
