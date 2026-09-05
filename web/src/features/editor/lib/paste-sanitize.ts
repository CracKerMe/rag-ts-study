/**
 * 粘贴清洗。
 *
 * 编辑器同时装了 TextStyle / FontFamily / FontSize / Color / Highlight，
 * 它们的 parseHTML 会**照单全收**外部 HTML 里的行内样式。于是从 Word / 网页
 * 复制一段过来，正文里就多出一段 11pt Calibri 黑字，和文档自己的排版对不上，
 * 而且这些死样式会一路带进导出的 docx / PDF 里。
 *
 * 这里的取舍：
 * - 语义（粗体、斜体、下划线、删除线、标题、列表、表格、链接）全部保留；
 * - 外观（字体、字号、颜色、底色、行距、缩进）一律丢掉，交给文档自己的页面设置；
 * - 从本编辑器内部复制的内容原样放行（ProseMirror 会打 data-pm-slice 标记）。
 */

/** 整段丢弃的元素：Word 的命名空间标签、样式表、脚本 */
const DROP_TAGS = new Set(['STYLE', 'SCRIPT', 'META', 'LINK', 'TITLE', 'XML', 'O:P']);

/** 保留的属性；其余（class / id / lang / width / align / mso-* …）全部抹掉 */
const KEEP_ATTRS = new Set(['href', 'src', 'alt', 'title', 'colspan', 'rowspan', 'start', 'colwidth']);

/**
 * 保留的行内样式。只留「语义靠它表达」的那几个：
 * Word 不用 <b>/<i>，而是 <span style="font-weight:700">，全删就会把加粗斜体一起删掉。
 */
const KEEP_STYLES = new Set(['font-weight', 'font-style', 'text-decoration', 'text-decoration-line', 'text-align', 'vertical-align']);

/** ProseMirror 自己往剪贴板里写的标记；见到它说明是本编辑器内部复制 */
function isInternalCopy(html: string): boolean {
  return html.includes('data-pm-slice');
}

function cleanStyle(style: string): string {
  return style
    .split(';')
    .map((decl) => decl.trim())
    .filter((decl) => {
      const name = decl.split(':')[0]?.trim().toLowerCase();
      return !!name && KEEP_STYLES.has(name);
    })
    .join('; ');
}

function scrub(root: ParentNode, doc: Document): void {
  // 注释里藏着 Word 的条件块（<!--[if gte mso 9]> … <![endif]-->），先整体清掉
  const walker = doc.createTreeWalker(root as Node, 0x80 /* SHOW_COMMENT */);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  for (const c of comments) c.parentNode?.removeChild(c);

  for (const el of [...root.querySelectorAll('*')]) {
    if (DROP_TAGS.has(el.tagName)) {
      el.remove();
      continue;
    }

    for (const name of [...el.getAttributeNames()]) {
      if (KEEP_ATTRS.has(name)) continue;
      if (name === 'style') {
        const kept = cleanStyle(el.getAttribute('style') ?? '');
        if (kept) el.setAttribute('style', kept);
        else el.removeAttribute('style');
        continue;
      }
      el.removeAttribute(name);
    }

    // 剥完属性后只剩一个空 <span>，留着只会让文档树多一层无意义嵌套
    if (el.tagName === 'SPAN' && el.attributes.length === 0) {
      el.replaceWith(...el.childNodes);
    }
  }
}

/** 供 Tiptap 的 editorProps.transformPastedHTML 使用 */
export function sanitizePastedHTML(html: string): string {
  if (!html) return html;
  if (isInternalCopy(html)) return html;

  const doc = new DOMParser().parseFromString(html, 'text/html');
  scrub(doc.body, doc);
  return doc.body.innerHTML;
}
