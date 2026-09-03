import type { Editor } from '@tiptap/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CaretDownIcon, CaretUpIcon, SparkleIcon, XIcon } from '@phosphor-icons/react';

import { findMatches, searchState } from '@/features/editor/extensions/search-highlight';
import { listSuggestions } from '@/features/editor/extensions/ai-suggestion';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * 查找与替换。
 *
 * 除了常规的逐处跳转与全部替换，这里多一个出口：把命中的这些位置**交给 Agent**。
 * 字面替换只会做无脑的字符串置换——「大盘鸡」改「大盘鸡（新疆）」这种要看上下文
 * 决定改不改的活儿，正是这个编辑器该擅长的，所以给它留一个明确的入口，
 * 而不是让用户自己去侧栏把 N 处位置描述一遍。
 *
 * 一个刻意的限制：正文里还有未审阅的 AI diff 时禁用替换。那时候「旧文」与「新文」
 * 同时活在文档里，字面替换会同时打中两边，把 diff 改成一份谁也认不出的东西。
 */
export function FindBar({
  editor,
  revision,
  onClose,
  onAskAgent,
}: {
  editor: Editor;
  revision: number;
  onClose: () => void;
  /** 把「文中这 N 处」连同替换意图交给 Agent 逐处判断 */
  onAskAgent: (prompt: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  // 打字即搜；组件卸载时把高亮一并清掉，免得关掉查找条正文里还留着一片黄
  useEffect(() => {
    editor.commands.setSearch(query, caseSensitive);
  }, [editor, query, caseSensitive]);

  useEffect(() => () => {
    editor.commands.clearSearch();
  }, [editor]);

  // 插件状态活在 ProseMirror 里，不在 React 里：靠 revision（每次 transaction 都变）
  // 把它拉出来重新读一遍，编辑正文时匹配数、序号会跟着实时更新
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const state = useMemo(() => searchState(editor.state), [editor, revision, query, caseSensitive]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pendingDiffs = useMemo(() => listSuggestions(editor).length, [editor, revision]);
  const total = state.matches.length;
  const canReplace = total > 0 && pendingDiffs === 0;

  function step(delta: number): void {
    if (total === 0) return;
    const next = state.active + delta;
    editor.commands.setSearchActive(next);
    const target = state.matches[((next % total) + total) % total];
    if (target) editor.chain().setTextSelection(target).scrollIntoView().run();
  }

  /** 替换当前这一处，然后停在原地——重算后的同一序号正好是下一处 */
  function replaceCurrent(): void {
    const hit = state.matches[state.active];
    if (!hit || !canReplace) return;
    editor
      .chain()
      .focus()
      .command(({ tr, dispatch }) => {
        if (dispatch) dispatch(replacement ? tr.insertText(replacement, hit.from, hit.to) : tr.delete(hit.from, hit.to));
        return true;
      })
      .run();
  }

  /**
   * 全部替换。从后往前做：每处替换都会让它之后的位置整体偏移，
   * 倒着走就不用一边替换一边重算位置。整体一个事务，⌘Z 一次全撤。
   */
  function replaceAll(): void {
    if (!canReplace) return;
    const hits = findMatches(editor.state.doc, query, caseSensitive);
    if (hits.length === 0) return;
    editor
      .chain()
      .focus()
      .command(({ tr, dispatch }) => {
        if (!dispatch) return true;
        for (let i = hits.length - 1; i >= 0; i -= 1) {
          const hit = hits[i]!;
          if (replacement) tr.insertText(replacement, hit.from, hit.to);
          else tr.delete(hit.from, hit.to);
        }
        dispatch(tr);
        return true;
      })
      .run();
  }

  function askAgent(): void {
    // 逐处跳转时选区停在最后一处命中上；不收起来的话，Agent 拿到的上下文就只有那几个字，
    // 而提示词说的是「文中有 N 处」——两边对不上，它只会盯着一处看
    editor.commands.setTextSelection(editor.state.selection.from);
    const target = replacement.trim();
    onAskAgent(
      target
        ? `文中有 ${total} 处「${query}」。请逐处结合上下文判断是否应该改成「${target}」：该改的给出修改建议，不该改的（比如出现在引文、专有名词或代码里）说明理由，不要一刀切地全改。`
        : `文中有 ${total} 处「${query}」。请逐处检查它们的用法是否一致、是否符合知识库里的口径，有问题的地方给出修改建议。`,
    );
    onClose();
  }

  return (
    <div className="ed-findbar flex flex-none flex-wrap items-center gap-1.5 border-b border-ed-border bg-ed-panel-soft px-3 py-1.5">
      <Input
        ref={inputRef}
        className="h-7 w-[150px] flex-none border-ed-border bg-ed-panel px-2 shadow-none focus-visible:ring-1 focus-visible:ring-ed-primary/40"
        placeholder="查找"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
          }
        }}
      />
      <span className="flex-none tabular-nums text-[11.5px] text-ed-text-faint" aria-live="polite">
        {query ? (total > 0 ? `${state.active + 1}/${total}` : '无匹配') : '—'}
      </span>
      <Button type="button" variant="ghost" size="icon-sm" title="上一处（⇧↩）" aria-label="上一处" disabled={total === 0} onClick={() => step(-1)}>
        <CaretUpIcon className="h-3.5 w-3.5" />
      </Button>
      <Button type="button" variant="ghost" size="icon-sm" title="下一处（↩）" aria-label="下一处" disabled={total === 0} onClick={() => step(1)}>
        <CaretDownIcon className="h-3.5 w-3.5" />
      </Button>
      <button
        type="button"
        aria-pressed={caseSensitive}
        title="区分大小写"
        className={`h-7 flex-none rounded-md px-2 text-[11.5px] font-bold ${caseSensitive ? 'bg-ed-primary-soft text-ed-primary' : 'text-ed-text-faint hover:bg-ed-panel-sunk'}`}
        onClick={() => setCaseSensitive((v) => !v)}
      >
        Aa
      </button>

      <span className="mx-0.5 h-4 w-px flex-none bg-ed-border" />

      <Input
        className="h-7 w-[150px] flex-none border-ed-border bg-ed-panel px-2 shadow-none focus-visible:ring-1 focus-visible:ring-ed-primary/40"
        placeholder="替换为"
        value={replacement}
        onChange={(e) => setReplacement(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <Button type="button" variant="outline" size="sm" className="h-7 flex-none px-2" disabled={!canReplace} onClick={replaceCurrent}>
        替换
      </Button>
      <Button type="button" variant="outline" size="sm" className="h-7 flex-none px-2" disabled={!canReplace} onClick={replaceAll}>
        全部替换
      </Button>
      <Button
        type="button"
        size="sm"
        className="h-7 flex-none gap-1 bg-[image:var(--ed-grad)] px-2 text-white transition-[filter] hover:brightness-110"
        disabled={total === 0}
        title="不做无脑替换，让 Agent 逐处看上下文再决定"
        onClick={askAgent}
      >
        <SparkleIcon className="h-3.5 w-3.5" /> 交给 AI 逐处判断
      </Button>

      <span className="flex-1" />
      {pendingDiffs > 0 && (
        <span className="flex-none text-[11px] text-ed-warn">还有 {pendingDiffs} 处 diff 待审阅，先处理完才能替换</span>
      )}
      <Button type="button" variant="ghost" size="icon-sm" title="关闭（Esc）" aria-label="关闭查找" onClick={onClose}>
        <XIcon className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}
