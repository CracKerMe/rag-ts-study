export interface Chunk {
  /** 分块在文档内的序号 */
  index: number;
  /** 分块文本 */
  text: string;
  /** 来源文件路径 */
  source: string;
  /** 附加元数据（JSON 字符串，如所属标题） */
  metadata: string;
}

export interface RetrievedChunk {
  text: string;
  source: string;
  chunkIndex: number;
  metadata: string;
  /** 与查询向量的余弦距离，越小越相似（纯向量检索时返回） */
  distance?: number;
  /** 混合检索的融合得分，越大越相关（hybrid 检索时返回） */
  score?: number;
  /** 该来源自本条被首次引用后是否已被重新入库（新版本内容可能已不同） */
  stale?: boolean;
}

export interface PdfParseResult {
  /** 从 PDF 提取出的文本（pdftotext 提取产物） */
  text: string;
  meta?: unknown;
}
