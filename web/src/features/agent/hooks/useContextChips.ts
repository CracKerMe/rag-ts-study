import { useCallback, useState } from 'react';
import type { Editor } from '@tiptap/core';
import type { ContextChip } from '@/features/agent/components/AgentRail';
import type { SourcesPanelHandle } from '@/features/sources/components/SourcesPanel';
import { listSuggestions } from '@/features/editor/extensions/ai-suggestion';
import { selectionInfo } from '@/features/editor/lib/blocks';

/**
 * Agent 输入框上方那排上下文标签：这一轮会带上什么、有什么值得警惕。
 *
 * 刻意不做成 useMemo —— 其中「已启用来源」来自 SourcesPanel 的命令式 handle，
 * 不在 React 状态里，没法靠依赖数组感知变化。改由调用方在该刷新的时机（选区变化、
 * 文档变化、来源增删、Agent 跑完）显式调 sync()。
 */
export function useContextChips(
  editor: Editor | null,
  sourcesPanelRef: React.RefObject<SourcesPanelHandle | null>,
): { chips: ContextChip[]; sync: () => void } {
  const [chips, setChips] = useState<ContextChip[]>([]);

  const sync = useCallback((): void => {
    if (!editor) return;
    const sel = selectionInfo(editor);
    const pending = listSuggestions(editor).length;

    const next: ContextChip[] = [
      {
        label: sel
          ? `选区 ${sel.text.trim().length} 字`
          : `整篇文档 ${editor.state.doc.childCount} 块`,
      },
    ];
    if (pending > 0) next.push({ label: `${pending} 处待审阅` });

    const sources = sourcesPanelRef.current?.summary();
    if (!sources) next.push({ label: '⚠ 知识库为空', warn: true });
    else if (sources.enabled === 0) next.push({ label: '⚠ 无已启用来源', warn: true });
    else if (sources.enabled < sources.total)
      next.push({ label: `${sources.enabled}/${sources.total} 来源已启用` });

    // 每次都新建数组，不比一下就等于「每次调用必定重渲染 AgentRail」
    setChips((prev) =>
      prev.length === next.length && prev.every((c, i) => c.label === next[i]!.label && !!c.warn === !!next[i]!.warn)
        ? prev
        : next,
    );
  }, [editor, sourcesPanelRef]);

  return { chips, sync };
}
