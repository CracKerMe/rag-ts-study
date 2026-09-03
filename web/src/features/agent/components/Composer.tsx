import { memo, useEffect, useRef, useState } from 'react';
import { PaperPlaneTiltIcon, XIcon } from '@phosphor-icons/react';
import type { AgentMode, SourceDoc } from '@/types/agent';
import type { ContextChip } from '@/features/agent/components/AgentRail';
import { FileTypeIcon } from '@/components/chunks/FileTypeIcon';
import { sourceLabel } from '@/lib/sourceLabel';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

/** `@` 菜单一次最多列这么多，超出的靠继续输入过滤 */
const MENTION_LIMIT = 6;

export const Composer = memo(function Composer({
  contextChips,
  mode,
  busy,
  onStop,
  onSubmit,
  inputRef,
  listSources,
}: {
  contextChips: ContextChip[];
  mode: AgentMode;
  busy: boolean;
  onStop: () => void;
  /** mentions 非空表示用户显式圈定了这一轮的来源范围 */
  onSubmit: (message: string, mentions: string[]) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  listSources?: () => SourceDoc[];
}) {
  const [text, setText] = useState('');
  const [mentions, setMentions] = useState<SourceDoc[]>([]);
  const [menu, setMenu] = useState<{ query: string; start: number } | null>(null);
  const [active, setActive] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const candidates = menu
    ? (listSources?.() ?? [])
        .filter((d) => !mentions.some((m) => m.docId === d.docId))
        .filter((d) => !menu.query || sourceLabel(d).toLowerCase().includes(menu.query.toLowerCase()))
        .slice(0, MENTION_LIMIT)
    : [];

  useEffect(() => {
    if (candidates.length === 0 && menu) setActive(0);
    menuRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [menu, candidates.length]);

  /** 光标正停在一个刚输入的 `@词` 上时返回它的位置，否则返回 null */
  function detectMention(value: string, caret: number): { query: string; start: number } | null {
    const before = value.slice(0, caret);
    const m = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!m) return null;
    return { query: m[1] ?? '', start: caret - (m[1]?.length ?? 0) - 1 };
  }

  function pick(doc: SourceDoc): void {
    if (!menu) return;
    const el = inputRef.current;
    const caret = el?.selectionStart ?? text.length;
    const label = sourceLabel(doc);
    const next = `${text.slice(0, menu.start)}@${label} ${text.slice(caret)}`;
    setText(next);
    setMentions((prev) => (prev.some((d) => d.docId === doc.docId) ? prev : [...prev, doc]));
    setMenu(null);
    setActive(0);
    requestAnimationFrame(() => {
      const pos = menu.start + label.length + 2;
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
  }

  function removeMention(docId: string): void {
    const doc = mentions.find((d) => d.docId === docId);
    setMentions((prev) => prev.filter((d) => d.docId !== docId));
    if (doc) setText((prev) => prev.replace(`@${sourceLabel(doc)}`, '').replace(/\s{2,}/g, ' ').trimStart());
  }

  function submit(): void {
    const t = text.trim();
    if (!t || busy) return;
    // 已经从正文里被删掉的 @ 不该继续限制检索范围
    const live = mentions.filter((d) => t.includes(`@${sourceLabel(d)}`));
    setText('');
    setMentions([]);
    setMenu(null);
    onSubmit(t, live.map((d) => d.docId));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>): void {
    if (menu && candidates.length > 0) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = candidates.length;
        setActive((((active + (e.key === 'ArrowDown' ? 1 : -1)) % n) + n) % n);
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing) {
        e.preventDefault();
        const doc = candidates[Math.min(active, candidates.length - 1)];
        if (doc) pick(doc);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setMenu(null);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  const scopedHint = mentions.length > 0;

  return (
    <div className="composer relative flex-none border-t border-ed-border bg-ed-panel-soft px-3.5 pb-3 pt-2.5">
      {menu && candidates.length > 0 && (
        <div
          ref={menuRef}
          role="listbox"
          aria-label="引用来源"
          className="ed-scroll absolute bottom-full left-3.5 right-3.5 z-20 mb-1.5 max-h-[212px] overflow-y-auto rounded-xl border border-ed-border bg-ed-panel p-1.5 shadow-ed-lg"
        >
          <div className="px-1.5 pb-1 text-[10.5px] font-bold uppercase tracking-wide text-ed-text-faint">引用来源 · 这轮只看它</div>
          {candidates.map((doc, i) => {
            const isActive = i === Math.min(active, candidates.length - 1);
            return (
              <div
                key={doc.docId}
                role="option"
                aria-selected={isActive}
                data-active={isActive}
                className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] ${isActive ? 'bg-ed-primary-soft text-ed-primary' : 'text-ed-text-secondary'}`}
                onMouseMove={() => i !== active && setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(doc);
                }}
              >
                <FileTypeIcon filename={sourceLabel(doc)} className="h-3.5 w-3.5 flex-none" />
                <span className="min-w-0 flex-1 truncate">{sourceLabel(doc)}</span>
                <span className="flex-none text-[11px] tabular-nums text-ed-text-faint">{doc.chunks} 块</span>
              </div>
            );
          })}
        </div>
      )}

      <div className="ctx mb-[7px] flex min-h-5 flex-wrap gap-1.5">
        {mentions.map((d) => (
          <span
            key={d.docId}
            className="chip flex max-w-full items-center gap-1 overflow-hidden rounded-full border border-[rgba(91,91,214,0.28)] bg-ed-primary-soft px-[9px] py-0.5 text-[11px] font-semibold text-ed-primary"
          >
            <span className="truncate">@{sourceLabel(d)}</span>
            <button type="button" aria-label={`取消引用 ${sourceLabel(d)}`} className="flex-none opacity-60 hover:opacity-100" onClick={() => removeMention(d.docId)}>
              <XIcon className="h-3 w-3" weight="bold" />
            </button>
          </span>
        ))}
        {scopedHint ? (
          <span className="chip rounded-full border border-ed-border bg-ed-panel-sunk px-[9px] py-0.5 text-[11px] font-semibold text-ed-text-secondary">
            这轮只检索被 @ 的来源
          </span>
        ) : (
          contextChips.map((c, i) => (
            <span key={i} className={`chip max-w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-full border px-[9px] py-0.5 text-[11px] font-semibold ${c.warn ? 'border-[rgba(183,121,31,0.3)] bg-ed-warn-bg text-ed-warn' : 'border-ed-border bg-ed-panel-sunk text-ed-text-secondary'}`}>
              {c.label}
            </span>
          ))
        )}
      </div>
      <div className="box flex items-end gap-2 rounded-xl border border-ed-border-strong bg-ed-panel py-2 pl-3 pr-2 transition-[border-color,box-shadow] focus-within:border-ed-primary focus-within:shadow-[0_0_0_3px_rgba(91,91,214,0.12)]">
        <Textarea
          ref={inputRef}
          rows={1}
          className="max-h-[168px] min-h-[22px] flex-1 resize-none border-none bg-transparent p-0 text-[13px] leading-[1.6] text-ed-text shadow-none outline-none placeholder:text-ed-text-faint focus-visible:ring-0"
          placeholder={mode === 'agent' ? '例如：把第二节改得更简洁，并保留专有术语（@ 可指定只看哪份资料）' : '例如：这篇文档的核心结论是什么？（@ 可指定只看哪份资料）'}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setMenu(detectMention(e.target.value, e.target.selectionStart ?? e.target.value.length));
            e.target.style.height = 'auto';
            e.target.style.height = `${Math.min(e.target.scrollHeight, 168)}px`;
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setMenu(null)}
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
