import { FlaskIcon, QueueIcon, SparkleIcon, TrashIcon } from '@phosphor-icons/react';
import type { AgentMode, AgentPreset, SessionSummary } from '@/types/agent';
import { PresetPicker } from '@/features/agent-presets/components/PresetPicker';
import { SessionPicker } from '@/features/agent/components/SessionPicker';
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
  onOpenJobs,
  hasMessages,
  onBeforeClear,
  onClear,
  mode,
  onModeChange,
  projectId,
  sessionId,
  busy,
  onSwitchSession,
  onNewSession,
  onDeleteSession,
}: {
  tab: RailTab;
  onTabChange: (tab: RailTab) => void;
  onSourcesChange: () => void;
  presets: AgentPreset[];
  activePresetId: string | null;
  onPresetChange: (id: string) => void;
  onOpenPresetSettings: () => void;
  onOpenSandbox: () => void;
  onOpenJobs: () => void;
  hasMessages: boolean;
  onBeforeClear: () => Promise<boolean>;
  onClear: () => void;
  mode: AgentMode;
  onModeChange: (mode: AgentMode) => void;
  projectId: string;
  sessionId: string | null;
  busy: boolean;
  onSwitchSession: (id: string) => void;
  onNewSession: () => void;
  onDeleteSession: (session: SessionSummary) => void;
}) {
  return (
    <>
      <div className="rail-head flex flex-none flex-col border-b border-ed-border">
        <div className="flex items-center gap-2 px-3.5 pt-3 pb-2">
          <div className="flex items-center gap-1.5 text-[13.5px] font-bold text-ed-text-strong">
            <SparkleIcon className="h-3.5 w-3.5 text-ed-accent" aria-hidden="true" /> Agent
          </div>
          <PresetPicker presets={presets} activeId={activePresetId} onChange={onPresetChange} onOpenSettings={onOpenPresetSettings} />
          <div className="flex-1" />
          <div className="flex items-center gap-0.5">
            <SessionPicker
              projectId={projectId}
              currentId={sessionId}
              disabled={busy}
              onSwitch={onSwitchSession}
              onNew={onNewSession}
              onDelete={onDeleteSession}
            />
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
              size="icon-sm"
              className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
              title="后台任务（关掉页面也继续跑）"
              aria-label="后台任务"
              onClick={onOpenJobs}
            >
              <QueueIcon className="h-4 w-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-ed-text-secondary hover:bg-ed-danger-bg hover:text-ed-danger"
              title="清空会话"
              aria-label="清空会话"
              onClick={() => void (async () => {
                if (hasMessages && !(await onBeforeClear())) return;
                onClear();
              })()}
            >
              <TrashIcon className="h-4 w-4" />
            </Button>
          </div>
        </div>
        <div role="tablist" className="flex items-stretch gap-0.5 px-2">
          {(['chat', 'sources', 'memory', 'stats'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={cn(
                'relative flex-1 rounded-t-md px-2 pb-2.5 pt-1.5 text-[12px] font-semibold transition-colors',
                'after:absolute after:bottom-0 after:left-2 after:right-2 after:h-0.5 after:rounded-full after:content-[""]',
                tab === t
                  ? 'text-ed-primary after:bg-ed-primary'
                  : 'text-ed-text-secondary after:bg-transparent hover:bg-ed-panel-sunk hover:text-ed-text',
              )}
              onClick={() => {
                onTabChange(t);
                if (t === 'sources') onSourcesChange();
              }}
            >
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
      </div>

      {tab === 'chat' && (
        <div className="rail-subhead flex flex-none px-3.5 pt-2.5">
          <div className="seg flex w-full gap-0.5 rounded-[9px] border border-ed-border-soft bg-ed-panel-sunk p-[3px]">
            {(['agent', 'ask'] as const).map((m) => (
              <Button
                key={m}
                type="button"
                variant="ghost"
                size="sm"
                className={cn(
                  'flex-1 rounded-md px-[11px] font-bold',
                  mode === m
                    ? 'bg-ed-panel text-ed-primary shadow-[0_1px_3px_rgba(20,24,45,0.12),0_1px_2px_rgba(91,84,214,0.14)] hover:bg-ed-panel hover:text-ed-primary'
                    : 'text-ed-text-secondary hover:bg-transparent hover:text-ed-text-secondary',
                )}
                onClick={() => onModeChange(m)}
              >
                {m === 'agent' ? '修改文档' : '询问 Agent'}
              </Button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
