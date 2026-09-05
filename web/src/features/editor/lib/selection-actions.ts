import type { Editor } from '@tiptap/core';
import { scanBlocks, selectionInfo } from '@/features/editor/lib/blocks';

/** 选区上下文：驱动浮窗 / ⌘⇧K 面板动态展开哪些动作 */
export interface SelectionContext {
  text: string;
  length: number;
  wordCount: number;
  blockTypes: Set<string>;
  /** 选区是否只落在一个顶层块内（跨块时「直接编辑」按钮会被禁用） */
  isSingleBlock: boolean;
  hasLink: boolean;
  hasCode: boolean;
}

/** 粗略按空白 / 中英文标点切词，只用来区分「单词级」vs「段落级」选区 */
function countWords(text: string): number {
  return text.split(/[\s,.!?;:，。！？；：、]+/).filter(Boolean).length;
}

export function getSelectionContext(editor: Editor): SelectionContext | null {
  const ranges = scanBlocks(editor);
  const sel = selectionInfo(editor, ranges);
  if (!sel) return null;

  const { from, to } = editor.state.selection;
  const blockTypes = new Set(ranges.filter((b) => sel.blockIds.includes(b.id)).map((b) => b.type));

  let hasLink = false;
  let hasCode = false;
  editor.state.doc.nodesBetween(from, to, (node) => {
    if (!node.isText) return true;
    for (const mark of node.marks) {
      if (mark.type.name === 'link') hasLink = true;
      if (mark.type.name === 'code') hasCode = true;
    }
    return true;
  });
  if (blockTypes.has('codeBlock')) hasCode = true;

  const text = sel.text.trim();
  return {
    text,
    length: text.length,
    wordCount: countWords(text),
    blockTypes,
    isSingleBlock: sel.blockIds.length === 1,
    hasLink,
    hasCode,
  };
}

export interface SelectionAction {
  id: string;
  /** ⌘⇧K 面板里的完整文案 */
  label: string;
  /** 浮窗按钮的短文案，缺省用 label */
  shortLabel?: string;
  hint: string;
  prompt?: string;
  mode?: 'ask' | 'agent';
  /** 需要有选区才展示（面板里没有选区时隐藏） */
  needsSelection?: boolean;
  surface: Array<'bubble' | 'palette'>;
  /** 按选区上下文进一步过滤；不设置则只受 needsSelection / surface 约束 */
  when?: (ctx: SelectionContext) => boolean;
}

/**
 * 统一动作配置：浮窗（SelectionBubble）与 ⌘⇧K 面板（CommandPalette）共用同一份数据，
 * 通过 `surface` 控制在哪展示、`when` 控制何时展示，避免两处各写一份快捷指令。
 */
export const SELECTION_ACTIONS: SelectionAction[] = [
  {
    id: 'polish',
    label: '润色选中内容',
    shortLabel: '润色',
    hint: '保持原意，优化措辞与句式',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    prompt: '润色我选中的这段文字，保持原意不变，优化措辞、句式与流畅度。',
  },
  {
    id: 'expand',
    label: '扩写选中内容',
    shortLabel: '扩写',
    hint: '结合知识库补充细节与论证',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.wordCount > 3,
    prompt: '扩写我选中的这段文字，先检索知识库补充可靠细节与论证，再给出修改建议。',
  },
  {
    id: 'shorten',
    label: '精简选中内容',
    shortLabel: '精简',
    hint: '压缩冗余，保留核心结论',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.wordCount > 3,
    prompt: '精简我选中的这段文字，去掉冗余表达，保留核心信息与结论。',
  },
  {
    id: 'translate',
    label: '翻译成英文',
    shortLabel: '翻译',
    hint: '选中内容译为地道英文',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    prompt: '把我选中的这段文字翻译成地道的英文。',
  },
  {
    id: 'fix-selection',
    label: '纠错选中内容',
    shortLabel: '纠错',
    hint: '修正错别字、语法、标点',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    prompt: '修正我选中的这段文字中的错别字、语法、标点问题，不改变原意。',
  },
  {
    id: 'explain-code',
    label: '解释这段代码',
    shortLabel: '解释代码',
    hint: '说明代码作用与关键逻辑',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.hasCode,
    prompt: '解释我选中的这段代码的作用与关键逻辑，指出潜在问题（如果有）。',
  },
  {
    id: 'check-link',
    label: '检查链接',
    shortLabel: '查链接',
    hint: '核对链接地址与描述是否匹配',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.hasLink,
    prompt: '检查我选中内容里的链接，核对链接地址与描述文字是否匹配、是否有效。',
  },
  {
    id: 'to-bullet-list',
    label: '转换为要点列表',
    shortLabel: '转列表',
    hint: '把这段文字拆成要点式列表',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.wordCount > 3,
    prompt: '把我选中的这段文字改写成要点式列表（bullet list），每条要点保留关键信息，不要遗漏原意。',
  },
  {
    id: 'gen-heading',
    label: '生成标题',
    shortLabel: '生成标题',
    hint: '根据这段内容拟一个小标题',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.isSingleBlock,
    prompt: '根据我选中的这段内容，拟一个简洁准确的小标题，并插入到这段内容之前。',
  },
  {
    id: 'to-table',
    label: '格式化为表格',
    shortLabel: '转表格',
    hint: '把结构化内容整理成表格',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.wordCount > 3,
    prompt: '把我选中的这段内容整理成 Markdown 表格（如果内容本身适合表格呈现），保留关键字段。',
  },
  {
    id: 'define-term',
    label: '查释义 / 找同义词',
    shortLabel: '释义',
    hint: '解释这个词并给出同义替换',
    needsSelection: true,
    surface: ['bubble', 'palette'],
    when: (ctx) => ctx.wordCount <= 3,
    prompt: '解释我选中的这个词/短语的含义，并给出 2-3 个同义替换建议。',
  },
  {
    id: 'fix',
    label: '全文纠错',
    hint: '扫描错别字、语法与标点',
    surface: ['palette'],
    prompt: '通读全文，逐块检查错别字、语病、标点与数字单位问题，对每一处问题分别提出最小改动的修改建议。',
  },
  {
    id: 'consistency',
    label: '对齐知识库口径',
    hint: '检索既往文档核对术语与事实',
    surface: ['palette'],
    prompt: '通读全文，用知识库检索核对其中的术语、数据与事实口径，找出与既往资料不一致的地方并逐处提出修改建议。',
  },
  {
    id: 'outline',
    label: '优化结构',
    hint: '补小标题、调整段落顺序',
    surface: ['palette'],
    prompt: '分析全文结构，指出层次不清或缺少小标题的地方，并提出具体的插入/改写建议。',
  },
  {
    id: 'summary',
    label: '生成摘要并插入开头',
    hint: '在文首插入 TL;DR',
    surface: ['palette'],
    prompt: '通读全文后写一段 3–5 句的摘要，作为新段落插入到文档最前面。',
  },
  { id: 'ask', label: '就本文提问', hint: '只读模式，不改文档', surface: ['palette'], mode: 'ask' },
];

/** 按展示面 + 当前选区上下文筛出应该展示的动作，保持配置顺序 */
export function actionsFor(surface: 'bubble' | 'palette', ctx: SelectionContext | null): SelectionAction[] {
  return SELECTION_ACTIONS.filter((a) => {
    if (!a.surface.includes(surface)) return false;
    if (a.needsSelection && !ctx) return false;
    if (a.when && (!ctx || !a.when(ctx))) return false;
    return true;
  });
}
