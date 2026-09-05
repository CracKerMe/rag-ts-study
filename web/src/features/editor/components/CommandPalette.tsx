import { useEffect, useMemo, useRef, useState } from 'react';
import { GearSixIcon, QuestionIcon, SparkleIcon } from '@phosphor-icons/react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { MOD } from '@/lib/dom';
import { actionsFor, type SelectionAction, type SelectionContext } from '@/features/editor/lib/selection-actions';

export type PaletteCommand = SelectionAction;

export interface PaletteResult {
  prompt: string;
  mode: 'ask' | 'agent';
}

type Row = { kind: 'custom'; text: string } | { kind: 'cmd'; cmd: PaletteCommand };

/** ⌘⇧K 指令面板：AI Native 编辑器的主入口。 */
export function CommandPalette({
  open,
  selectionText,
  selectionCtx,
  onSubmit,
  onClose,
  customActions = [],
  onManageCustomActions,
}: {
  open: boolean;
  selectionText: string;
  selectionCtx: SelectionContext | null;
  onSubmit: (result: PaletteResult) => void;
  onClose: () => void;
  customActions?: PaletteCommand[];
  onManageCustomActions?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const hasSelection = selectionText.trim().length > 0;

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);

  const rows: Row[] = useMemo(() => {
    const q = query.trim();
    const lower = q.toLowerCase();
    const pool = [...actionsFor('palette', selectionCtx), ...customActions.filter((a) => !a.needsSelection || selectionCtx)];
    const matched = pool.filter((c) => {
      if (!lower) return true;
      return c.label.toLowerCase().includes(lower) || c.hint.toLowerCase().includes(lower) || c.id.includes(lower);
    });
    return [...(q ? [{ kind: 'custom' as const, text: q }] : []), ...matched.map((cmd) => ({ kind: 'cmd' as const, cmd }))];
  }, [query, selectionCtx, customActions]);

  const clampedActive = rows.length === 0 ? 0 : Math.min(active, rows.length - 1);

  useEffect(() => {
    listRef.current?.querySelector('.pal-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [clampedActive, rows.length]);

  function submitRow(index: number): void {
    const row = rows[index];
    if (!row) return;
    if (row.kind === 'custom') {
      const text = row.text.trim();
      if (!text) return;
      onSubmit({ prompt: text, mode: 'agent' });
      return;
    }
    const cmd = row.cmd;
    const typed = query.trim();
    if (cmd.mode === 'ask') {
      onSubmit({ prompt: typed || '请基于这篇文档和知识库，说明它的核心内容与可能的问题。', mode: 'ask' });
      return;
    }
    onSubmit({ prompt: cmd.prompt ?? typed, mode: 'agent' });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rows.length;
      if (n > 0) setActive((((clampedActive + (e.key === 'ArrowDown' ? 1 : -1)) % n) + n) % n);
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submitRow(clampedActive);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        aria-label="Agent 指令面板"
        className="palette top-[14vh] w-[min(620px,92vw)] max-w-[min(620px,92vw)] translate-y-0 gap-0 overflow-hidden rounded-xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg"
      >
        <div className="flex items-center gap-2.5 border-b border-ed-border px-4 py-3.5">
          <div className="grid h-6 w-6 flex-none place-items-center rounded-lg bg-[image:var(--ed-grad)] text-white">
            <SparkleIcon className="h-3.5 w-3.5" />
          </div>
          <Input
            ref={inputRef}
            className="h-auto flex-1 border-none bg-transparent px-0 py-0 text-[15px] text-ed-text shadow-none outline-none focus-visible:ring-0 placeholder:text-ed-text-faint"
            placeholder={hasSelection ? '让 Agent 处理选中内容…' : '让 Agent 处理整篇文档…'}
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-autocomplete="list"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onKeyDown}
          />
        </div>
        <div className="flex gap-1.5 overflow-hidden border-b border-ed-border bg-ed-panel-soft px-4 py-[9px]">
          {hasSelection ? (
            <>
              <span className="chip max-w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-full border border-[rgba(91,91,214,0.25)] bg-ed-primary-soft px-[9px] py-0.5 text-[11px] font-semibold text-ed-primary">
                选区 {selectionText.trim().length} 字
              </span>
              <span className="chip max-w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-full border border-ed-border bg-ed-panel-sunk px-[9px] py-0.5 text-[11px] font-semibold text-ed-text-secondary">
                {selectionText.trim().slice(0, 48)}
                {selectionText.trim().length > 48 ? '…' : ''}
              </span>
            </>
          ) : (
            <>
              <span className="chip rounded-full border border-ed-border bg-ed-panel-sunk px-[9px] py-0.5 text-[11px] font-semibold text-ed-text-secondary">整篇文档</span>
              <span className="chip rounded-full border border-ed-border bg-ed-panel-sunk px-[9px] py-0.5 text-[11px] font-semibold text-ed-text-secondary">知识库可检索</span>
            </>
          )}
        </div>
        <div ref={listRef} id="palette-list" role="listbox" aria-label="预置指令" className="max-h-[46vh] overflow-y-auto p-1.5 ed-scroll">
          {rows.length === 0 ? (
            <div className="p-5 text-center text-[12.5px] text-ed-text-faint">直接输入指令，回车交给 Agent（{MOD}K 可随时唤起）</div>
          ) : (
            rows.map((row, i) => {
              const isActive = i === clampedActive;
              return (
                <div
                  key={row.kind === 'custom' ? 'custom' : row.cmd.id}
                  role="option"
                  aria-selected={isActive}
                  className={`pal-item flex cursor-pointer items-center justify-between gap-2.5 rounded-[9px] px-[11px] py-[9px] text-[13.5px] ${isActive ? 'active bg-ed-primary-soft' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    submitRow(i);
                  }}
                  onMouseMove={() => {
                    if (i !== clampedActive) setActive(i);
                  }}
                >
                  {row.kind === 'custom' ? (
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`grid h-[22px] w-[22px] flex-none place-items-center rounded-md text-ed-primary ${isActive ? 'bg-ed-panel' : 'bg-ed-panel-sunk'}`}>
                        <SparkleIcon className="h-3.5 w-3.5" />
                      </span>
                      <span>
                        发送给 Agent：<b className="text-ed-primary">{row.text}</b>
                      </span>
                    </div>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`grid h-[22px] w-[22px] flex-none place-items-center rounded-md text-ed-primary ${isActive ? 'bg-ed-panel' : 'bg-ed-panel-sunk'}`}>
                        {row.cmd.mode === 'ask' ? <QuestionIcon className="h-3.5 w-3.5" /> : <SparkleIcon className="h-3.5 w-3.5" />}
                      </span>
                      <span>
                        {row.cmd.label}
                        <em className="mt-px block text-[11.5px] not-italic text-ed-text-faint">{row.cmd.hint}</em>
                      </span>
                    </div>
                  )}
                  {isActive && <div className="flex-none text-[11px] text-ed-text-faint">↩</div>}
                </div>
              );
            })
          )}
        </div>
        {onManageCustomActions && (
          <button
            type="button"
            className="flex w-full items-center gap-1.5 border-t border-ed-border px-4 py-2 text-left text-[11.5px] font-semibold text-ed-text-faint outline-none hover:bg-ed-panel-soft hover:text-ed-text-secondary focus-visible:bg-ed-panel-soft focus-visible:text-ed-text-secondary"
            onMouseDown={(e) => {
              e.preventDefault();
              onClose();
              onManageCustomActions();
            }}
          >
            <GearSixIcon className="h-3.5 w-3.5" /> 管理自定义指令
          </button>
        )}
      </DialogContent>
    </Dialog>
  );
}
