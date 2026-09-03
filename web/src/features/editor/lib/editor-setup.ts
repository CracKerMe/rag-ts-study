import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import Link from '@tiptap/extension-link';
import Image from '@tiptap/extension-image';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import TextAlign from '@tiptap/extension-text-align';
import TextStyle from '@tiptap/extension-text-style';
import FontFamily from '@tiptap/extension-font-family';
import Color from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import { FontSize } from '@/features/editor/extensions/font-size';
import { AiCompletion } from '@/features/editor/extensions/ai-completion';
import { AiSuggestion } from '@/features/editor/extensions/ai-suggestion';
import { Citation } from '@/features/editor/extensions/citation';
import { CitationStale } from '@/features/editor/extensions/citation-stale';
import { SearchHighlight } from '@/features/editor/extensions/search-highlight';
import { BackgroundLint } from '@/features/editor/extensions/background-lint';
import { $$ } from '@/lib/dom';

export interface EditorHooks {
  onSelectionUpdate: () => void;
  onTransaction: () => void;
  onUpdate: () => void;
  onBlur: (event: FocusEvent) => void;
}

export function createEditor(element: HTMLElement, hooks: EditorHooks): Editor {
  return new Editor({
    element,
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      Underline,
      Link.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
      Image.configure({ inline: false, allowBase64: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TextStyle,
      FontFamily,
      FontSize,
      Color,
      Highlight.configure({ multicolor: true }),
      Placeholder.configure({
        placeholder: ({ node }) =>
          node.type.name === 'paragraph'
            ? '开始写作，或按 / 唤起命令、按 ⌘K 让 Agent 接手。'
            : '',
      }),
      AiSuggestion,
      AiCompletion,
      Citation,
      CitationStale,
      BackgroundLint,
      SearchHighlight,
    ],
    content: '<p></p>',
    onSelectionUpdate: hooks.onSelectionUpdate,
    onTransaction: hooks.onTransaction,
    onUpdate: hooks.onUpdate,
    onBlur: ({ event }) => hooks.onBlur(event as FocusEvent),
  });
}

/** 工具栏命令表：data-cmd 属性即命令名 */
export function buildCommandMap(editor: Editor, helpers: { setLink: () => void; insertImage: () => void }) {
  return {
    undo: () => editor.chain().focus().undo().run(),
    redo: () => editor.chain().focus().redo().run(),
    paragraph: () => editor.chain().focus().setParagraph().run(),
    h1: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
    h2: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
    h3: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
    bold: () => editor.chain().focus().toggleBold().run(),
    italic: () => editor.chain().focus().toggleItalic().run(),
    underline: () => editor.chain().focus().toggleUnderline().run(),
    strike: () => editor.chain().focus().toggleStrike().run(),
    code: () => editor.chain().focus().toggleCode().run(),
    bulletList: () => editor.chain().focus().toggleBulletList().run(),
    orderedList: () => editor.chain().focus().toggleOrderedList().run(),
    blockquote: () => editor.chain().focus().toggleBlockquote().run(),
    codeBlock: () => editor.chain().focus().toggleCodeBlock().run(),
    horizontalRule: () => editor.chain().focus().setHorizontalRule().run(),
    alignLeft: () => editor.chain().focus().setTextAlign('left').run(),
    alignCenter: () => editor.chain().focus().setTextAlign('center').run(),
    alignRight: () => editor.chain().focus().setTextAlign('right').run(),
    alignJustify: () => editor.chain().focus().setTextAlign('justify').run(),
    link: helpers.setLink,
    image: helpers.insertImage,
    table: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    addRowBefore: () => editor.chain().focus().addRowBefore().run(),
    addRowAfter: () => editor.chain().focus().addRowAfter().run(),
    addColumnBefore: () => editor.chain().focus().addColumnBefore().run(),
    addColumnAfter: () => editor.chain().focus().addColumnAfter().run(),
    deleteRow: () => editor.chain().focus().deleteRow().run(),
    deleteColumn: () => editor.chain().focus().deleteColumn().run(),
    deleteTable: () => editor.chain().focus().deleteTable().run(),
    clearFormat: () => editor.chain().focus().unsetAllMarks().clearNodes().run(),
  } as Record<string, () => void>;
}

/**
 * 这些命令会弹出自己的输入界面，焦点归它们自己管。
 * 点完还无脑 editor.commands.focus() 的话，弹窗刚拿到的焦点会被立刻抢走，
 * 用户得再点一次输入框才能打字。
 */
const OWNS_FOCUS = new Set(['link', 'image']);

export function bindToolbar(toolbar: HTMLElement, editor: Editor, cmdMap: Record<string, () => void>): () => void {
  $$<HTMLButtonElement>('button[data-cmd]', toolbar).forEach((btn) => {
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.cmd;
      if (cmd && cmdMap[cmd]) cmdMap[cmd]();
      if (!cmd || !OWNS_FOCUS.has(cmd)) editor.commands.focus();
    });
  });

  return function refresh(): void {
    const active: Record<string, boolean> = {
      paragraph: editor.isActive('paragraph'),
      h1: editor.isActive('heading', { level: 1 }),
      h2: editor.isActive('heading', { level: 2 }),
      h3: editor.isActive('heading', { level: 3 }),
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      underline: editor.isActive('underline'),
      strike: editor.isActive('strike'),
      code: editor.isActive('code'),
      bulletList: editor.isActive('bulletList'),
      orderedList: editor.isActive('orderedList'),
      blockquote: editor.isActive('blockquote'),
      codeBlock: editor.isActive('codeBlock'),
      alignLeft: editor.isActive({ textAlign: 'left' }),
      alignCenter: editor.isActive({ textAlign: 'center' }),
      alignRight: editor.isActive({ textAlign: 'right' }),
      alignJustify: editor.isActive({ textAlign: 'justify' }),
      link: editor.isActive('link'),
      table: editor.isActive('table'),
    };
    $$<HTMLButtonElement>('button[data-cmd]', toolbar).forEach((btn) => {
      const cmd = btn.dataset.cmd;
      if (!cmd || !(cmd in active)) return;
      btn.classList.toggle('active', active[cmd]);
      // 高亮是给眼睛看的，aria-pressed 是给读屏软件看的，两者必须同步
      btn.setAttribute('aria-pressed', String(active[cmd]));
    });
  };
}
