import type { Chunk, ChunkMetadata } from './types.js';

export interface ChunkOptions {
  chunkSize: number;
  overlap: number;
}

/** 按中文/英文句子边界、换行切分（不吞掉句末标点） */
const SENTENCE_RE = /(?<=[。！？!?；;])\s+|\n+|(?<=[.!?])\s+(?=[A-Z])/;

/** 一段正文及其所在页码。页码要跟到句子这一级，否则跨页的长章节整章都记成起始页 */
interface Segment {
  text: string;
  page: number;
}

interface Block {
  /** 直接上级标题，无标题时为空串 */
  heading: string;
  /** 从一级标题到当前标题的完整路径 */
  headingPath: string[];
  /** 当前标题层级（1~6），无标题为 0 */
  level: number;
  body: Segment[];
}

/** 按 Markdown 标题（#~######）切分为带标题的块，同时维护标题路径与逐行页码 */
function splitByHeadings(markdown: string): Block[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Block[] = [];
  /** stack[i] = 第 i+1 级标题，进入更浅的层级时截断 */
  const stack: string[] = [];
  let level = 0;
  let page = 1;
  let body: Segment[] = [];

  const flush = () => {
    if (body.some((line) => line.text.trim())) {
      blocks.push({
        heading: stack[stack.length - 1] ?? '',
        // 文档从 h1 直接跳到 h3 时中间层会缺位，路径里剔掉空档
        headingPath: stack.filter((h) => Boolean(h)),
        level,
        body,
      });
    }
    body = [];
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
    } else {
      body.push({ text: line, page });
    }
  }
  flush();
  return blocks;
}

function splitIntoSentences(body: Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const line of body) {
    for (const part of line.text.split(SENTENCE_RE)) {
      const text = part.trim();
      if (text) out.push({ text, page: line.page });
    }
  }
  if (out.length > 0) return out;
  const joined = body.map((line) => line.text).join('\n').trim();
  return joined ? [{ text: joined, page: body[0]?.page ?? 1 }] : [];
}

/**
 * 将句子按 chunkSize 贪心打包，相邻块保留 overlap 字符重叠。
 * 每个分块的页码取它第一句所在的页——重叠尾巴是上一块的内容，不参与定页。
 */
function pack(segments: Segment[], chunkSize: number, overlap: number): Segment[] {
  const chunks: Segment[] = [];
  let current = '';
  let currentPage = segments[0]?.page ?? 1;

  const pushCurrent = () => {
    const text = current.trim();
    if (text) chunks.push({ text, page: currentPage });
  };

  for (const segment of segments) {
    if (current && `${current} ${segment.text}`.length > chunkSize) {
      pushCurrent();
      const tail = current.slice(-overlap);
      current = tail ? `${tail} ${segment.text}` : segment.text;
      currentPage = segment.page;
    } else {
      if (!current) currentPage = segment.page;
      current = current ? `${current} ${segment.text}` : segment.text;
    }

    while (current.length > chunkSize) {
      chunks.push({ text: current.slice(0, chunkSize).trim(), page: currentPage });
      current = current.slice(chunkSize - overlap);
      currentPage = segment.page;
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
    const pieces = pack(splitIntoSentences(block.body), chunkSize, overlap);
    for (const [offset, piece] of pieces.entries()) {
      const metadata: ChunkMetadata = {
        heading: block.heading,
        headingPath: block.headingPath,
        level: block.level,
        // 同一 heading 下的分块序号，便于定位「第几段」
        blockIndex: offset,
        blockChunks: pieces.length,
      };
      if (paged) metadata.page = piece.page;
      chunks.push({
        index: index++,
        text: block.heading ? `${block.heading}\n${piece.text}` : piece.text,
        docId,
        metadata: JSON.stringify(metadata),
      });
    }
  }
  return chunks;
}
