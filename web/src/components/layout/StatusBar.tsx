import { useState } from 'react';
import { GearSixIcon } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { fetchCompletionStats, type CompletionStats } from '@/features/editor/api/completion';
import type { CompletionSpeed } from '@/features/editor/hooks/useInlineCompletion';
import { cn } from '@/lib/utils';

export interface CompletionToggleState {
  enabled: boolean;
  phase: 'idle' | 'waiting' | 'loading' | 'ready';
  useKnowledge: boolean;
  speed: CompletionSpeed;
  projectId: string;
  lintEnabled: boolean;
}

const SPEED_LABEL: Record<CompletionSpeed, string> = { fast: '快（0.6s）', normal: '适中（1.2s）', slow: '慢（2.2s）' };

function formatRate(stats: CompletionStats | null): string {
  if (!stats || stats.shown === 0) return '暂无数据';
  return `${Math.round(stats.acceptanceRate * 100)}%（${stats.accepted}/${stats.shown}）`;
}

export function StatusBar({
  blocks,
  words,
  format,
  chunks,
  completion,
  onToggleCompletion,
  onToggleCompletionKnowledge,
  onCompletionSpeedChange,
  onToggleLint,
}: {
  blocks: number;
  words: number;
  format: string;
  chunks: number;
  completion: CompletionToggleState;
  onToggleCompletion: () => void;
  onToggleCompletionKnowledge: () => void;
  onCompletionSpeedChange: (speed: CompletionSpeed) => void;
  onToggleLint: () => void;
}) {
  const [stats, setStats] = useState<CompletionStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  const dotClass =
    completion.phase === 'loading' || completion.phase === 'waiting'
      ? 'animate-[pulse_1s_ease-in-out_infinite] bg-ed-text-faint'
      : completion.phase === 'ready'
        ? 'bg-ed-success'
        : completion.enabled
          ? 'bg-ed-primary'
          : 'bg-ed-text-faint';

  function loadStats(): void {
    if (!completion.projectId || statsLoading) return;
    setStatsLoading(true);
    void fetchCompletionStats(completion.projectId)
      .then(setStats)
      .finally(() => setStatsLoading(false));
  }

  return (
    <div className="statusbar flex flex-none items-center gap-4 border-t border-ed-border bg-ed-panel-soft px-4 py-2 text-xs tracking-wide text-ed-text-secondary">
      <span><b className="font-semibold text-ed-text">{blocks}</b> 块</span>
      <span><b className="font-semibold text-ed-text">{words}</b> 字</span>
      <span>格式 <b className="font-semibold text-ed-text">{format || '—'}</b></span>
      <span>已入库 <b className="font-semibold text-ed-text">{chunks}</b> 块</span>

      <div className="flex items-center overflow-hidden rounded-full border border-ed-border">
        <Button
          type="button"
          variant="outline"
          size="xs"
          className={cn(
            'gap-1.5 rounded-none border-none px-[9px] py-0.5 font-semibold text-ed-text-secondary hover:bg-ed-panel-sunk',
            completion.enabled ? 'bg-ed-primary-soft text-ed-primary' : 'bg-ed-panel',
          )}
          aria-pressed={completion.enabled}
          title="光标在段落末尾停住时自动续写一小段，Tab 采纳；⌥\\ 手动触发，⌥] 换一个"
          onClick={onToggleCompletion}
        >
          <span className={cn('h-1.5 w-1.5 flex-none rounded-full transition-colors', dotClass)} />
          自动续写
        </Button>
        <DropdownMenu onOpenChange={(open) => open && loadStats()}>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="rounded-none border-none border-l border-ed-border px-1.5 py-0.5 text-ed-text-secondary hover:bg-ed-panel-sunk"
              title="续写设置"
            >
              <GearSixIcon size={13} weight="bold" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>续写设置</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={completion.useKnowledge} onCheckedChange={onToggleCompletionKnowledge}>
              续写时检索知识库
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem checked={completion.lintEnabled} onCheckedChange={onToggleLint}>
              后台校对（停手后自动检查当前段落）
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>触发灵敏度</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={completion.speed} onValueChange={(v) => onCompletionSpeedChange(v as CompletionSpeed)}>
              {(Object.keys(SPEED_LABEL) as CompletionSpeed[]).map((speed) => (
                <DropdownMenuRadioItem key={speed} value={speed}>
                  {SPEED_LABEL[speed]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <div className="px-2 py-1.5 text-[11.5px] text-ed-text-secondary">
              近 30 天采纳率：<b className="text-ed-text">{statsLoading ? '加载中…' : formatRate(stats)}</b>
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <span className="flex-1" />
    </div>
  );
}
