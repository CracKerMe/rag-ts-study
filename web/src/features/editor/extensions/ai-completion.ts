import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { addCitationMark, type CitationSource } from '@/features/editor/extensions/citation';

export interface Completion {
  /** 待插入的续写文本 */
  text: string;
  /** 插入位置（触发时的光标位置） */
  pos: number;
  /** 有依据时才非空；采纳后会给插入的文字打上引用锚点，供悬停查看具体来源 */
  sources?: CitationSource[];
}

/**
 * 找出续写文本里「值得先接受的一小段」的切分点：优先切到第一个空格（英文按词）
 * 或第一个中/英文标点（中文按小句）之后，两者都没有就整段一起接受——
 * 短续写本来也没必要拆。
 */
function firstAcceptChunk(text: string): string {
  const punctIdx = text.search(/[，。！？；、,.!?;]/);
  const spaceIdx = text.indexOf(' ');
  const cuts = [punctIdx >= 0 ? punctIdx + 1 : -1, spaceIdx >= 0 ? spaceIdx + 1 : -1].filter((n) => n > 0);
  if (cuts.length === 0) return text;
  return text.slice(0, Math.min(...cuts));
}

export const aiCompletionPluginKey = new PluginKey<Completion | null>('aiCompletion');

/**
 * 行内自动续写的"幽灵文字"。
 *
 * 与 AiSuggestion（编辑提案）刻意分开：提案是 Agent 的正式产出，要进审阅流、要留痕；
 * 续写只是打字间隙的一次猜测，随手一敲就该消失，绝不能污染文档或审阅队列。
 * 因此它同样只用 Decoration 呈现，且**任何文档改动或光标移动都直接作废**——
 * 不做位置映射，因为一个"猜下一句"的建议在上下文变了之后本就不该继续有效。
 */
export const AiCompletion = Extension.create({
  name: 'aiCompletion',
  // 优先级高于 StarterKit，Tab 才能先被续写接管（没有续写时再交还给列表缩进）
  priority: 1000,

  addCommands() {
    return {
      setCompletion:
        (completion: Completion) =>
        ({ tr, dispatch }) => {
          if (!completion.text) return false;
          if (dispatch) dispatch(tr.setMeta(aiCompletionPluginKey, completion));
          return true;
        },

      clearCompletion:
        () =>
        ({ tr, state, dispatch }) => {
          if (!aiCompletionPluginKey.getState(state)) return false;
          if (dispatch) dispatch(tr.setMeta(aiCompletionPluginKey, null));
          return true;
        },

      /** Tab / 点击幽灵文字：把续写真正写进文档，光标落到末尾 */
      acceptCompletion:
        () =>
        ({ tr, state, dispatch }) => {
          const current = aiCompletionPluginKey.getState(state);
          if (!current) return false;
          const pos = Math.min(current.pos, state.doc.content.size);
          if (dispatch) {
            tr.insertText(current.text, pos);
            const end = pos + current.text.length;
            if (current.sources?.length) addCitationMark(tr, state.schema, pos, end, current.sources);
            tr.setSelection(TextSelection.near(tr.doc.resolve(end)));
            // 同一个事务里清掉，避免"已插入但幽灵还在"的一帧闪烁
            dispatch(tr.setMeta(aiCompletionPluginKey, null).setMeta('aiCompletionAccepted', true));
          }
          return true;
        },

      /**
       * ⌘→：只接受续写的第一小段（一个词 / 一个短句），剩余部分继续以幽灵文字展示。
       * 全部接受完的那一次仍然打上 aiCompletionAccepted，语义上和一次性 Tab 采纳等价。
       */
      acceptCompletionPartial:
        () =>
        ({ tr, state, dispatch }) => {
          const current = aiCompletionPluginKey.getState(state);
          if (!current) return false;
          const chunk = firstAcceptChunk(current.text);
          const rest = current.text.slice(chunk.length);
          const pos = Math.min(current.pos, state.doc.content.size);
          if (dispatch) {
            tr.insertText(chunk, pos);
            const newPos = pos + chunk.length;
            if (current.sources?.length) addCitationMark(tr, state.schema, pos, newPos, current.sources);
            tr.setSelection(TextSelection.near(tr.doc.resolve(newPos)));
            if (rest) {
              tr.setMeta(aiCompletionPluginKey, { text: rest, pos: newPos, sources: current.sources });
            } else {
              tr.setMeta(aiCompletionPluginKey, null).setMeta('aiCompletionAccepted', true);
            }
            dispatch(tr);
          }
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      // 返回 false 时快捷键继续下传：没有续写时 Tab 仍然是列表缩进。
      // 组字中直接让开：部分输入法用 Tab 翻候选页
      Tab: () => (this.editor.view.composing ? false : this.editor.commands.acceptCompletion()),
      // 没有续写时让出默认的「移到行尾」行为——只在幽灵文字展示时才拦截
      'Mod-ArrowRight': () =>
        currentCompletion(this.editor) ? this.editor.commands.acceptCompletionPartial() : false,
      // Escape 不在这里拦：它由 main.ts 的"逐层收起"统一排序，
      // 两处都处理会导致同一次 Esc 既关幽灵文字又顺手收起别的浮层
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<Completion | null>({
        key: aiCompletionPluginKey,
        state: {
          init: () => null,
          apply: (tr, prev) => {
            const meta = tr.getMeta(aiCompletionPluginKey) as Completion | null | undefined;
            if (meta !== undefined) return meta;
            // 上下文一变，这条猜测就过期了：不映射、不保留
            if (tr.docChanged || tr.selectionSet) return null;
            return prev;
          },
        },
        props: {
          decorations(state) {
            const current = aiCompletionPluginKey.getState(state);
            if (!current) return DecorationSet.empty;
            const pos = Math.min(current.pos, state.doc.content.size);
            const widget = Decoration.widget(
              pos,
              (view) => {
                const span = document.createElement('span');
                span.className = 'ai-ghost';
                // 幽灵文字不属于文档，必须挡在 contenteditable 之外，
                // 否则光标能走进去、选中它、甚至把它当正文一起复制走
                span.contentEditable = 'false';
                span.setAttribute('data-hint', 'Tab');
                span.textContent = current.text;
                // 点一下也算采纳——比强迫用户去够 Tab 更直觉
                span.addEventListener('mousedown', (e) => {
                  e.preventDefault();
                  const clickTr = view.state.tr.insertText(current.text, pos);
                  if (current.sources?.length) {
                    addCitationMark(clickTr, view.state.schema, pos, pos + current.text.length, current.sources);
                  }
                  view.dispatch(clickTr.setMeta(aiCompletionPluginKey, null).setMeta('aiCompletionAccepted', true));
                  view.focus();
                });
                return span;
              },
              { side: 1, ignoreSelection: true },
            );
            return DecorationSet.create(state.doc, [widget]);
          },
        },
      }),
    ];
  },
});

/** 当前是否有幽灵文字在展示 */
export function currentCompletion(editor: { state: EditorState }): Completion | null {
  return aiCompletionPluginKey.getState(editor.state) ?? null;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    aiCompletion: {
      setCompletion: (completion: Completion) => ReturnType;
      clearCompletion: () => ReturnType;
      acceptCompletion: () => ReturnType;
      acceptCompletionPartial: () => ReturnType;
    };
  }
}
