import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import { scanCitations, type CitationSource } from '@/features/editor/extensions/citation';

interface MarkStaleMeta {
  type: 'mark';
  /** 已经不是当初那一版的来源 docId */
  staleDocIds: string[];
}

interface ClearStaleMeta {
  type: 'clear';
}

type StaleMeta = MarkStaleMeta | ClearStaleMeta;

export const citationStalePluginKey = new PluginKey<DecorationSet>('citationStale');

function title(sources: CitationSource[]): string {
  const names = sources.map((s) => s.filename || '未命名来源').join('、');
  return `依据已过期：${names} 自这处改动之后被重新入库过，正文可能需要按新版本复核。`;
}

/**
 * 正文引用角标的「依据已过期」标记层。
 *
 * 分工照搬 BackgroundLint：判断哪些来源过期是外面的事（要打服务端），插件只负责
 * 把结果铺成装饰、随编辑漂移。差别在于范围——校对是按段增量检查的，过期是整篇一次性
 * 重铺：来源版本变了会一次影响全文各处引用，没有"只重算这一段"的说法。
 *
 * 装饰而非 mark：过期是随时会被"重新检查一遍"推翻的外部状态，不该写进文档，
 * 否则导出的正文里会留下一堆与当下不符的残留标记。这与 AI diff 只用 Decoration 同理。
 */
export const CitationStale = Extension.create({
  name: 'citationStale',

  addCommands() {
    return {
      markStaleCitations:
        (staleDocIds: string[]) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(citationStalePluginKey, { type: 'mark', staleDocIds } as MarkStaleMeta));
          return true;
        },
      clearStaleCitations:
        () =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(citationStalePluginKey, { type: 'clear' } as ClearStaleMeta));
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: citationStalePluginKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, prev) {
            const meta = tr.getMeta(citationStalePluginKey) as StaleMeta | undefined;
            if (meta?.type === 'clear') return DecorationSet.empty;
            if (meta?.type === 'mark') {
              const stale = new Set(meta.staleDocIds);
              if (stale.size === 0) return DecorationSet.empty;
              const decos = scanCitations(tr.doc)
                .filter((a) => a.sources.some((s) => stale.has(s.docId)))
                .map((a) =>
                  Decoration.inline(a.from, a.to, {
                    class: 'citation-stale',
                    title: title(a.sources.filter((s) => stale.has(s.docId))),
                  }),
                );
              return DecorationSet.create(tr.doc, decos);
            }
            return prev.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations(state) {
            return citationStalePluginKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    citationStale: {
      markStaleCitations: (staleDocIds: string[]) => ReturnType;
      clearStaleCitations: () => ReturnType;
    };
  }
}
