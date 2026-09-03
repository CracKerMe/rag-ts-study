import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface SearchMatch {
  from: number;
  to: number;
}

export interface SearchState {
  query: string;
  caseSensitive: boolean;
  matches: SearchMatch[];
  /** 当前聚焦的第几处；没有匹配时为 -1 */
  active: number;
}

const EMPTY: SearchState = { query: '', caseSensitive: false, matches: [], active: -1 };

export const searchPluginKey = new PluginKey<SearchState>('searchHighlight');

/**
 * 在文档里找出 query 的全部出现位置。
 *
 * 按 textblock 逐块匹配：块内 `textContent` 的字符偏移与 ProseMirror 位置是线性对应的，
 * 加上块起点 +1 就是绝对位置。块里混有行内原子节点（图片等）时这个对应会偏，
 * 但正文搜索的实际场景里几乎都是纯文本 + 标记，为此引入一套完整的位置映射不划算。
 * 匹配不跨块——跨段落的搜索词在编辑器里也没有明确的选中语义。
 */
export function findMatches(doc: PMNode, query: string, caseSensitive: boolean): SearchMatch[] {
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];

  const matches: SearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = caseSensitive ? node.textContent : node.textContent.toLowerCase();
    let at = text.indexOf(needle);
    while (at !== -1) {
      matches.push({ from: pos + 1 + at, to: pos + 1 + at + needle.length });
      at = text.indexOf(needle, at + needle.length);
    }
    return false;
  });
  return matches;
}

export function searchState(state: EditorState): SearchState {
  return searchPluginKey.getState(state) ?? EMPTY;
}

/**
 * 查找高亮层：只负责把匹配画出来，「查什么 / 现在停在第几处 / 怎么替换」由 FindBar 决定。
 * 与后台校对、AI 续写同一套分工——插件不做决策，只渲染状态。
 */
export const SearchHighlight = Extension.create({
  name: 'searchHighlight',

  addCommands() {
    return {
      setSearch:
        (query: string, caseSensitive: boolean) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(searchPluginKey, { type: 'set', query, caseSensitive }));
          return true;
        },
      setSearchActive:
        (index: number) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(searchPluginKey, { type: 'active', index }));
          return true;
        },
      clearSearch:
        () =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(searchPluginKey, { type: 'clear' }));
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<SearchState>({
        key: searchPluginKey,
        state: {
          init: () => EMPTY,
          apply(tr, prev) {
            const meta = tr.getMeta(searchPluginKey) as
              | { type: 'set'; query: string; caseSensitive: boolean }
              | { type: 'active'; index: number }
              | { type: 'clear' }
              | undefined;

            if (meta?.type === 'clear') return EMPTY;
            if (meta?.type === 'set') {
              const matches = findMatches(tr.doc, meta.query, meta.caseSensitive);
              return { query: meta.query, caseSensitive: meta.caseSensitive, matches, active: matches.length ? 0 : -1 };
            }
            if (meta?.type === 'active') {
              if (prev.matches.length === 0) return prev;
              const n = prev.matches.length;
              return { ...prev, active: ((meta.index % n) + n) % n };
            }
            // 文档变了就按新内容重算：位置映射能让旧高亮跟着漂，但漂完的结果可能
            // 已经不再匹配搜索词了（用户正在编辑的就是命中的那一处）
            if (tr.docChanged && prev.query) {
              const matches = findMatches(tr.doc, prev.query, prev.caseSensitive);
              return { ...prev, matches, active: matches.length === 0 ? -1 : Math.min(Math.max(prev.active, 0), matches.length - 1) };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            const self = searchPluginKey.getState(state);
            if (!self || self.matches.length === 0) return DecorationSet.empty;
            return DecorationSet.create(
              state.doc,
              self.matches.map((m, i) =>
                Decoration.inline(m.from, m.to, { class: i === self.active ? 'search-hit search-hit-active' : 'search-hit' }),
              ),
            );
          },
        },
      }),
    ];
  },
});

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    searchHighlight: {
      setSearch: (query: string, caseSensitive: boolean) => ReturnType;
      setSearchActive: (index: number) => ReturnType;
      clearSearch: () => ReturnType;
    };
  }
}
