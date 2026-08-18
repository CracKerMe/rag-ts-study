import type { Chunk } from './types.js';

export interface ChunkOptions {
  chunkSize: number;
  overlap: number;
}

/** 按中文/英文句子边界、换行切分（不吞掉句末标点） */
const SENTENCE_RE = /(?<=[。！？!?；;])\s+|\n+|(?<=[.!?])\s+(?=[A-Z])/;

interface Block {
  heading: string;
  body: string;
}

/** 按 Markdown 标题（#~######）切分为带标题的块 */
function splitByHeadings(markdown: string): Block[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: Block[] = [];
  let heading = '';
  let body: string[] = [];

  const flush = () => {
    const text = body.join('\n').trim();
    if (text) blocks.push({ heading, body: text });
    body = [];
  };

  for (const line of lines) {
    const match = /^(#{1,6})\s+(.*)$/.exec(line);
    if (match) {
      flush();
      heading = match[2].trim();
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

export function chunkMarkdown(markdown: string, opts: ChunkOptions, source = ''): Chunk[] {
  const { chunkSize, overlap } = opts;
  const blocks = splitByHeadings(markdown);
  const chunks: Chunk[] = [];
  let index = 0;

  for (const block of blocks) {
    const segments = splitIntoSentences(block.body);
    for (const piece of pack(segments, chunkSize, overlap)) {
      chunks.push({
        index: index++,
        text: block.heading ? `${block.heading}\n${piece}` : piece,
        source,
        metadata: JSON.stringify({ heading: block.heading }),
      });
    }
  }
  return chunks;
}
