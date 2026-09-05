import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpIcon, QuestionIcon, SparkleIcon } from '@phosphor-icons/react';
import type { SelectionAction } from '@/features/editor/lib/selection-actions';

export type AskTarget = 'selection' | 'cursor';

type Row = { kind: 'free'; text: string } | { kind: 'action'; action: SelectionAction };

/**
 * 就地 AI 指令条：选中文字（或空段落打 `/`）后在原地展开的输入框。
 *
 * 与 ⌘⇧K 模态面板的分工：**有落点的指令走这里**——选区还亮着、眼睛不用离开正文、
 * diff 就出现在下方几行；只有「对整篇文档下指令」这种没有具体落点的才值得打断视线弹模态。
 * 这是 AI 原生编辑器与「加了个 AI 按钮的编辑器」之间最实质的差别。
 *
 * 刻意不抢 ProseMirror 的选区：整块 onMouseDown 阻止默认行为，浏览器选区高亮保持可见，
 * editor.state.selection 也原样留着，Agent 拿到的仍是用户当初选的那一段。
 */
export function InlineAskBar({
  target,
  selectionLength,
  actions,
  onRun,
  onCancel,
}: {
  target: AskTarget;
  selectionLength: number;
  actions: SelectionAction[];
  onRun: (prompt: string, mode: 'ask' | 'agent') => void;
  onCancel: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const rows: Row[] = useMemo(() => {
    const q = query.trim();
    const lower = q.toLowerCase();
    const matched = actions.filter(
      (a) => !lower || a.label.toLowerCase().includes(lower) || a.hint.toLowerCase().includes(lower) || a.id.includes(lower),
    );
    return [
      ...(q ? [{ kind: 'free' as const, text: q }] : []),
      ...matched.map((action) => ({ kind: 'action' as const, action })),
    ];
  }, [query, actions]);

  const clamped = rows.length === 0 ? 0 : Math.min(active, rows.length - 1);

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [clamped, rows.length]);

  function submit(index: number): void {
    const row = rows[index];
    if (!row) {
      // 一个字都没输、也没有可选动作时，回车不该无声无息地什么都不做
      const typed = query.trim();
      if (typed) onRun(typed, 'agent');
      return;
    }
    if (row.kind === 'free') return onRun(row.text, 'agent');
    const action = row.action;
    onRun(action.prompt ?? query.trim(), action.mode ?? 'agent');
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rows.length;
      if (n > 0) setActive((((clamped + (e.key === 'ArrowDown' ? 1 : -1)) % n) + n) % n);
      return;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit(clamped);
    }
  }

  return (
    <div className="ask-bar flex w-[min(420px,86vw)] flex-col" onMouseDown={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-2 px-1.5 py-1">
        <SparkleIcon className="h-4 w-4 flex-none text-[#b9a8ff]" weight="fill" aria-hidden="true" />
        <input
          ref={inputRef}
          className="min-w-0 flex-1 border-none bg-transparent text-[13.5px] text-[#eef0f6] outline-none placeholder:text-white/35"
          placeholder={target === 'selection' ? `让 AI 处理选中的 ${selectionLength} 字…` : '让 AI 处理整篇文档…'}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls="ask-bar-list"
          aria-autocomplete="list"
          aria-label="AI 指令"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKeyDown}
        />
        <button
          type="button"
          className="grid h-6 w-6 flex-none place-items-center rounded-md bg-[image:var(--ed-grad)] text-white transition-[filter,opacity] hover:brightness-110 disabled:opacity-35"
          title="发送（↩）"
          aria-label="发送"
          disabled={rows.length === 0}
          onClick={() => submit(clamped)}
        >
          <ArrowUpIcon className="h-3.5 w-3.5" weight="bold" aria-hidden="true" />
        </button>
      </div>

      {rows.length > 0 && (
        <>
          <span className="my-1 h-px bg-white/12" />
          <div ref={listRef} id="ask-bar-list" role="listbox" aria-label="AI 指令建议" className="ed-scroll max-h-[240px] overflow-y-auto">
            {rows.map((row, i) => {
              const isActive = i === clamped;
              const key = row.kind === 'free' ? '__free' : row.action.id;
              const isAsk = row.kind === 'action' && row.action.mode === 'ask';
              return (
                <div
                  key={key}
                  role="option"
                  aria-selected={isActive}
                  data-active={isActive}
                  className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] text-[#dfe2ec] ${isActive ? 'bg-white/12' : ''}`}
                  onMouseMove={() => i !== clamped && setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    submit(i);
                  }}
                >
                  <span className={`grid h-[22px] w-[22px] flex-none place-items-center rounded-md ${isActive ? 'bg-white/14' : 'bg-white/[0.06]'} text-[#b9a8ff]`}>
                    {isAsk ? <QuestionIcon className="h-3.5 w-3.5" /> : <SparkleIcon className="h-3.5 w-3.5" />}
                  </span>
                  {row.kind === 'free' ? (
                    <span className="min-w-0 flex-1 truncate">
                      交给 Agent：<b className="text-[#c9baff]">{row.text}</b>
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{row.action.label}</span>
                      <span className="block truncate text-[11px] text-white/40">{row.action.hint}</span>
                    </span>
                  )}
                  {isActive && <span className="flex-none text-[11px] text-white/40">↩</span>}
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="flex items-center gap-1.5 px-1.5 pb-0.5 pt-1.5 text-[10.5px] text-white/35">
        <kbd className="rounded bg-white/10 px-1 py-px font-sans text-white/55">↑↓</kbd> 选择
        <kbd className="rounded bg-white/10 px-1 py-px font-sans text-white/55">↩</kbd> 执行
        <kbd className="rounded bg-white/10 px-1 py-px font-sans text-white/55">Esc</kbd> 退出
        <span className="ml-auto">改动会以 diff 形式落在正文里</span>
      </div>
    </div>
  );
}
