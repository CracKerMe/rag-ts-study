import type { Editor } from '@tiptap/core';
import type { DecorationSet } from '@tiptap/pm/view';

import { backgroundLintPluginKey } from '@/features/editor/extensions/background-lint';
import { citationStalePluginKey } from '@/features/editor/extensions/citation-stale';
import { listSuggestions } from '@/features/editor/extensions/ai-suggestion';
import { scanBlocks } from '@/features/editor/lib/blocks';

/** 大纲里的一节：一个标题，加上它到下一个同级/更高级标题之间的全部内容 */
export interface OutlineSection {
  /** 起始块序号，同时用作 React key */
  id: number;
  /** 1–6 对应 h1–h6；0 是文首那段没有标题管辖的内容 */
  level: number;
  title: string;
  /** 点击跳转时把光标放到这里 */
  pos: number;
  from: number;
  to: number;
  blocks: number;
  chars: number;
  /** 这一节里等着审阅的 AI 改动 id，可直接交给 ReviewLayer 批量处理 */
  pendingIds: string[];
  /** 这一节里后台校对标出了几处问题 */
  issues: number;
  /** 这一节里有几处引用的依据已过期（来源自那次改动后又被重新入库过） */
  staleCitations: number;
}

function clip(text: string, max = 60): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * 从编辑器状态派生文档大纲。
 *
 * 比普通目录多三列：每一节压着几处待审阅的 AI 改动、几处后台校对问题、几处依据已过期的引用。
 * 这是这个面板存在的理由——长文档里 diff 和校对标注散落在各处，滚动之前
 * 没人知道「AI 到底动了哪儿」；有了计数，大纲就成了一张改动地图。
 *
 * 纯派生、无状态：每次 revision 变化重算一遍即可，不需要维护缓存。
 */
export function buildOutline(editor: Editor): OutlineSection[] {
  const blocks = scanBlocks(editor);
  if (blocks.length === 0) return [];

  const sections: OutlineSection[] = [];
  for (const block of blocks) {
    const node = editor.state.doc.maybeChild(block.id);
    const isHeading = block.type === 'heading';
    const level = isHeading ? (typeof node?.attrs?.level === 'number' ? node.attrs.level : 1) : 0;

    if (isHeading) {
      sections.push({
        id: block.id,
        level,
        title: clip(block.text) || `（空标题 h${level}）`,
        pos: block.from,
        from: block.pos,
        to: block.end,
        blocks: 0,
        chars: 0,
        pendingIds: [],
        issues: 0,
        staleCitations: 0,
      });
      continue;
    }

    const current = sections[sections.length - 1];
    if (!current) {
      // 文首还没出现标题的那段内容：给它一个虚拟节，否则这段的改动无处归属
      if (!block.text.trim()) continue;
      sections.push({
        id: -1,
        level: 0,
        title: '文档开头',
        pos: block.from,
        from: block.pos,
        to: block.end,
        blocks: 1,
        chars: block.text.trim().length,
        pendingIds: [],
        issues: 0,
        staleCitations: 0,
      });
      continue;
    }
    current.to = block.end;
    if (block.text.trim()) {
      current.blocks += 1;
      current.chars += block.text.trim().length;
    }
  }

  if (sections.length === 0) return [];

  // 待审阅的 diff：按「旧文起点落在哪一节」归属。用 oldFrom 而不是 newFrom——
  // 插入型提案的新文可能整段位于节末，旧文锚点才是用户心里那处改动的位置。
  for (const s of listSuggestions(editor)) {
    const owner = sections.filter((sec) => s.oldFrom >= sec.from).pop();
    if (owner && s.oldFrom < owner.to) owner.pendingIds.push(s.id);
  }

  const lint = backgroundLintPluginKey.getState(editor.state) as DecorationSet | undefined;
  if (lint) tally(sections, lint, 'issues');

  // 第三类标记：依据已过期。和校对问题一样是"这一节需要你回头看看"，但成因完全不同——
  // 不是文字写得不好，是它当初依据的那份资料已经换了版本。
  const stale = citationStalePluginKey.getState(editor.state) as DecorationSet | undefined;
  if (stale) tally(sections, stale, 'staleCitations');

  return sections;
}

/**
 * 把装饰按小节计数。
 *
 * 小节和装饰都是按文档顺序排好的，所以走一遍双指针就够了；
 * 原来是「每个小节各查一次 DecorationSet」，小节多、标记多的长文档下是 O(节×标记)。
 */
function tally(sections: OutlineSection[], set: DecorationSet, key: 'issues' | 'staleCitations'): void {
  const decos = set.find();
  let i = 0;
  for (const sec of sections) {
    while (i < decos.length && decos[i]!.from < sec.from) i += 1;
    let n = 0;
    while (i + n < decos.length && decos[i + n]!.from < sec.to) n += 1;
    sec[key] = n;
    i += n;
  }
}
