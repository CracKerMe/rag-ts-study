import { config } from '../config.js';
import { logger } from '../logger.js';
import { complete, type ChatMessage } from './llm.js';

const SYSTEM_PROMPT = [
  '你是检索查询改写助手。将用户输入改写成更适合向量/关键词检索知识库的查询。',
  '规则：',
  '- 补全指代和省略（如"这个"“它”“上面提到的”）为具体名词，但只依据输入本身能确定的信息补全，无法确定就保留原样，不要编造原文没有的实体或条件；',
  '- 展开常见缩写、口语化表达为完整术语，剔除与检索无关的礼貌用语、语气词；',
  '- 保留原意与语言（中文输入用中文改写），不要回答问题本身；',
  '- 只输出改写后的查询本身，不要解释、不要加引号、不要加前后缀。',
].join('\n');

/**
 * 检索前查询改写：LLM 把原始 query 改写成更利于召回的检索式（补全指代、展开术语）。
 * 默认关闭（QUERY_REWRITE_ENABLED），因为会给每次检索多加一轮 LLM 请求延迟；
 * 改写失败或返回空内容时静默回退到原始 query，不阻塞检索链路。
 */
export async function rewriteQuery(query: string, signal?: AbortSignal): Promise<string> {
  if (!config.queryRewrite.enabled) return query;
  const trimmed = query.trim();
  if (!trimmed) return query;

  try {
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: trimmed },
    ];
    const rewritten = (await complete(messages, { maxTokens: 200, temperature: 0, signal })).trim();
    return rewritten || query;
  } catch (err) {
    if (signal?.aborted) throw err;
    logger.error(`[queryRewrite] 改写失败，回退到原始 query: ${err instanceof Error ? err.message : String(err)}`);
    return query;
  }
}
