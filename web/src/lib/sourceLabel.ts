/**
 * 向量库里只有 docId（解析后文本的 sha256），文件名是后端关联查出来的业务属性，
 * 可能缺失（文档被删、或数据是手工塞进向量库的）。展示一律走这里，别直接读 filename。
 */
export function sourceLabel(source: { filename?: string | null; docId: string }): string {
  return source.filename || `文档 ${source.docId.slice(0, 12)}`;
}
