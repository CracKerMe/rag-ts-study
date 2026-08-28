import { FlaskIcon, SparkleIcon } from '@phosphor-icons/react';
import type { AgentMode, AgentPreset } from '@/types/agent';
import { PresetPicker } from '@/features/agent-presets/components/PresetPicker';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export type RailTab = 'chat' | 'sources' | 'memory' | 'stats';

const TAB_LABEL: Record<RailTab, string> = { chat: '对话', sources: '来源', memory: '记忆', stats: '统计' };

export function RailHeader({
  tab,
  onTabChange,
  onSourcesChange,
  presets,
  activePresetId,
  onPresetChange,
  onOpenPresetSettings,
  onOpenSandbox,
  hasMessages,
  onBeforeClear,
  onClear,
  mode,
  onModeChange,
}: {
  tab: RailTab;
  onTabChange: (tab: RailTab) => void;
  onSourcesChange: () => void;
  presets: AgentPreset[];
  activePresetId: string | null;
  onPresetChange: (id: string) => void;
  onOpenPresetSettings: () => void;
  onOpenSandbox: () => void;
  hasMessages: boolean;
  onBeforeClear: () => Promise<boolean>;
  onClear: () => void;
  mode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
}) {
  return (
    <>
      <div className="rail-head flex flex-none items-center gap-2.5 border-b border-ed-border px-3.5 py-3 overflow-x-auto">
        <div className="flex items-center gap-1.5 text-[13.5px] font-bold">
          <SparkleIcon className="h-3.5 w-3.5 text-ed-accent" aria-hidden="true" /> Agent
        </div>
        <PresetPicker presets={presets} activeId={activePresetId} onChange={onPresetChange} onOpenSettings={onOpenPresetSettings} />
        <div className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
          title="独立预览模式（不影响正式文档）"
          aria-label="独立预览模式"
          onClick={onOpenSandbox}
        >
          <FlaskIcon className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
          title="清空会话"
          onClick={() => void (async () => {
            if (hasMessages && !(await onBeforeClear())) return;
            onClear();
          })()}
        >
          清空
        </Button>
        <div role="tablist" className="inline-flex gap-0.5">
          {(['chat', 'sources', 'memory', 'stats'] as const).map((t) => (
            <Button
              key={t}
              type="button"
              variant="ghost"
              role="tab"
              aria-selected={tab === t}
              size="sm"
              className={cn(
                'relative font-semibold after:absolute after:bottom-0 after:left-2.5 after:right-2.5 after:h-0.5 after:rounded-full after:bg-transparent',
                tab === t
                  ? 'text-ed-primary hover:text-ed-primary after:bg-ed-primary'
                  : 'text-ed-text-secondary hover:bg-ed-panel-sunk hover:text-ed-text',
              )}
              onClick={() => {
                onTabChange(t);
                if (t === 'sources') onSourcesChange();
              }}
            >
              {TAB_LABEL[t]}
            </Button>
          ))}
        </div>
      </div>

      {tab === 'chat' && (
        <div className="rail-subhead flex flex-none px-3.5 pt-2.5">
          <div className="seg inline-flex gap-0.5 rounded-[9px] border border-ed-border-soft bg-ed-panel-sunk p-[3px]">
            {(['agent', 'ask'] as const).map((m) => (
              <Button
                key={m}
                type="button"
                variant="ghost"
                size="sm"
                className={cn(
                  'rounded-md px-[11px] font-bold',
                  mode === m
                    ? 'bg-ed-panel text-ed-primary shadow-[0_1px_3px_rgba(20,24,45,0.12),0_1px_2px_rgba(91,84,214,0.14)] hover:bg-ed-panel hover:text-ed-primary'
                    : 'text-ed-text-secondary hover:bg-transparent hover:text-ed-text-secondary',
                )}
                onClick={() => onModeChange(m)}
              >
                {m === 'agent' ? '改写' : '问答'}
              </Button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
