import type { Chunk, ChunkMetadata } from './types.js';

export interface ChunkOptions {
  chunkSize: number;
  overlap: number;
}

/** 按中文/英文句子边界、换行切分（不吞掉句末标点） */
const SENTENCE_RE = /(?<=[。！？!?；;])\s+|\n+|(?<=[.!?])\s+(?=[A-Z])/;

interface Block {
  /** 直接上级标题，无标题时为空串 */
  heading: string;
  /** 从一级标题到当前标题的完整路径 */
  headingPath: string[];
  /** 当前标题层级（1~6），无标题为 0 */
  level: number;
  /** 块起始位置所在页码（仅 PDF 等含分页符 \f 的来源，从 1 开始） */
  page: number;
  body: string;
}

/** 按 Markdown 标题（#~######）切分为带标题的块，同时维护标题路径与页码 */
function splitByHeadings(markdown: string): Block[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Block[] = [];
  /** stack[i] = 第 i+1 级标题，进入更浅的层级时截断 */
  const stack: string[] = [];
  let level = 0;
  let page = 1;
  let blockPage = 1;
  let body: string[] = [];

  const flush = () => {
    const text = body.join('\n').trim();
    if (text) {
      blocks.push({
        heading: stack[stack.length - 1] ?? '',
        // 文档从 h1 直接跳到 h3 时中间层会缺位，路径里剔掉空档
        headingPath: stack.filter((h) => Boolean(h)),
        level,
        page: blockPage,
        body: text,
      });
    }
    body = [];
    blockPage = page;
  };

  for (const raw of lines) {
    // pdftotext 用换页符 \f 分页：计数后剔除，不让它进入正文
    const feeds = (raw.match(/\f/g) ?? []).length;
    page += feeds;
    const line = feeds ? raw.replace(/\f/g, '') : raw;

    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) {
      flush();
      level = match[1].length;
      stack.length = Math.min(stack.length, level - 1);
      stack[level - 1] = match[2].trim();
      blockPage = page;
    } else {
      body.push(line);
    }
  }
  flush();
  return blocks;
}

function splitIntoSentences(text: string): string[] {
  const parts = text
    .split(SENTENCE_RE)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  return parts.length > 0 ? parts : [text.trim()];
}

/** 将句子按 chunkSize 贪心打包，相邻块保留 overlap 字符重叠 */
function pack(segments: string[], chunkSize: number, overlap: number): string[] {
  const chunks: string[] = [];
  let current = '';

  const pushCurrent = () => {
    const text = current.trim();
    if (text) chunks.push(text);
  };

  for (const segment of segments) {
    if (current && `${current} ${segment}`.length > chunkSize) {
      pushCurrent();
      const tail = current.slice(-overlap);
      current = tail ? `${tail} ${segment}` : segment;
    } else {
      current = current ? `${current} ${segment}` : segment;
    }

    while (current.length > chunkSize) {
      chunks.push(current.slice(0, chunkSize).trim());
      current = current.slice(chunkSize - overlap);
    }
  }
  pushCurrent();
  return chunks;
}

export function chunkMarkdown(markdown: string, opts: ChunkOptions, docId = ''): Chunk[] {
  const { chunkSize, overlap } = opts;
  if (!Number.isInteger(chunkSize) || chunkSize <= 0 || !Number.isInteger(overlap) || overlap < 0 || overlap >= chunkSize) {
    throw new Error(`无效分块参数：chunkSize=${chunkSize}, overlap=${overlap}；必须满足 chunkSize > 0 且 0 <= overlap < chunkSize`);
  }
  const blocks = splitByHeadings(markdown);
  const paged = markdown.includes('\f');
  const chunks: Chunk[] = [];
  let index = 0;

  for (const block of blocks) {
    const segments = splitIntoSentences(block.body);
    const pieces = pack(segments, chunkSize, overlap);
    for (const [offset, piece] of pieces.entries()) {
      const metadata: ChunkMetadata = {
        heading: block.heading,
        headingPath: block.headingPath,
        level: block.level,
        // 同一 heading 下的分块序号，便于定位「第几段」
        blockIndex: offset,
        blockChunks: pieces.length,
      };
      if (paged) metadata.page = block.page;
      chunks.push({
        index: index++,
        text: block.heading ? `${block.heading}\n${piece}` : piece,
        docId,
        metadata: JSON.stringify(metadata),
      });
    }
  }
  return chunks;
}
