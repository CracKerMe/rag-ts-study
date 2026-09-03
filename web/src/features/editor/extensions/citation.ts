import { Mark } from '@tiptap/core';

export interface CitationSource {
  docId: string;
  filename: string;
  chunkIndex: number;
  snippet: string;
  /** 来源所属项目桶；判断过期要连它一起查（公共库来源不在当前项目桶下） */
  sourceProjectId?: string;
  /** 引用成立那一刻的来源版本号；缺省表示这是引用绑定上线前的老角标，无从判断新旧 */
  version?: number;
}

function encodeSources(sources: CitationSource[]): string {
  try {
    return JSON.stringify(sources);
  } catch {
    return '[]';
  }
}

export function decodeSources(raw: string | null): CitationSource[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CitationSource[]) : [];
  } catch {
    return [];
  }
}

function buildTitle(sources: CitationSource[]): string {
  return sources.map((s) => `${s.filename || '未命名来源'} · ${s.snippet}`).join('\n');
}

/**
 * 标记 AI 续写/改写里"确实参考了知识库"的那段文字，鼠标悬停能看到具体引用了哪个来源。
 *
 * 只是一个纯展示性 mark（虚线下划线 + title 原生 tooltip），不参与文档语义、不影响入库分块，
 * 用户正常编辑（打字、删除）该范围内文字时随文档一起变化，不特殊处理——引用锚点标的是
 * "这段是怎么来的"，不是需要长期维护一致性的强绑定关系。
 */
export const Citation = Mark.create({
  name: 'citation',
  inclusive: false,

  addAttributes() {
    return {
      sourcesJson: {
        default: '[]',
        parseHTML: (el) => el.getAttribute('data-sources'),
        renderHTML: (attrs) => ({ 'data-sources': attrs.sourcesJson }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span.citation-anchor' }];
  },

  renderHTML({ HTMLAttributes }) {
    const sources = decodeSources(HTMLAttributes['data-sources'] as string | null);
    return [
      'span',
      {
        ...HTMLAttributes,
        class: 'citation-anchor',
        title: buildTitle(sources),
      },
      0,
    ];
  },

  addCommands() {
    return {
      setCitation:
        (sources: CitationSource[]) =>
        ({ tr, dispatch, state }) => {
          const { from, to } = tr.selection;
          const markType = state.schema.marks.citation;
          if (from === to || sources.length === 0 || !markType) return false;
          if (dispatch) {
            tr.addMark(from, to, markType.create({ sourcesJson: encodeSources(sources) }));
            dispatch(tr);
          }
          return true;
        },
    };
  },
});

/** 在事务里给 [from, to) 打上引用标记；供续写采纳等"插入即打标"的场景直接调用，不必先建选区 */
export function addCitationMark(
  tr: import('@tiptap/pm/state').Transaction,
  schema: import('@tiptap/pm/model').Schema,
  from: number,
  to: number,
  sources: CitationSource[],
): void {
  if (from >= to || sources.length === 0) return;
  const markType = schema.marks.citation;
  if (!markType) return;
  tr.addMark(from, to, markType.create({ sourcesJson: encodeSources(sources) }));
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    citation: {
      setCitation: (sources: CitationSource[]) => ReturnType;
    };
  }
}

/** 文档里的一处引用角标 */
export interface CitationAnchor {
  from: number;
  to: number;
  sources: CitationSource[];
}

/**
 * 扫出文档里全部引用角标。
 *
 * 相邻文本节点若带着同一个 mark 实例会被合并成一段——ProseMirror 的 mark 相等性看的是
 * attrs 值，而同一次 Accept 打的标 attrs 完全一致，所以一处改动不会碎成好几段。
 */
export function scanCitations(doc: import('@tiptap/pm/model').Node): CitationAnchor[] {
  const anchors: CitationAnchor[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    const mark = node.marks.find((m) => m.type.name === 'citation');
    if (!mark) return true;
    const sources = decodeSources((mark.attrs as { sourcesJson?: string }).sourcesJson ?? null);
    if (sources.length === 0) return true;
    const last = anchors[anchors.length - 1];
    // 同一处角标被切成多个文本节点（中间夹了加粗等其他 mark）时合并成一段
    if (last && last.to === pos && JSON.stringify(last.sources) === JSON.stringify(sources)) {
      last.to = pos + node.nodeSize;
      return true;
    }
    anchors.push({ from: pos, to: pos + node.nodeSize, sources });
    return true;
  });
  return anchors;
}

/** 一份文档的引用溯源概览 */
export interface ProvenanceSummary {
  /** 带引用角标的字符数 */
  citedChars: number;
  /** 正文总字符数（不含空白） */
  totalChars: number;
  /** citedChars / totalChars */
  ratio: number;
  /** 被引用到的来源，按引用次数降序 */
  sources: Array<{ docId: string; filename: string; anchors: number }>;
}

/**
 * 统计这份文档里有多少内容是有知识库依据的、依据了哪几份来源。
 *
 * 这是引用绑定的直接副产品：角标本来就记着「这段是依据哪份资料写的」，
 * 数一遍就得到一份可以随文档交出去的溯源说明。
 *
 * 它**不是**「AI 写了百分之多少」——没有来源的 AI 改动不带角标，用户手写的内容也不带。
 * 它回答的是一个更有用也更诚实的问题：这篇文档有多少话是有出处的。
 */
export function summarizeProvenance(doc: import('@tiptap/pm/model').Node): ProvenanceSummary {
  const anchors = scanCitations(doc);
  const byDoc = new Map<string, { docId: string; filename: string; anchors: number }>();
  let citedChars = 0;

  for (const anchor of anchors) {
    citedChars += doc.textBetween(anchor.from, anchor.to, '').replace(/\s/g, '').length;
    // 一处角标可能同时依据多份资料，每份都记一次引用
    for (const source of anchor.sources) {
      const entry = byDoc.get(source.docId);
      if (entry) entry.anchors += 1;
      else byDoc.set(source.docId, { docId: source.docId, filename: source.filename, anchors: 1 });
    }
  }

  const totalChars = doc.textBetween(0, doc.content.size, '').replace(/\s/g, '').length;
  return {
    citedChars,
    totalChars,
    ratio: totalChars > 0 ? citedChars / totalChars : 0,
    sources: [...byDoc.values()].sort((a, b) => b.anchors - a.anchors),
  };
}
