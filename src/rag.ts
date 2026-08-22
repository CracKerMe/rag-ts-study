import { config } from './config.js';
import { embedder } from './services/embedder.js';
import { streamChat, type ChatMessage } from './services/llm.js';
import { hybridSearch, nearVectorSearch } from './services/weaviate.js';
import type { RetrievedChunk } from './types.js';

const SYSTEM_PROMPT = [
  '你是一个严谨的知识库问答助手。',
  '请仅依据下方提供的上下文资料回答问题，并引用资料中的信息。',
  '如果上下文不足以回答，请明确说明“根据现有资料无法回答”，不要编造或臆测。',
  '回答使用简体中文，条理清晰，先给结论再给依据。',
].join('\n');

export interface RagAnswer {
  answer: string;
  sources: RetrievedChunk[];
}

export interface ImproveResult {
  improved: string;
  sources: RetrievedChunk[];
}

/** 预设改进动作 -> 落给 LLM 的具体指令 */
const IMPROVE_ACTIONS: Record<string, string> = {
  improve: '改进并润色这段文本，使其表达更清晰、更专业、更准确，同时贴合上下文资料的事实。',
  polish: '润色这段文本，保持原意不变，优化措辞、句式与流畅度。',
  expand: '扩写这段文本，结合上下文资料补充更多细节与论证，使内容更充实。',
  shorten: '精简这段文本，去除冗余，保留核心信息与关键结论。',
  translate: '将这段文本翻译成地道的英文。',
  fix: '修正这段文本中的语法、错别字、标点与病句问题，不改变原意。',
};

/**
 * Agent Editor 改进链路：选中文本向量化 -> 向量库召回 -> 组装改进 Prompt -> LLM 流式改写。
 * @param text 用户选中的待改进文本
 * @param action 预设动作名（improve/polish/expand/shorten/translate/fix），或自定义指令原文
 */
export async function improveText(
  text: string,
  action: string,
  projectId: string,
  onToken?: (token: string) => void,
  signal?: AbortSignal,
): Promise<ImproveResult> {
  const [vector] = await embedder.embed([text]);
  const { topK, searchMode, hybridAlpha } = config.retrieval;
  const sources =
    searchMode === 'hybrid'
      ? await hybridSearch(text, vector, topK, hybridAlpha, projectId)
      : await nearVectorSearch(vector, topK, projectId);

  const context = sources
    .map((c, i) => `[资料${i + 1}]（来源: ${c.source}，块 ${c.chunkIndex}）\n${c.text}`)
    .join('\n\n');

  const instruction = IMPROVE_ACTIONS[action] ?? (action.trim() || IMPROVE_ACTIONS.improve);

  const messages: ChatMessage[] = [
    {
      role: 'system',
      content: [
        '你是一个专业的文档编辑助手（Agent Editor）。',
        '你的任务是根据用户的改进指令，并结合下方检索到的上下文资料，改写给定的文本。',
        '优先保证内容准确、与资料事实一致；再优化表达、结构与流畅度。',
        '直接输出改写后的文本本身（Markdown 格式），不要输出任何解释、前后缀、或代码块包裹。',
        '除非用户要求翻译成其他语言，否则使用简体中文输出。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: `检索到的上下文资料：\n\n${context || '（无相关资料）'}\n\n待改进文本：\n${text}\n\n改进指令：${instruction}\n\n请输出改进后的文本：`,
    },
  ];

  const improved = await streamChat(messages, { onToken, signal });
  return { improved, sources };
}

/**
 * 召回问答链路：Query 向量化 -> 向量库 Top-K 检索（向量 或 向量+BM25 混合）-> 组装 Prompt -> LLM 流式回答。
 */
export async function answerQuestion(
  question: string,
  projectId: string,
  onToken?: (token: string) => void,
  signal?: AbortSignal,
): Promise<RagAnswer> {
  const [vector] = await embedder.embed([question]);
  const { topK, searchMode, hybridAlpha } = config.retrieval;
  const sources =
    searchMode === 'hybrid'
      ? await hybridSearch(question, vector, topK, hybridAlpha, projectId)
      : await nearVectorSearch(vector, topK, projectId);

  const context = sources
    .map((c, i) => `[资料${i + 1}]（来源: ${c.source}，块 ${c.chunkIndex}）\n${c.text}`)
    .join('\n\n');

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    {
      role: 'user',
      content: `以下是检索到的上下文资料：\n\n${context || '（无相关资料）'}\n\n用户问题：${question}\n\n请回答：`,
    },
  ];

  const answer = await streamChat(messages, { onToken, signal });
  return { answer, sources };
}

