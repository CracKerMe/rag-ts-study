import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface CompletionToggleState {
  enabled: boolean;
  phase: 'idle' | 'waiting' | 'loading' | 'ready';
}

export function StatusBar({
  blocks,
  words,
  format,
  chunks,
  completion,
  onToggleCompletion,
}: {
  blocks: number;
  words: number;
  format: string;
  chunks: number;
  completion: CompletionToggleState;
  onToggleCompletion: () => void;
}) {
  const dotClass =
    completion.phase === 'loading' || completion.phase === 'waiting'
      ? 'animate-[pulse_1s_ease-in-out_infinite] bg-ed-text-faint'
      : completion.phase === 'ready'
        ? 'bg-ed-success'
        : completion.enabled
          ? 'bg-ed-primary'
          : 'bg-ed-text-faint';

  return (
    <div className="statusbar flex flex-none items-center gap-4 border-t border-ed-border bg-ed-panel-soft px-4 py-2 text-xs tracking-wide text-ed-text-secondary">
      <span><b className="font-semibold text-ed-text">{blocks}</b> 块</span>
      <span><b className="font-semibold text-ed-text">{words}</b> 字</span>
      <span>格式 <b className="font-semibold text-ed-text">{format || '—'}</b></span>
      <span>已入库 <b className="font-semibold text-ed-text">{chunks}</b> 块</span>
      <Button
        type="button"
        variant="outline"
        size="xs"
        className={cn(
          'gap-1.5 rounded-full border-ed-border px-[9px] py-0.5 text-[11.5px] font-semibold text-ed-text-secondary hover:border-ed-border-strong hover:bg-ed-panel-sunk',
          completion.enabled ? 'border-[rgba(91,91,214,0.28)] bg-ed-primary-soft text-ed-primary' : 'bg-ed-panel',
        )}
        aria-pressed={completion.enabled}
        title="光标在段落末尾停住时自动续写一小段，Tab 采纳"
        onClick={onToggleCompletion}
      >
        <span className={cn('h-1.5 w-1.5 flex-none rounded-full transition-colors', dotClass)} />
        自动续写
      </Button>
      <span className="flex-1" />
    </div>
  );
}
