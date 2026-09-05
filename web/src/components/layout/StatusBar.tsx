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

export interface SaveIndicatorState {
  state: 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';
  lastSavedAt: number | null;
  error: string | null;
  onSaveNow: () => void;
}

/**
 * 自动保存指示灯。
 *
 * 自动保存最怕的不是慢，是「静悄悄」——用户没有任何依据判断刚写的东西到底进没进服务器。
 * 所以四种状态都给出可见反馈，失败那档还得是能点的：点一下立刻重试。
 */
function SaveIndicator({ save }: { save: SaveIndicatorState }) {
  const time = save.lastSavedAt
    ? new Date(save.lastSavedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : null;

  const view = {
    idle: { dot: 'bg-ed-text-faint', text: time ? `已保存 ${time}` : '尚未改动', tone: '' },
    dirty: { dot: 'bg-ed-text-faint', text: '未保存的更改', tone: '' },
    saving: { dot: 'animate-[pulse_1s_ease-in-out_infinite] bg-ed-primary', text: '保存中…', tone: '' },
    saved: { dot: 'bg-ed-success', text: time ? `已保存 ${time}` : '已保存', tone: '' },
    error: { dot: 'bg-ed-danger', text: '保存失败 · 点此重试', tone: 'text-ed-danger font-semibold' },
    // 冲突和失败要分开说：失败点一下重试就行，冲突点了会弹「覆盖 / 加载对方版本」的选择
    conflict: { dot: 'bg-ed-warn', text: '别处已改动 · 点此处理', tone: 'text-ed-warn font-semibold' },
  }[save.state];

  return (
    <button
      type="button"
      onClick={save.onSaveNow}
      title={save.error ? `保存失败：${save.error}\n点击立即重试` : '正文改动会自动保存；点击立即保存（⌘S）'}
      className={cn('flex items-center gap-1.5 rounded-full px-1.5 py-0.5 transition-colors hover:bg-ed-panel-sunk', view.tone)}
    >
      <span className={cn('h-1.5 w-1.5 flex-none rounded-full transition-colors', view.dot)} />
      {view.text}
    </button>
  );
}

export interface CompletionToggleState {
  enabled: boolean;
  phase: 'idle' | 'waiting' | 'loading' | 'ready';
  useKnowledge: boolean;
  speed: CompletionSpeed;
  projectId: string;
  // 开关的回调与状态放在一起：EditorPane 只做透传，把两半拆开只会让透传层不得不知道细节
  onToggle: () => void;
  onToggleKnowledge: () => void;
  onSpeedChange: (speed: CompletionSpeed) => void;
  lintEnabled: boolean;
  onToggleLint: () => void;
  consistencyEnabled: boolean;
  onToggleConsistency: () => void;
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
  save,
  completion,
  onToggleCompletion,
  onToggleCompletionKnowledge,
  onCompletionSpeedChange,
  onToggleLint,
  onToggleConsistency,
}: {
  blocks: number;
  words: number;
  format: string;
  chunks: number;
  save: SaveIndicatorState;
  completion: CompletionToggleState;
  onToggleCompletion: () => void;
  onToggleCompletionKnowledge: () => void;
  onCompletionSpeedChange: (speed: CompletionSpeed) => void;
  onToggleLint: () => void;
  onToggleConsistency: () => void;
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
            <DropdownMenuCheckboxItem checked={completion.consistencyEnabled} onCheckedChange={onToggleConsistency}>
              一致性巡检（比对知识库口径与术语表，会多一次检索）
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

      <SaveIndicator save={save} />
    </div>
  );
}