export interface SourceHit {
  source: string;
  /** 本次检索里命中该来源的分块数 */
  hits: number;
  /** 最佳命中的相关度（0~1，越大越相关；vector 模式由余弦距离换算） */
  score: number;
  /** 最佳命中所在的块序号 */
  chunkIndex: number;
  /** 最佳命中所属标题，无标题时为空串 */
  heading: string;
  /** 最佳命中的正文片段（已剥掉写入时附加的标题前缀） */
  snippet: string;
}

/** 把两种检索模式的打分归一到「越大越相关」的 0~1 区间，便于前端统一展示 */
function relevance(chunk: RetrievedChunk): number {
  if (typeof chunk.score === 'number') return Math.max(0, Math.min(1, chunk.score));
  if (typeof chunk.distance === 'number' && Number.isFinite(chunk.distance)) {
    return Math.max(0, Math.min(1, 1 - chunk.distance));
  }
  return 0;
}

function headingOf(chunk: RetrievedChunk): string {
  try {
    return (JSON.parse(chunk.metadata || '{}') as { heading?: string }).heading ?? '';
  } catch {
    return '';
  }
}

/** 低于此相关度的候选来源直接剔除，不展示——向量检索总会凑够 K 个结果，
 * 完全不相关的文档也可能因为泛化的语义相似被拉进候选池，与其展示一个容易
 * 误导的极小分数，不如直接从"添加来源"候选列表里去掉。 */
const MIN_SOURCE_RELEVANCE = 0.05;

/**
 * 「添加来源 · 检索召回」用的检索：走和问答同一条召回链路，但不喂给 LLM，
 * 而是按 source 聚合成候选来源列表——用户要选的是"哪些文档进入检索范围"，
 * 不是"哪几个分块"，所以这里按来源去重并保留其最佳命中作为佐证片段。
 */
export async function searchSources(query: string, projectId: string, limit = 30): Promise<SourceHit[]> {
  const [vector] = await embedder.embed([query]);
  const { searchMode, hybridAlpha } = config.retrieval;
  const chunks =
    searchMode === 'hybrid'
      ? await hybridSearch(query, vector, limit, hybridAlpha, projectId)
      : await nearVectorSearch(vector, limit, projectId);

  const grouped = new Map<string, SourceHit>();
  for (const chunk of chunks) {
    const score = relevance(chunk);
    const existing = grouped.get(chunk.source);
    if (existing) {
      existing.hits += 1;
      if (score <= existing.score) continue;
    }
    const heading = headingOf(chunk);
    const prefix = heading ? `${heading}\n` : '';
    const snippet = prefix && chunk.text.startsWith(prefix) ? chunk.text.slice(prefix.length) : chunk.text;
    grouped.set(chunk.source, {
      source: chunk.source,
      hits: existing ? existing.hits : 1,
      score,
      chunkIndex: chunk.chunkIndex,
      heading,
      snippet: snippet.trim(),
    });
  }
  // 命中列表本身已按相关度排序，但聚合后要按各来源的最佳命中重新排一次
  return [...grouped.values()]
    .filter((hit) => hit.score >= MIN_SOURCE_RELEVANCE)
    .sort((a, b) => b.score - a.score);
}
