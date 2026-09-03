import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { DOMParser, Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { addCitationMark, type CitationSource } from '@/features/editor/extensions/citation';

export type SuggestionKind = 'replace' | 'insert' | 'delete';

export interface Suggestion {
  id: string;
  kind: SuggestionKind;
  /** 原文范围 [oldFrom, oldTo)；insert 时二者相等 */
  oldFrom: number;
  oldTo: number;
  /** 新文范围 [newFrom, newTo)；delete 时二者相等 */
  newFrom: number;
  newTo: number;
  original: string;
  replacement: string;
  /** Agent 给出的修改理由 */
  reason?: string;
  /** 来源标签，如 'agent' / 'quick:polish' */
  origin?: string;
  /** 候选写法的 HTML（含当前正在展示的这个），供 cycleSuggestionVariant 循环切换 */
  variantsHtml?: string[];
  /** variantsHtml 中当前展示的下标 */
  variantIndex?: number;
  /** 这处改动依据的知识库来源；Accept 时给新文范围打上引用角标 */
  sources?: CitationSource[];
}

export interface AiSuggestionStorage {
  items: Suggestion[];
}

const STORAGE_KEY = 'aiSuggestion';
export const aiSuggestionPluginKey = new PluginKey<PluginState>(STORAGE_KEY);

interface PluginState {
  items: Suggestion[];
}

/**
 * 建议位置随文档编辑自动跟随。
 *
 * 早期实现把绝对位置存在 storage 里、accept/reject 时手工给"其他建议"加减偏移量，
 * 一旦用户在建议之间手动打字就会错位。这里改为把建议放进 plugin state，
 * 每个事务用 tr.mapping 重新映射：from 用 assoc=1、to 用 assoc=-1，
 * 使得恰好落在边界上的插入留在范围之外，范围只跟随内容本身。
 */
function mapItems(items: Suggestion[], tr: Transaction): Suggestion[] {
  return items.map((s) => ({
    ...s,
    oldFrom: tr.mapping.map(s.oldFrom, 1),
    oldTo: tr.mapping.map(s.oldTo, -1),
    newFrom: tr.mapping.map(s.newFrom, 1),
    newTo: tr.mapping.map(s.newTo, -1),
  }));
}

function getItems(state: EditorState): Suggestion[] {
  return aiSuggestionPluginKey.getState(state)?.items ?? [];
}

/**
 * 采纳时把"这段是依据哪些资料写的"钉进正文。
 *
 * 只标新文范围：原文马上要被删掉，delete 类提案压根没有新文。
 * 必须在删除原文之前调用——addMark 不改变文档坐标，而删除会，先标后删两边位置都还是对的。
 */
function markAcceptedSources(tr: Transaction, schema: Schema, item: Suggestion): void {
  if (!item.sources || item.sources.length === 0) return;
  if (item.newTo <= item.newFrom || item.newTo > tr.doc.content.size) return;
  addCitationMark(tr, schema, item.newFrom, item.newTo, item.sources);
}

export interface ProposeEditParams {
  kind: SuggestionKind;
  /** 原文范围（replace / delete 必填；insert 时 from === to，表示插入点） */
  from: number;
  to: number;
  /** 新内容（HTML 字符串）；delete 时忽略 */
  html?: string;
  /** true = 作为独立块插入（新段落/标题/列表）；false = 行内替换 */
  block?: boolean;
  reason?: string;
  origin?: string;
  id?: string;
  /** 该处改动的其他候选写法（HTML），不含当前这个 */
  extraVariantsHtml?: string[];
  /** 这处改动依据的知识库来源，Accept 时落成正文里的引用角标 */
  sources?: CitationSource[];
}

/**
 * 把 HTML 片段解析成可插入的 Fragment。
 *
 * 行内替换时不能直接插入解析出来的 <p>，否则会在段落中间劈出新段落；
 * 这里把每个块级节点的 inline 内容摊平后拼接，块与块之间补一个空格。
 */
function buildFragment(schema: Schema, html: string, block: boolean): Fragment {
  const dom = document.createElement('div');
  dom.innerHTML = html;
  // 块级内容（如 markdown-it 渲染的多段 Markdown）在标签之间夹着换行文本节点；
  // preserveWhitespace:'full' 会把这些换行原样保留，解析成一堆只有 "\n" 的空段落。
  // 行内替换走的是单行文本，不涉及标签间换行，用 'full' 保留原有空格更安全。
  const parsed = DOMParser.fromSchema(schema).parse(dom, { preserveWhitespace: block ? false : 'full' });
  if (block) return parsed.content;

  const inline: PMNode[] = [];
  parsed.content.forEach((node) => {
    if (node.isInline || node.isText) {
      inline.push(node);
      return;
    }
    if (inline.length > 0) inline.push(schema.text(' '));
    node.content.forEach((child) => {
      if (child.isInline || child.isText) inline.push(child);
    });
  });
  if (inline.length === 0) {
    const text = dom.textContent ?? '';
    return text ? Fragment.from(schema.text(text)) : Fragment.empty;
  }
  return Fragment.fromArray(inline);
}

export const AiSuggestion = Extension.create<Record<string, never>, AiSuggestionStorage>({
  name: STORAGE_KEY,

  addStorage() {
    return { items: [] };
  },

  addCommands() {
    return {
      /**
       * 一步完成：在同一个事务里插入新内容并登记建议。
       * 单事务保证插入结果与建议记录的位置永远一致，也让整次提案在 undo 栈里是一步。
       */
      proposeEdit:
        (params: ProposeEditParams) =>
        ({ tr, state, dispatch }) => {
          const docSize = state.doc.content.size;
          const from = Math.max(0, Math.min(params.from, docSize));
          const to = Math.max(from, Math.min(params.to, docSize));
          // delete 若无内容可删是真正的空操作，直接拒绝；
          // replace 的原文范围为空（例如目标块是空段落）时其实等价于 insert，不应被拒绝——
          // 这正是"空文档首次生成"最常见的形态：整块替换一个空段落。
          if (params.kind === 'delete' && from >= to) return false;

          const id = params.id ?? `sug-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const original = params.kind === 'insert' ? '' : state.doc.textBetween(from, to, '\n');

          let newFrom = to;
          let newTo = to;
          let replacement = '';

          if (params.kind !== 'delete') {
            const html = params.html ?? '';
            const fragment = buildFragment(state.schema, html, params.block ?? false);
            if (fragment.size === 0) return false;
            // replace: 新文紧跟在原文之后；insert: 直接落在插入点
            const at = params.kind === 'insert' ? from : to;
            tr.insert(at, fragment);
            newFrom = at;
            newTo = at + fragment.size;
            replacement = tr.doc.textBetween(newFrom, newTo, '\n');
          }

          const item: Suggestion = {
            id,
            kind: params.kind,
            oldFrom: params.kind === 'insert' ? from : from,
            oldTo: params.kind === 'insert' ? from : to,
            newFrom,
            newTo,
            original,
            replacement,
            reason: params.reason,
            origin: params.origin,
            sources: params.sources && params.sources.length > 0 ? params.sources : undefined,
            variantsHtml:
              params.extraVariantsHtml && params.extraVariantsHtml.length > 0
                ? [params.html ?? '', ...params.extraVariantsHtml]
                : undefined,
            variantIndex: 0,
          };
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'add', item }));
          return true;
        },

      acceptSuggestion:
        (id: string) =>
        ({ tr, state, dispatch }) => {
          const item = getItems(state).find((s) => s.id === id);
          if (!item) return false;
          // 采纳 = 保留新文、删掉原文
          markAcceptedSources(tr, state.schema, item);
          if (item.oldTo > item.oldFrom && item.oldTo <= state.doc.content.size) {
            tr.delete(item.oldFrom, item.oldTo);
          }
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'remove', id }));
          return true;
        },

      rejectSuggestion:
        (id: string) =>
        ({ tr, state, dispatch }) => {
          const item = getItems(state).find((s) => s.id === id);
          if (!item) return false;
          // 拒绝 = 保留原文、删掉新文
          if (item.newTo > item.newFrom && item.newTo <= state.doc.content.size) {
            tr.delete(item.newFrom, item.newTo);
          }
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'remove', id }));
          return true;
        },

      /** 切到下一个候选写法：删掉当前新文，插入下一个候选的渲染结果，更新建议记录 */
      cycleSuggestionVariant:
        (id: string) =>
        ({ tr, state, dispatch }) => {
          const item = getItems(state).find((s) => s.id === id);
          if (!item || !item.variantsHtml || item.variantsHtml.length < 2) return false;
          const nextIndex = ((item.variantIndex ?? 0) + 1) % item.variantsHtml.length;
          const html = item.variantsHtml[nextIndex];
          if (html === undefined) return false;
          const fragment = buildFragment(state.schema, html, false);
          if (item.newTo > item.newFrom && item.newTo <= state.doc.content.size) tr.delete(item.newFrom, item.newTo);
          if (fragment.size > 0) tr.insert(item.newFrom, fragment);
          const newTo = item.newFrom + fragment.size;
          const updated: Suggestion = {
            ...item,
            newTo,
            replacement: tr.doc.textBetween(item.newFrom, newTo, '\n'),
            variantIndex: nextIndex,
          };
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'update', id, item: updated }));
          return true;
        },

      /** 采纳前二次编辑候选文本：删旧插新，同 cycleSuggestionVariant 的落位方式，但内容来自用户手改的纯文本 */
      updateSuggestionText:
        (id: string, text: string) =>
        ({ tr, state, dispatch }) => {
          const item = getItems(state).find((s) => s.id === id);
          if (!item) return false;
          if (item.newTo > item.newFrom && item.newTo <= state.doc.content.size) tr.delete(item.newFrom, item.newTo);
          if (text) tr.insertText(text, item.newFrom);
          const newTo = item.newFrom + text.length;
          // 手改后原候选写法不再对应当前文本，清空 variantsHtml 避免「换一种写法」把手改内容覆盖掉
          const updated: Suggestion = { ...item, newTo, replacement: text, variantsHtml: undefined, variantIndex: undefined };
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'update', id, item: updated }));
          return true;
        },

      acceptAllSuggestions:
        () =>
        ({ tr, state, dispatch }) => {
          const items = getItems(state);
          if (items.length === 0) return true;
          // 打标要在所有删除之前做完：删一处会让其余提案记录的坐标失效
          for (const s of items) markAcceptedSources(tr, state.schema, s);
          // 从后往前删，避免前面的删除让后面的位置失效
          for (const s of [...items].sort((a, b) => b.oldFrom - a.oldFrom)) {
            if (s.oldTo > s.oldFrom && s.oldTo <= state.doc.content.size) tr.delete(s.oldFrom, s.oldTo);
          }
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'clear' }));
          return true;
        },

      rejectAllSuggestions:
        () =>
        ({ tr, state, dispatch }) => {
          const items = getItems(state);
          if (items.length === 0) return true;
          for (const s of [...items].sort((a, b) => b.newFrom - a.newFrom)) {
            if (s.newTo > s.newFrom && s.newTo <= state.doc.content.size) tr.delete(s.newFrom, s.newTo);
          }
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'clear' }));
          return true;
        },

      /** 批量采纳指定子集（不是全部）：同 acceptAllSuggestions 的单事务/从后往前删手法，只是先按 id 过滤 */
      acceptSuggestions:
        (ids: string[]) =>
        ({ tr, state, dispatch }) => {
          const idSet = new Set(ids);
          const items = getItems(state).filter((s) => idSet.has(s.id));
          if (items.length === 0) return false;
          for (const s of items) markAcceptedSources(tr, state.schema, s);
          for (const s of [...items].sort((a, b) => b.oldFrom - a.oldFrom)) {
            if (s.oldTo > s.oldFrom && s.oldTo <= state.doc.content.size) tr.delete(s.oldFrom, s.oldTo);
          }
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'removeMany', ids: [...idSet] }));
          return true;
        },

      /** 批量拒绝指定子集，手法同上但方向相反（保原文、删新文） */
      rejectSuggestions:
        (ids: string[]) =>
        ({ tr, state, dispatch }) => {
          const idSet = new Set(ids);
          const items = getItems(state).filter((s) => idSet.has(s.id));
          if (items.length === 0) return false;
          for (const s of [...items].sort((a, b) => b.newFrom - a.newFrom)) {
            if (s.newTo > s.newFrom && s.newTo <= state.doc.content.size) tr.delete(s.newFrom, s.newTo);
          }
          if (dispatch) dispatch(tr.setMeta(aiSuggestionPluginKey, { kind: 'removeMany', ids: [...idSet] }));
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    const ext = this;
    return [
      new Plugin<PluginState>({
        key: aiSuggestionPluginKey,
        state: {
          init: () => ({ items: [] }),
          apply: (tr, prev) => {
            let items = tr.docChanged ? mapItems(prev.items, tr) : prev.items;
            const meta = tr.getMeta(aiSuggestionPluginKey) as
              | { kind: 'add'; item: Suggestion }
              | { kind: 'remove'; id: string }
              | { kind: 'removeMany'; ids: string[] }
              | { kind: 'update'; id: string; item: Suggestion }
              | { kind: 'clear' }
              | undefined;
            if (meta?.kind === 'add') items = [...items, meta.item];
            else if (meta?.kind === 'remove') items = items.filter((s) => s.id !== meta.id);
            else if (meta?.kind === 'removeMany') {
              const idSet = new Set(meta.ids);
              items = items.filter((s) => !idSet.has(s.id));
            }
            // 'update' 的 item 已经是基于本次事务后的文档位置直接算出来的，不能再用 mapItems 二次映射
            // （上面 mapItems 对它算出的是"删旧插新"之前的旧位置），直接整条替换掉。
            else if (meta?.kind === 'update') items = items.map((s) => (s.id === meta.id ? meta.item : s));
            else if (meta?.kind === 'clear') items = [];
            // storage 是给外部（UI 层）读的只读镜像
            ext.storage.items = items;
            return { items };
          },
        },
        props: {
          decorations(state) {
            const ps = aiSuggestionPluginKey.getState(state);
            if (!ps || ps.items.length === 0) return DecorationSet.empty;
            const docSize = state.doc.content.size;
            const decos: Decoration[] = [];
            for (const s of ps.items) {
              if (s.oldTo > s.oldFrom && s.oldTo <= docSize) {
                decos.push(
                  Decoration.inline(s.oldFrom, s.oldTo, {
                    class: 'ai-strike',
                    'data-suggestion-id': s.id,
                    'data-side': 'old',
                  }),
                );
              }
              if (s.newTo > s.newFrom && s.newTo <= docSize) {
                decos.push(
                  Decoration.inline(s.newFrom, s.newTo, {
                    class: 'ai-add',
                    'data-suggestion-id': s.id,
                    'data-side': 'new',
                  }),
                );
              }
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

/** 读取当前所有建议（按文档顺序） */
export function listSuggestions(editor: { state: EditorState }): Suggestion[] {
  const items = aiSuggestionPluginKey.getState(editor.state)?.items ?? [];
  return [...items].sort((a, b) => a.oldFrom - b.oldFrom || a.newFrom - b.newFrom);
}

/** 找到光标/选区当前所处的建议 */
export function suggestionAt(items: Suggestion[], from: number, to: number): Suggestion | undefined {
  const inside = (s: Suggestion, p: number): boolean =>
    (p >= s.oldFrom && p <= s.oldTo) || (p >= s.newFrom && p <= s.newTo);
  return items.find((s) => inside(s, from) || inside(s, to) || (from <= s.oldFrom && to >= s.newTo));
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    aiSuggestion: {
      proposeEdit: (params: ProposeEditParams) => ReturnType;
      acceptSuggestion: (id: string) => ReturnType;
      rejectSuggestion: (id: string) => ReturnType;
      cycleSuggestionVariant: (id: string) => ReturnType;
      updateSuggestionText: (id: string, text: string) => ReturnType;
      acceptAllSuggestions: () => ReturnType;
      rejectAllSuggestions: () => ReturnType;
      acceptSuggestions: (ids: string[]) => ReturnType;
      rejectSuggestions: (ids: string[]) => ReturnType;
    };
  }
}

export type { Suggestion as AiSuggestionItem };
