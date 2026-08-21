import { useEffect, useRef } from 'react';
import { MOD, isModKey } from '@/lib/dom';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/**
 * 浮窗内联编辑态：预填文字 + 保存/取消，供 SelectionBubble（直接改写选区）
 * 与 ReviewLayer（编辑 AI 建议候选文本）共用，避免重复的 textarea 样式与快捷键处理。
 */
export function InlineTextEditor({
  initialText,
  minWidth = 220,
  onSave,
  onCancel,
}: {
  initialText: string;
  minWidth?: number;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  function save(): void {
    const text = ref.current?.value ?? '';
    if (!text.trim()) return onCancel();
    onSave(text);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === 'Enter' && isModKey(e.nativeEvent) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save();
    }
  }

  return (
    <div className="inline-editor flex flex-col gap-1.5 p-1" style={{ minWidth }} onMouseDown={(e) => e.stopPropagation()}>
      <Textarea
        ref={ref}
        rows={3}
        className="ed-scroll min-h-[60px] w-full resize-y rounded-lg border-white/15 bg-black/25 px-2.5 py-2 text-[13px] leading-snug text-[#dfe2ec] outline-none placeholder:text-white/35 focus-visible:border-white/30 focus-visible:ring-0"
        defaultValue={initialText}
        onKeyDown={onKeyDown}
      />
      <div className="flex items-center justify-end gap-1.5">
        <span className="mr-auto flex items-center gap-1 text-[10.5px] text-white/40">
          <kbd className="rounded bg-white/10 px-1 py-px font-sans text-white/60">{MOD}⏎</kbd> 保存
          <span className="opacity-60">·</span>
          <kbd className="rounded bg-white/10 px-1 py-px font-sans text-white/60">Esc</kbd> 取消
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-[#dfe2ec] hover:bg-white/14 hover:text-[#dfe2ec]"
          onClick={onCancel}
        >
          取消
        </Button>
        <Button
          type="button"
          size="sm"
          className="bg-[image:var(--ed-grad)] text-white transition-[filter] hover:bg-[image:var(--ed-grad)] hover:brightness-110"
          onClick={save}
        >
          保存
        </Button>
      </div>
    </div>
  );
}
