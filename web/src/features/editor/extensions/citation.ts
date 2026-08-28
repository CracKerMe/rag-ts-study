import { Mark } from '@tiptap/core';

export interface CitationSource {
  docId: string;
  filename: string;
  chunkIndex: number;
  snippet: string;
}

function encodeSources(sources: CitationSource[]): string {
  try {
    return JSON.stringify(sources);
  } catch {
    return '[]';
  }
}

function decodeSources(raw: string | null): CitationSource[] {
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
