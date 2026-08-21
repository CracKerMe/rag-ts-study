import { CaretDownIcon, GearSixIcon } from '@phosphor-icons/react';
import type { AgentPreset } from '@/types/agent';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

/** AgentRail 头部的预设切换器；presets 为空时（尚未加载）不渲染，避免闪一下空态 */
export function PresetPicker({
  presets,
  activeId,
  onChange,
  onOpenSettings,
}: {
  presets: AgentPreset[];
  activeId: string | null;
  onChange: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const first = presets[0];
  if (!first) return null;
  const active = presets.find((p) => p.id === activeId) ?? first;

  return (
    <div className="flex items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="max-w-[140px] gap-1 text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
            title="切换 Agent 预设"
          >
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{active.name}</span>
            <CaretDownIcon className="h-3.5 w-3.5 flex-none" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-[180px] rounded-lg border border-ed-border bg-ed-panel p-[5px] text-[12.5px] shadow-ed-lg ring-0">
          {presets.map((p) => (
            <DropdownMenuItem
              key={p.id}
              onClick={() => onChange(p.id)}
              className={cn(
                'rounded-md px-[9px] py-1.5 text-[12.5px] font-medium text-ed-text',
                p.id === active.id ? 'bg-ed-primary-soft font-bold text-ed-primary' : '',
              )}
            >
              {p.name}
              {p.isDefault && <span className="ml-1.5 text-[10px] font-semibold text-ed-text-faint">默认</span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
        title="管理 Agent 预设"
        aria-label="管理 Agent 预设"
        onClick={onOpenSettings}
      >
        <GearSixIcon className="h-4 w-4" />
      </Button>
    </div>
  );
}
