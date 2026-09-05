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
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Typography from '@tiptap/extension-typography';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import CharacterCount from '@tiptap/extension-character-count';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { createLowlight } from 'lowlight';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { TrailingNode } from '@/features/editor/extensions/trailing-node';
import { DragHandle } from '@/features/editor/extensions/drag-handle';
import { FontSize } from '@/features/editor/extensions/font-size';
import { AiCompletion } from '@/features/editor/extensions/ai-completion';
import { AiSuggestion } from '@/features/editor/extensions/ai-suggestion';
import { Citation } from '@/features/editor/extensions/citation';
import { CitationStale } from '@/features/editor/extensions/citation-stale';
import { SearchHighlight } from '@/features/editor/extensions/search-highlight';
import { BackgroundLint } from '@/features/editor/extensions/background-lint';
import { sanitizePastedHTML } from '@/features/editor/lib/paste-sanitize';
import { $$, isModKey } from '@/lib/dom';

/**
 * ⌘⇧V（Windows 上 Ctrl+Shift+V）：下一次粘贴按纯文本处理。
 * 用「按键置位、粘贴时消费」的方式，是因为 paste 事件本身分不出用户按的是哪一组键。
 */
let plainPasteArmed = false;

export interface EditorHooks {
  onSelectionUpdate: () => void;
  onTransaction: () => void;
  onUpdate: () => void;
  onBlur: (event: FocusEvent) => void;
}

/**
 * 只注册这几种语言，不用 lowlight 的 common 全集：
 * common 会把 30 多种语言的语法定义打进首屏包（实测多出几百 KB），
 * 而这是个文档编辑器，代码块基本落在这几种里。
 */
const lowlight = createLowlight({
  bash, css, go, java, javascript, json, markdown, python, sql, typescript, xml, yaml,
});

export function createEditor(element: HTMLElement, hooks: EditorHooks): Editor {
  return new Editor({
    element,
    extensions: [
      // codeBlock 关掉换成带语法高亮的版本；其余 StarterKit 默认全留
      // （Markdown 输入规则 `# `、`- `、`1. `、`> `、``` 和整套排版快捷键都来自它）
      StarterKit.configure({ heading: { levels: [1, 2, 3] }, codeBlock: false }),
      CodeBlockLowlight.configure({ lowlight }),
      Underline,
      Subscript,
      Superscript,
      // 引用系统会用到上下标；破折号/省略号/箭头这些自动替换交给 Typography。
      // 智能引号刻意关掉：这是技术文档编辑器，正文里常出现路径、代码片段和参数名，
      // 把 " 换成 “ ” 会让复制出去的内容直接失效。
      Typography.configure({
        openDoubleQuote: false,
        closeDoubleQuote: false,
        openSingleQuote: false,
        closeSingleQuote: false,
      }),
      Link.configure({ openOnClick: false, autolink: true, linkOnPaste: true }),
      Image.configure({ inline: false, allowBase64: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // 列宽可拖：表格不能调列宽是这个编辑器和 Word / Docs 差距最明显的地方之一
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TextStyle,
      FontFamily,
      FontSize,
      Color,
      Highlight.configure({ multicolor: true }),
      CharacterCount,
      TrailingNode,
      DragHandle,
      /**
       * 空块提示。以前只有「文档第一段」有，现在文中任何空段落、空标题都给一句。
       *
       * 两条克制规则，否则提示会变成噪音：
       * - showOnlyCurrent 保持默认（true），只有光标所在的那个空块才提示；
       * - 嵌套段落（表格单元格里、列表项里、引用里）不提示 —— 一句「开始写作，
       *   或按 / 唤起命令…」塞进一个表格单元格里，比没有提示还糟。
       */
      Placeholder.configure({
        placeholder: ({ node, pos, editor }) => {
          if (node.type.name === 'heading') return `标题 ${node.attrs.level ?? 1}`;
          if (node.type.name !== 'paragraph') return '';
          return editor.state.doc.resolve(pos).depth === 0
            ? '开始写作，或按 / 唤起命令、按 ⌘⇧K 让 Agent 接手。'
            : '';
        },
      }),
      AiSuggestion,
      AiCompletion,
      Citation,
      CitationStale,
      BackgroundLint,
      SearchHighlight,
    ],
    content: '<p></p>',
    editorProps: {
      // 外部 HTML 的行内样式会被 TextStyle/FontFamily/FontSize/Color 照单全收，
      // 不清洗的话从 Word 粘一段进来就是一块 11pt Calibri，和文档排版对不上
      transformPastedHTML: (html) => sanitizePastedHTML(html),
      handleKeyDown: (_view, event) => {
        // 每次按键都重算：置位后如果用户没真的粘贴而是接着打字，标记要立刻失效，
        // 否则下一次普通 ⌘V 会莫名其妙丢掉格式
        plainPasteArmed = isModKey(event) && event.shiftKey && event.key.toLowerCase() === 'v';
        return false;
      },
      handlePaste: (view, event) => {
        if (!plainPasteArmed) return false;
        plainPasteArmed = false;
        const text = event.clipboardData?.getData('text/plain');
        if (!text) return false;
        // 交回给 ProseMirror 走「纯文本粘贴」这条路：它会按空行拆段落，
        // 比自己 insertText 一整坨（换行变成字面字符）正确得多
        view.pasteText(text);
        return true;
      },
    },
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
    taskList: () => editor.chain().focus().toggleTaskList().run(),
    subscript: () => editor.chain().focus().toggleSubscript().run(),
    superscript: () => editor.chain().focus().toggleSuperscript().run(),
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
