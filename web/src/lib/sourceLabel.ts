/**
 * 向量库里只有 docId（解析后文本的 sha256），文件名是后端关联查出来的业务属性，
 * 可能缺失（文档被删、或数据是手工塞进向量库的）。展示一律走这里，别直接读 filename。
 */
export function sourceLabel(source: { filename?: string | null; docId: string }): string {
  return source.filename || `文档 ${source.docId.slice(0, 12)}`;
}

/** 来源文件名的展示扩展名（大写、最多 4 字符），用于徽标 */
export function sourceExt(name: string): string {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? 'other';
}

/** 徽标配色：按扩展名分组，其余走中性灰 */
export function extTone(name: string): string {
  const ext = sourceExt(name);
  if (ext === 'pdf') return 'bg-ed-danger-bg text-ed-danger';
  if (ext === 'docx') return 'bg-ed-primary-tint text-ed-primary';
  if (ext === 'csv') return 'bg-ed-success-bg text-ed-success';
  return 'bg-ed-panel-sunk text-ed-text-secondary';
}
