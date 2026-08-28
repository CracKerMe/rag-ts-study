import { logger } from '../logger.js';
import { complete, type ChatMessage } from '../services/llm.js';
import { listChunksByDocId, listDocs } from '../services/weaviate.js';
import { initDb, listDocuments } from '../services/db.js';
import type { EvalCase, EvalDataset } from './types.js';

/** 太短的分块（目录页、页眉、空行残留）问不出有效问题，直接跳过 */
const MIN_CHUNK_CHARS = 120;

/**
 * 候选池相对目标题量的倍数。均匀抽样必然会撞上参考文献、作者列表、图表片段这类
 * 出不了题的分块（论文类文档尤其多），只抽 perSource 个会导致实际产出远少于预期，
 * 所以多抽几倍作为候选，凑够题数即停。
 */
const CANDIDATE_MULTIPLIER = 4;

const SYSTEM_PROMPT = [
  '你是检索评测数据集的出题助手。给你一段来自真实知识库的文档分块，请据此出一道检索问题。',
  '要求：',
  '- 问题必须能且只能靠这段内容回答，答案就在这段文字里；',
  '- 站在真实用户的角度提问，用自然口语，不要写成"根据上文…"这类元问法；',
  '- 不要照抄原文的独特长句，尽量换一种说法，这样才能考察语义召回而不是字面匹配；',
  '- 如果这段内容含具体数值、编号、专有名词，优先围绕它出题；',
  '- category 从这几个里选一个最贴切的：事实查询 / 数值细节 / 概念解释 / 流程步骤 / 故障排查；',
  '- 只输出一个 JSON 对象：{"query":"...","category":"..."}，不要加解释、不要用代码块包裹。',
  '- 如果这段内容没有实质信息（目录、页码、空白），输出 {"skip":true}。',
].join('\n');

interface GeneratedCase {
  query?: string;
  category?: string;
  skip?: boolean;
}

/** 模型有时仍会套一层 ```json，容错地抠出第一个 JSON 对象 */
function parseGenerated(raw: string): GeneratedCase | null {
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]) as GeneratedCase;
  } catch {
    return null;
  }
}

/** 均匀抽样，保证问题覆盖整篇文档而不是挤在开头 */
function sample<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items;
  const step = items.length / count;
  return Array.from({ length: count }, (_, i) => items[Math.floor(i * step)]);
}

/**
 * 参考文献 / 引用列表出不了有意义的检索题，但字数往往过得了 MIN_CHUNK_CHARS。
 * 先用廉价的字面特征筛掉，省下真金白银的 LLM 调用。
 */
function looksLikeReferences(text: string): boolean {
  const arxiv = (text.match(/arXiv[:\s]/gi) ?? []).length;
  const urls = (text.match(/https?:\/\//g) ?? []).length;
  const years = (text.match(/\b(19|20)\d{2}\b/g) ?? []).length;
  return arxiv >= 2 || urls >= 3 || (years >= 4 && urls >= 1);
}

export interface GenerateOptions {
  projectId: string;
  projectName?: string;
  /** 只针对这些来源出题（按文件名匹配，支持后缀）；留空表示项目下全部来源 */
  sources?: string[];
  /** 每个来源出多少题 */
  perSource: number;
}

/**
 * 从目标项目「已入库的真实分块」反向生成评测用例：抽样分块 -> LLM 就该块出题 ->
 * 该块即为标准答案（gold）。因此数据集始终对齐目标项目的语料，换项目只需重跑一次生成。
 */
export async function generateDataset(opts: GenerateOptions): Promise<EvalDataset> {
  const { projectId, projectName, perSource } = opts;

  const docs = await listDocs(projectId);
  if (docs.length === 0) {
    throw new Error(`[eval] 项目 ${projectId} 下没有已入库的文档，请先 ingest 再生成评测集`);
  }
  // 向量库只给得出 docId，文件名照例从业务表关联；--source 传的是文件名，也在这里落成 docId
  initDb();
  const names = new Map(listDocuments(projectId).map((d) => [d.docId, d.filename]));
  const allSources = docs.map((doc) => ({ ...doc, filename: names.get(doc.docId) ?? '' }));
  const targets = opts.sources?.length
    ? allSources.filter((s) => opts.sources!.some((want) => s.filename === want || s.filename.endsWith(want)))
    : allSources;
  if (targets.length === 0) {
    throw new Error(`[eval] 指定的来源在项目 ${projectId} 下不存在：${opts.sources?.join(', ')}`);
  }

  const cases: EvalCase[] = [];
  for (const target of targets) {
    const label = target.filename || `文档 ${target.docId.slice(0, 12)}`;
    const all = await listChunksByDocId(target.docId, projectId);
    const eligible = all.filter((c) => c.text.trim().length >= MIN_CHUNK_CHARS && !looksLikeReferences(c.text));
    if (eligible.length === 0) {
      logger.warn(`[eval] ${label} 没有可出题的分块（过短或全是参考文献），跳过`);
      continue;
    }

    const candidates = sample(eligible, perSource * CANDIDATE_MULTIPLIER);
    logger.info(`[eval] ${label}：${all.length} 个分块，${eligible.length} 个可用，目标出 ${perSource} 题`);

    let produced = 0;
    let attempted = 0;
    for (const chunk of candidates) {
      if (produced >= perSource) break;
      attempted++;

      const messages: ChatMessage[] = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `文档：${label}\n${chunk.heading ? `所属标题：${chunk.heading}\n` : ''}\n分块内容：\n${chunk.text}` },
      ];

      let generated: GeneratedCase | null = null;
      try {
        generated = parseGenerated(await complete(messages, { maxTokens: 300, temperature: 0.3 }));
      } catch (err) {
        logger.warn(`[eval] ${label} 块 ${chunk.chunkIndex} 出题失败：${err instanceof Error ? err.message : String(err)}`);
        continue;
      }

      if (!generated || generated.skip || !generated.query?.trim()) {
        logger.debug(`[eval] ${label} 块 ${chunk.chunkIndex} 模型判定无实质内容，跳过`);
        continue;
      }

      cases.push({
        id: `${label.split(/[/\\]/).pop()}#${chunk.chunkIndex}`,
        query: generated.query.trim(),
        category: generated.category?.trim() || undefined,
        gold: {
          docId: target.docId,
          filename: target.filename || undefined,
          chunkIndex: chunk.chunkIndex,
          // 取一段足够独特的正文做兜底锚点，规避重新分块后 chunkIndex 漂移
          snippet: chunk.text.trim().slice(0, 60),
        },
        note: chunk.heading || undefined,
      });
      produced++;
    }

    if (produced < perSource) {
      logger.warn(`[eval] ${label} 只出到 ${produced}/${perSource} 题（试了 ${attempted} 个分块），该文档可出题的实质内容有限`);
    }
  }

  if (cases.length === 0) {
    throw new Error('[eval] 未能生成任何用例，请检查 LLM 配置或换更有内容的文档');
  }

  return {
    projectId,
    projectName,
    generatedAt: new Date().toISOString(),
    sources: targets.map((t) => ({ docId: t.docId, filename: t.filename })),
    cases,
  };
}
