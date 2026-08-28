import { config } from '../config.js';
import { logger } from '../logger.js';
import { complete, type ChatMessage } from './llm.js';

const SYSTEM_PROMPT = [
  '你是检索查询分析助手。你要做两件事：判断问题的检索范围，并把它改写成更适合向量/关键词检索知识库的查询。',
  '',
  '第一步，判断 SCOPE：',
  '- global：问的是一份文档的整体（如"这篇论文讲了什么""有哪些关键结论""帮我总结一下""主要内容是什么"），需要通读全文才能回答；',
  '- specific：问的是文档里的某个具体事实、数据、条款或局部内容。',
  '拿不准时输出 specific。',
  '',
  '第二步，改写 QUERY：',
  '- 补全指代和省略（如"这个""它""上面提到的"）为具体名词，但只依据输入本身能确定的信息补全，无法确定就保留原样，不要编造原文没有的实体或条件；',
  '- 展开常见缩写、口语化表达为完整术语，剔除与检索无关的礼貌用语、语气词；',
  '- 保留原意与语言（中文输入用中文改写），不要回答问题本身。',
  '',
  '严格按以下两行输出，不要解释、不要加引号、不要加代码块：',
  'SCOPE: global 或 specific',
  'QUERY: 改写后的查询',
].join('\n');

/** 问题要的是整份文档的全貌，还是文档里的某个局部事实 */
export type QueryScope = 'global' | 'specific';

export interface QueryAnalysis {
  /** 改写后的检索式；未改写或改写失败时与原 query 相同 */
  rewritten: string;
  scope: QueryScope;
}

/**
 * 「整体性问法」的关键词兜底规则。仅在关闭查询改写、或 LLM 没按格式输出时使用——
 * 正则永远盖不全自然语言的说法，所以它只是下限，不是主判据。
 */
const GLOBAL_HINTS =
  /(总结|概述|概括|综述|摘要|大意|主要内容|核心内容|整体|全文|通篇|整篇|讲了什么|讲了些什么|说了什么|写了什么|关于什么|关键结论|主要结论|核心观点|主要观点|要点|大纲|目录|summar(y|ize)|overview|outline|what.*about|key (findings?|conclusions?|takeaways?|points?))/i;

function heuristicScope(query: string): QueryScope {
  return GLOBAL_HINTS.test(query) ? 'global' : 'specific';
}

const SCOPE_LINE = /SCOPE\s*[:：]\s*(global|specific)/i;
const QUERY_LINE = /QUERY\s*[:：]\s*([\s\S]+)/i;

/**
 * 检索前的查询分析：一次 LLM 调用同时拿到「改写后的检索式」和「问题的检索范围」。
 *
 * 范围判断刻意搭这趟顺风车而不是单独再调一次：改写本来就要花一轮请求，把两件事合并
 * 意味着识别全局性问题是零额外延迟的。改写关闭（QUERY_REWRITE_ENABLED=0）或 LLM
 * 没按格式输出时，退回关键词规则，检索链路不受影响。
 */
export async function analyzeQuery(query: string, signal?: AbortSignal): Promise<QueryAnalysis> {
  const trimmed = query.trim();
  if (!config.queryRewrite.enabled || !trimmed) {
    return { rewritten: query, scope: heuristicScope(query) };
  }

  try {
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: trimmed },
    ];
    const raw = (await complete(messages, { maxTokens: 200, temperature: 0, signal })).trim();
    const scope = SCOPE_LINE.exec(raw)?.[1]?.toLowerCase();
    // 取不到 QUERY 行说明模型没按格式走，此时整段回复既可能是改写结果、也可能是解释，
    // 分不清就一律退回原 query——改写只是扩召回的加分项，不值得冒污染检索式的风险
    const rewritten = QUERY_LINE.exec(raw)?.[1]?.trim();
    return {
      rewritten: rewritten || query,
      scope: scope === 'global' || scope === 'specific' ? scope : heuristicScope(query),
    };
  } catch (err) {
    if (signal?.aborted) throw err;
    logger.error(`[queryRewrite] 分析失败，回退到原始 query: ${err instanceof Error ? err.message : String(err)}`);
    return { rewritten: query, scope: heuristicScope(query) };
  }
}

/**
 * 只要改写结果的调用方（「添加来源」的候选检索）用这个薄封装：那条链路是让用户挑文档，
 * 不区分整体/局部问法。
 */
export async function rewriteQuery(query: string, signal?: AbortSignal): Promise<string> {
  return (await analyzeQuery(query, signal)).rewritten;
}
