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
  onToken?: (token: string) => void,
): Promise<ImproveResult> {
  const [vector] = await embedder.embed([text]);
  const { topK, searchMode, hybridAlpha } = config.retrieval;
  const sources =
    searchMode === 'hybrid'
      ? await hybridSearch(text, vector, topK, hybridAlpha)
      : await nearVectorSearch(vector, topK);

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

  const improved = await streamChat(messages, { onToken });
  return { improved, sources };
}

/**
 * 召回问答链路：Query 向量化 -> 向量库 Top-K 检索（向量 或 向量+BM25 混合）-> 组装 Prompt -> LLM 流式回答。
 */
export async function answerQuestion(
  question: string,
  onToken?: (token: string) => void,
): Promise<RagAnswer> {
  const [vector] = await embedder.embed([question]);
  const { topK, searchMode, hybridAlpha } = config.retrieval;
  const sources =
    searchMode === 'hybrid'
      ? await hybridSearch(question, vector, topK, hybridAlpha)
      : await nearVectorSearch(vector, topK);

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

  const answer = await streamChat(messages, { onToken });
  return { answer, sources };
}
