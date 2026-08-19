import { useEffect, useMemo, useRef, useState } from 'react';
import { MOD } from '../../lib/dom.js';

export interface PaletteCommand {
  id: string;
  label: string;
  hint: string;
  needsSelection?: boolean;
  prompt?: string;
  mode?: 'ask' | 'agent';
}

export const PALETTE_COMMANDS: PaletteCommand[] = [
  { id: 'polish', label: '润色选中内容', hint: '保持原意，优化措辞与句式', needsSelection: true, prompt: '润色我选中的这段文字，保持原意不变，优化措辞、句式与流畅度。' },
  { id: 'expand', label: '扩写选中内容', hint: '结合知识库补充细节与论证', needsSelection: true, prompt: '扩写我选中的这段文字，先检索知识库补充可靠细节与论证，再给出修改建议。' },
  { id: 'shorten', label: '精简选中内容', hint: '压缩冗余，保留核心结论', needsSelection: true, prompt: '精简我选中的这段文字，去掉冗余表达，保留核心信息与结论。' },
  { id: 'translate', label: '翻译成英文', hint: '选中内容译为地道英文', needsSelection: true, prompt: '把我选中的这段文字翻译成地道的英文。' },
  { id: 'fix', label: '全文纠错', hint: '扫描错别字、语法与标点', prompt: '通读全文，逐块检查错别字、语病、标点与数字单位问题，对每一处问题分别提出最小改动的修改建议。' },
  { id: 'consistency', label: '对齐知识库口径', hint: '检索既往文档核对术语与事实', prompt: '通读全文，用知识库检索核对其中的术语、数据与事实口径，找出与既往资料不一致的地方并逐处提出修改建议。' },
  { id: 'outline', label: '优化结构', hint: '补小标题、调整段落顺序', prompt: '分析全文结构，指出层次不清或缺少小标题的地方，并提出具体的插入/改写建议。' },
  { id: 'summary', label: '生成摘要并插入开头', hint: '在文首插入 TL;DR', prompt: '通读全文后写一段 3–5 句的摘要，作为新段落插入到文档最前面。' },
  { id: 'ask', label: '就本文提问', hint: '只读模式，不改文档', mode: 'ask' },
];

export interface PaletteResult {
  prompt: string;
  mode: 'ask' | 'agent';
}

type Row = { kind: 'custom'; text: string } | { kind: 'cmd'; cmd: PaletteCommand };

/** ⌘K 指令面板：AI Native 编辑器的主入口。 */
export function Palette({
  open,
  selectionText,
  onSubmit,
  onClose,
}: {
  open: boolean;
  selectionText: string;
  onSubmit: (result: PaletteResult) => void;
  onClose: () => void;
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
    const matched = PALETTE_COMMANDS.filter((c) => {
      if (c.needsSelection && !hasSelection) return false;
      if (!lower) return true;
      return c.label.toLowerCase().includes(lower) || c.hint.toLowerCase().includes(lower) || c.id.includes(lower);
    });
    return [...(q ? [{ kind: 'custom' as const, text: q }] : []), ...matched.map((cmd) => ({ kind: 'cmd' as const, cmd }))];
  }, [query, hasSelection]);

  const clampedActive = rows.length === 0 ? 0 : Math.min(active, rows.length - 1);

  useEffect(() => {
    listRef.current?.querySelector('.pal-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [clampedActive, rows.length]);

  if (!open) return null;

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
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Agent 指令面板"
      className="palette fixed inset-0 z-[400] flex items-start justify-center bg-[rgba(20,24,40,0.35)] pt-[14vh] backdrop-blur-[3px] animate-[fade_0.16s_ease_both]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="box w-[min(620px,92vw)] overflow-hidden rounded-2xl border border-ed-border bg-ed-panel shadow-ed-lg animate-[pop_0.2s_cubic-bezier(0.2,0.8,0.3,1)_both]">
        <div className="flex items-center gap-2.5 border-b border-ed-border px-4 py-3.5">
          <div className="grid h-[26px] w-[26px] flex-none place-items-center rounded-lg bg-[image:var(--ed-grad)] text-[13px] text-white">✦</div>
          <input
            ref={inputRef}
            className="flex-1 border-none bg-transparent text-[15px] text-ed-text outline-none placeholder:text-ed-text-faint"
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
                      <span className={`grid h-[22px] w-[22px] flex-none place-items-center rounded-md text-xs font-extrabold text-ed-primary ${isActive ? 'bg-ed-panel' : 'bg-ed-panel-sunk'}`}>✦</span>
                      <span>
                        发送给 Agent：<b className="text-ed-primary">{row.text}</b>
                      </span>
                    </div>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className={`grid h-[22px] w-[22px] flex-none place-items-center rounded-md text-xs font-extrabold text-ed-primary ${isActive ? 'bg-ed-panel' : 'bg-ed-panel-sunk'}`}>
                        {row.cmd.mode === 'ask' ? '?' : '✦'}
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
      </div>
    </div>
  );
}
