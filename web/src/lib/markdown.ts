import MarkdownIt from 'markdown-it';
import TurndownService from 'turndown';

export const md = new MarkdownIt({ html: false, breaks: true, linkify: true });

export const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});

/**
 * 任务清单转成 Markdown 的 `- [ ] / - [x]`。
 * 不加这条规则的话，turndown 只看到 <li> 里的 <input>（无文本），
 * 勾选状态在「导出 md」和「重新索引进知识库」两条路上都会丢。
 */
turndown.addRule('taskListItem', {
  filter: (node) =>
    node.nodeName === 'LI' && (node as HTMLElement).getAttribute('data-checked') !== null,
  replacement: (content, node) => {
    const checked = (node as HTMLElement).getAttribute('data-checked') === 'true';
    const text = content.replace(/^\n+/, '').replace(/\n+$/, '').replace(/\n/g, '\n  ');
    return `- [${checked ? 'x' : ' '}] ${text}\n`;
  },
});

/** 上下标：Markdown 没有原生语法，保留 HTML 标签比整个丢掉强 */
turndown.keep(['sub', 'sup']);

/** 渲染成块级 HTML（用于插入整段/整节内容） */
export function renderBlock(markdown: string): string {
  return md.render(markdown);
}

/**
 * 渲染成行内 HTML（用于替换段落中的一个片段）。
 * markdown-it 的 renderInline 不会包 <p>，避免行内替换时被塞进新段落。
 */
export function renderInline(markdown: string): string {
  return md.renderInline(markdown.replace(/\s*\n\s*/g, ' '));
}
