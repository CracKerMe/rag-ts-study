import type { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { DocBlock, EditProposal } from '@/types/agent';

/** 块在文档中的位置（PM 绝对坐标） */
export interface BlockRange {
  id: number;
  type: string;
  text: string;
  /** 节点起点（节点本身的位置） */
  pos: number;
  /** 节点内容的起点 / 终点 */
  from: number;
  to: number;
  /** 节点结束后的位置（= pos + nodeSize），用于块间插入 */
  end: number;
}

/**
 * 把编辑器文档摊平成「块」。
 *
 * 只取顶层节点：段落、标题、列表、引用、代码块、表格各算一块。
 * Agent 用块序号（数组下标）作为唯一坐标系，避免向模型暴露脆弱的字符偏移量。
 */
export function scanBlocks(editor: Editor): BlockRange[] {
  const blocks: BlockRange[] = [];
  const doc = editor.state.doc;
  doc.forEach((node: PMNode, offset: number, index: number) => {
    blocks.push({
      id: index,
      type: node.type.name,
      text: node.textContent,
      pos: offset,
      from: offset + 1,
      to: offset + node.nodeSize - 1,
      end: offset + node.nodeSize,
    });
  });
  return blocks;
}

/** 转成发给服务端的精简结构（空块也保留，保证序号与编辑器一一对应） */
export function toDocBlocks(editor: Editor, ranges = scanBlocks(editor)): DocBlock[] {
  return ranges.map((b) => {
    const node = editor.state.doc.maybeChild(b.id);
    const level = node?.attrs?.level;
    return {
      id: b.id,
      type: b.type,
      level: typeof level === 'number' ? level : undefined,
      text: b.text,
    };
  });
}

/**
 * 当前选区覆盖了哪些块 + 选中的纯文本。
 *
 * `ranges` 刻意不写成默认参数：默认参数会在函数体执行**之前**求值，
 * 于是「光标态直接 return null」这条快路径也会先做一次全文 scanBlocks。
 * 这个函数在每次按键、每次选区变化时都被调用，多出来的全文遍历直接体现为打字掉帧。
 */
export function selectionInfo(editor: Editor, ranges?: BlockRange[]): { blockIds: number[]; text: string } | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  const text = editor.state.doc.textBetween(from, to, '\n');
  if (!text.trim()) return null;
  const blockIds = (ranges ?? scanBlocks(editor)).filter((b) => b.to > from && b.from < to).map((b) => b.id);
  return { blockIds, text };
}

export interface ResolvedTarget {
  /** 编辑目标在文档中的范围 */
  from: number;
  to: number;
  /** 命中的块；文档为空时插入操作没有可锚定的块 */
  block: BlockRange | null;
  /** 被替换/删除的原文 */
  original: string;
  /** 是否为块级操作（整块替换 / 插入独立块 / 删除整块） */
  block_level: boolean;
}

/**
 * 在当前文档里挑出提案指向的块。
 *
 * 提案是流式到达的，前一条落成 diff 后文档就变了：块序号会因块级插入而整体后移，
 * 块正文会因行内替换而混入新文。所以这里不做"精确命中或放弃"，而是按可信度打分：
 * 正文与快照完全一致最可信，其次是仍以快照开头 / 包含快照，最后才看序号距离。
 * strict 模式（整块替换 / 删除）只接受完全一致——改动范围大，宁可让用户手动处理。
 */
function pickBlock(
  ranges: BlockRange[],
  edit: EditProposal,
  extra: (b: BlockRange) => boolean,
  strict = false,
): BlockRange | undefined {
  const score = (b: BlockRange): number => {
    let s = -Math.abs(b.id - edit.blockId) * 0.01;
    if (edit.blockText === '') return s + (b.id === edit.blockId ? 100 : 0);
    if (b.text === edit.blockText) s += 100;
    else if (strict) return -Infinity;
    else if (b.text.startsWith(edit.blockText)) s += 60;
    else if (b.text.includes(edit.blockText)) s += 40;
    return s;
  };

  let best: BlockRange | undefined;
  let bestScore = -Infinity;
  for (const b of ranges) {
    if (!extra(b)) continue;
    const s = score(b);
    if (s > bestScore) {
      bestScore = s;
      best = b;
    }
  }
  return bestScore === -Infinity ? undefined : best;
}

/**
 * 把 Agent 的编辑提案落回真实的文档坐标。
 *
 * 定位不到时返回 null，由 UI 把这条提案标成「无法定位」——绝不猜位置乱改。
 */
export function resolveProposal(editor: Editor, edit: EditProposal): ResolvedTarget | null {
  const ranges = scanBlocks(editor);

  if (edit.kind === 'insert') {
    // -1 表示插到文档最前面；文档本身还没有任何块（初次生成）时同样落在文档开头
    if (edit.blockId < 0 || ranges.length === 0) {
      const pos = ranges[0]?.pos ?? 0;
      return { from: pos, to: pos, block: ranges[0] ?? null, original: '', block_level: true };
    }
    // 插入只用到锚点位置，定位放宽：找不到就退回序号，最差也只是插错相邻位置
    const anchor = pickBlock(ranges, edit, () => true) ?? ranges.find((b) => b.id === edit.blockId);
    if (!anchor) return null;
    return { from: anchor.end, to: anchor.end, block: anchor, original: '', block_level: true };
  }

  if (ranges.length === 0) return null;

  // replace 且带 find：块内精确定位，改动范围最小，因此允许在"已被改过"的块里继续找
  if (edit.kind === 'replace' && edit.find) {
    const find = edit.find;
    const block = pickBlock(ranges, edit, (b) => b.text.includes(find));
    if (!block) return null;
    const offset = block.text.indexOf(find);
    const from = textOffsetToPos(editor, block, offset);
    const to = textOffsetToPos(editor, block, offset + find.length);
    if (from == null || to == null || to <= from) return null;
    return { from, to, block, original: find, block_level: false };
  }

  // 整块替换 / 删除：改动范围大，必须与快照完全一致才动手
  const block = pickBlock(ranges, edit, () => true, true);
  if (!block) return null;
  if (edit.kind === 'delete') {
    return { from: block.pos, to: block.end, block, original: block.text, block_level: true };
  }
  // 目标块本身是空块（如空段落）时，块内容范围收缩为 0（from === to）。
  // 这种整块替换等价于"在空块位置生成新内容"——常见于空文档的初次生成——
  // 因此按块级插入处理（覆盖整个节点、用块级 Markdown 解析），而不是当作行内替换塞进空段落里。
  if (block.from === block.to) {
    return { from: block.pos, to: block.end, block, original: block.text, block_level: true };
  }
  return { from: block.from, to: block.to, block, original: block.text, block_level: false };
}

/**
 * 把「块内第 n 个字符」换算成 ProseMirror 绝对位置。
 * 块里可能夹着行内节点（图片、hardBreak），逐个文本节点累加才准确。
 */
function textOffsetToPos(editor: Editor, block: BlockRange, offset: number): number | null {
  let seen = 0;
  let result: number | null = null;
  editor.state.doc.nodesBetween(block.from, block.to, (node, pos) => {
    if (result != null) return false;
    if (!node.isText || !node.text) return true;
    const len = node.text.length;
    if (seen + len >= offset) {
      result = pos + (offset - seen);
      return false;
    }
    seen += len;
    return true;
  });
  if (result == null && seen === offset) return block.to;
  return result;
}
