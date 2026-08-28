import { memo, useState } from 'react';
import { PaperPlaneTiltIcon } from '@phosphor-icons/react';
import type { AgentMode } from '@/types/agent';
import type { ContextChip } from '@/features/agent/components/AgentRail';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

export const Composer = memo(function Composer({
  contextChips,
  mode,
  busy,
  onStop,
  onSubmit,
  inputRef,
}: {
  contextChips: ContextChip[];
  mode: AgentMode;
  busy: boolean;
  onStop: () => void;
  onSubmit: (message: string) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const [text, setText] = useState('');

  function submit(): void {
    const t = text.trim();
    if (!t || busy) return;
    setText('');
    onSubmit(t);
  }

  return (
    <div className="composer flex-none border-t border-ed-border bg-ed-panel-soft px-3.5 pb-3 pt-2.5">
      <div className="ctx mb-[7px] flex min-h-5 flex-wrap gap-1.5">
        {contextChips.map((c, i) => (
          <span key={i} className={`chip max-w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-full border px-[9px] py-0.5 text-[11px] font-semibold ${c.warn ? 'border-[rgba(183,121,31,0.3)] bg-ed-warn-bg text-ed-warn' : 'border-ed-border bg-ed-panel-sunk text-ed-text-secondary'}`}>
            {c.label}
          </span>
        ))}
      </div>
      <div className="box flex items-end gap-2 rounded-xl border border-ed-border-strong bg-ed-panel py-2 pl-3 pr-2 transition-[border-color,box-shadow] focus-within:border-ed-primary focus-within:shadow-[0_0_0_3px_rgba(91,91,214,0.12)]">
        <Textarea
          ref={inputRef}
          rows={1}
          className="max-h-[168px] min-h-[22px] flex-1 resize-none border-none bg-transparent p-0 text-[13px] leading-[1.6] text-ed-text shadow-none outline-none placeholder:text-ed-text-faint focus-visible:ring-0"
          placeholder={mode === 'agent' ? '例如：把第二节改得更简洁，并保留专有术语' : '例如：这篇文档的核心结论是什么？'}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, 168)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {busy ? (
          <Button type="button" size="sm" className="stop flex-none bg-ed-danger text-white hover:bg-ed-danger" onClick={onStop}>
            停止
          </Button>
        ) : (
          <Button
            type="button"
            size="icon-sm"
            className="send flex-none bg-ed-primary text-white transition-[background,transform] hover:bg-ed-primary-hover active:scale-[0.92] disabled:opacity-45"
            title="发送（↩）"
            aria-label="发送"
            disabled={!text.trim()}
            onClick={submit}
          >
            <PaperPlaneTiltIcon className="h-4 w-4" weight="bold" aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
});
