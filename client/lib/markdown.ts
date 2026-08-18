import MarkdownIt from 'markdown-it';
import TurndownService from 'turndown';

export const md = new MarkdownIt({ html: false, breaks: true, linkify: true });

export const turndown = new TurndownService({
  headingStyle: 'atx',
  codeBlockStyle: 'fenced',
  bulletListMarker: '-',
});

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
