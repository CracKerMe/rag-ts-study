import { config } from '../config.js';
import type { ToolDefinition } from '../services/llm.js';
import { retrieveChunks } from '../services/retrieve.js';
import { buildGlobalContext } from '../services/globalContext.js';
import { listProjectSources, resolveDocumentsIn } from '../services/db.js';
import { readScope } from '../services/weaviate.js';
import { displayName } from '../rag.js';
import { addMemory } from '../services/db.js';
import type { RetrievedChunk } from '../types.js';
import type { AgentEvent, AgentMode, AgentToolMeta, DocBlock, EditProposal, ProposalSource } from './types.js';

/** 工具执行期间共享的会话上下文 */
export interface ToolContext {
  projectId: string;
  blocks: DocBlock[];
  selection?: { blockIds: number[]; text: string } | null;
  emit: (event: AgentEvent) => void;
  /** 本轮累计召回到的来源（去重后在 done 前统一下发） */
  sources: RetrievedChunk[];
  /** 本轮已产出的编辑提案 */
  edits: EditProposal[];
  /** 「检索来源」面板里启用的来源；undefined 表示不过滤，[] 表示用户关闭了全部来源 */
  /** 用户在「来源」面板里启用的文档标识（docId）；空数组表示一个都没启用 */
  enabledSources?: string[];
  /** 本轮已提案过的 (blockId, find) 组合，防止模型对同一处重复提案 */
  proposedKeys: Set<string>;
  /** 本轮 search_knowledge 按归一化 query 缓存的结果，避免重复 embed+检索 */
  searchCache: Map<string, ToolOutcome>;
}

export interface ToolOutcome {
  ok: boolean;
  /** 回填给 LLM 的工具结果文本 */
  content: string;
  /** 展示在 UI trace 上的一行摘要 */
  summary: string;
}

type ToolHandler = (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome> | ToolOutcome;

interface Tool {
  definition: ToolDefinition;
  handler: ToolHandler;
  /** 会改动文档的工具，只在 agent 模式下开放 */
  mutating: boolean;
}

// ---------- 参数读取（模型给的参数经常是字符串化的数字，统一容错） ----------

function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (v == null) return fallback;
  return String(v);
}

function asInt(v: unknown, fallback: number): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.trunc(v);
  const parsed = Number.parseInt(asString(v), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function fail(summary: string, hint?: string): ToolOutcome {
  return { ok: false, summary, content: `错误：${summary}${hint ? `\n${hint}` : ''}` };
}

function blockLabel(b: DocBlock): string {
  const kind = b.type === 'heading' ? `h${b.level ?? 1}` : b.type;
  return `#${b.id} (${kind})`;
}

function findBlock(ctx: ToolContext, id: number): DocBlock | undefined {
  return ctx.blocks.find((b) => b.id === id);
}

function nextEditId(ctx: ToolContext): string {
  return `edit-${ctx.edits.length + 1}-${Math.random().toString(36).slice(2, 7)}`;
}

// ---------- 来源引用（propose_* 的 sources 参数） ----------
//
// ctx.sources 只追加、不重排也不删除，所以"在 ctx.sources 里的下标"就是本轮稳定的引用坐标。
// 对模型暴露的是它的短编号 S1/S2…——让模型复述 64 位 sha256 的 docId 只会抄错，
// 而编号短到不可能出错，且能在 search_knowledge 的结果里逐条标出来。

const SNIPPET_MAX = 160;

/** ctx.sources 下标 -> 对模型暴露的短编号 */
function sourceRef(index: number): string {
  return `S${index + 1}`;
}

/** 解析模型给的引用编号：容忍 "S1" / "s1" / "1" / "[S1]" 几种写法，越界或不是数字都返回 -1 */
function parseSourceRef(raw: unknown): number {
  const text = asString(raw).trim().replace(/^\[|\]$/g, '');
  const m = /^[sS]?(\d+)$/.exec(text);
  if (!m) return -1;
  return Number.parseInt(m[1], 10) - 1;
}

function snippetOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET_MAX ? `${flat.slice(0, SNIPPET_MAX)}…` : flat;
}

/**
 * 把模型给的来源编号解析成提案要带的 ProposalSource。
 *
 * 校验失败时不静默丢弃，而是照 `find` 那套把错误连同"本轮有哪些可用编号"回填给模型，
 * 让它自己纠正——静默丢弃会让正文里出现"看着有依据、其实没引用"的改动，比报错更糟。
 */
function resolveProposalSources(raw: unknown, ctx: ToolContext): { sources?: ProposalSource[]; error?: ToolOutcome } {
  if (raw == null) return {};
  const list = Array.isArray(raw) ? raw : [raw];
  if (list.length === 0) return {};

  const available =
    ctx.sources.length > 0
      ? ctx.sources.map((c, i) => `${sourceRef(i)} = ${displayName(c) || '未命名来源'} 第 ${c.chunkIndex} 块`).join('\n')
      : '（本轮还没有检索过知识库，没有任何可引用的来源）';

  const resolved: ProposalSource[] = [];
  for (const item of list) {
    const index = parseSourceRef(item);
    const chunk = index >= 0 ? ctx.sources[index] : undefined;
    if (!chunk) {
      return {
        error: fail(
          `sources 里的 ${JSON.stringify(asString(item))} 不是本轮检索到的来源编号`,
          `只能引用 search_knowledge 实际返回过的来源。本轮可用编号：\n${available}\n` +
            '如果这处改动本来就没有知识库依据（纯语言润色），把 sources 省略掉即可，不要编造。',
        ),
      };
    }
    if (resolved.some((r) => r.docId === chunk.docId && r.chunkIndex === chunk.chunkIndex)) continue;
    resolved.push({
      ref: sourceRef(index),
      docId: chunk.docId,
      filename: displayName(chunk),
      chunkIndex: chunk.chunkIndex,
      snippet: snippetOf(chunk.text),
      sourceProjectId: chunk.sourceProjectId,
      version: chunk.sourceVersion,
    });
  }
  return { sources: resolved.length > 0 ? resolved : undefined };
}

/** propose_replace / propose_insert 共用的 sources 参数声明 */
const SOURCES_PARAM = {
  type: 'array',
  items: { type: 'string' },
  description:
    '这处改动依据的知识库来源编号（search_knowledge 结果里的 ref，如 ["S1","S3"]）。' +
    '凡是依据检索资料写的内容都必须填；纯语言润色没有资料依据时省略，不要编造。',
} as const;

// ---------- 块状态同步 ----------
//
// propose_* 提案会在客户端立即落进文档（以待审阅 diff 的形式插入/改写真实节点），并非等到
// 用户 Accept 才生效。但 ctx.blocks 只是本轮开始时的一份快照，工具调用不会自动刷新它——
// 从空文档连续生成整篇文档时，第二次 propose_insert 引用的 after_block_id 仍是第一次插入前
// 的旧序号，读到的 blockText 也是旧快照，于是要么插错位置，要么后续 propose_replace/find
// 对不上真实块正文而被判定"无法定位"。这里在每次提案后同步更新 ctx.blocks，让同一轮里
// 后续的工具调用看到的是"假设这条提案已经落地"之后的块结构。

/** 把一段 Markdown 粗略切成顶层块，用来估计 propose_insert 会在文档里产生几个新块 */
function splitMarkdownBlocks(content: string): Array<{ type: string; level?: number; text: string }> {
  const chunks = content
    .split(/\n{2,}/)
    .map((c) => c.trim())
    .filter(Boolean);
  if (chunks.length === 0) return [{ type: 'paragraph', text: content.trim() }];
  return chunks.map((chunk) => {
    const heading = /^(#{1,6})\s+(.*)$/.exec(chunk);
    if (heading && !chunk.includes('\n')) {
      return { type: 'heading', level: heading[1].length, text: heading[2].trim() };
    }
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    const isList = lines.length > 0 && lines.every((l) => /^[-*]\s+/.test(l) || /^\d+[.)]\s+/.test(l));
    if (isList) {
      return { type: 'bulletList', text: lines.map((l) => l.replace(/^[-*]\s+|^\d+[.)]\s+/, '')).join('') };
    }
    return { type: 'paragraph', text: chunk.replace(/\s+/g, ' ') };
  });
}

function renumber(blocks: DocBlock[]): void {
  blocks.forEach((b, i) => {
    b.id = i;
  });
}

function syncInsert(ctx: ToolContext, afterId: number, content: string): void {
  const idx = afterId < 0 ? 0 : ctx.blocks.findIndex((b) => b.id === afterId) + 1;
  const inserted: DocBlock[] = splitMarkdownBlocks(content).map((b) => ({ id: 0, type: b.type, level: b.level, text: b.text }));
  ctx.blocks.splice(idx, 0, ...inserted);
  renumber(ctx.blocks);
}

function syncReplace(ctx: ToolContext, blockId: number, find: string | undefined, replacement: string): void {
  const block = ctx.blocks.find((b) => b.id === blockId);
  if (!block) return;
  block.text = find ? block.text.split(find).join(replacement) : replacement.replace(/\s+/g, ' ');
}

function syncDelete(ctx: ToolContext, blockId: number): void {
  const idx = ctx.blocks.findIndex((b) => b.id === blockId);
  if (idx === -1) return;
  ctx.blocks.splice(idx, 1);
  renumber(ctx.blocks);
}

// ---------- 工具实现 ----------

const readBlocks: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'read_blocks',
      description:
        '读取文档中连续若干个块的完整正文。文档大纲只给了每块的开头，要基于原文修改前必须先用本工具读全文。单次最多 30 块。',
      parameters: {
        type: 'object',
        properties: {
          start: { type: 'integer', description: '起始块序号（含）' },
          end: { type: 'integer', description: '结束块序号（含）；缺省为 start' },
        },
        required: ['start'],
      },
    },
  },
  handler: (args, ctx) => {
    const start = asInt(args.start, 0);
    const end = Math.min(asInt(args.end, start), start + 29);
    const picked = ctx.blocks.filter((b) => b.id >= start && b.id <= end);
    if (picked.length === 0) {
      return fail(`块 ${start}..${end} 不存在`, `文档共有 ${ctx.blocks.length} 块，序号范围 0..${ctx.blocks.length - 1}。`);
    }
    const body = picked.map((b) => `[块 ${b.id}] <${b.type}${b.level ? ` level=${b.level}` : ''}>\n${b.text}`).join('\n\n');
    return { ok: true, summary: `读取块 ${picked[0].id}–${picked[picked.length - 1].id}`, content: body };
  },
};

const findInDocument: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'find_in_document',
      description: '在当前文档正文中按关键词检索，返回命中的块序号与上下文片段。用于快速定位要修改的位置。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词或短语（大小写不敏感）' },
          limit: { type: 'integer', description: '最多返回多少块，默认 8' },
        },
        required: ['query'],
      },
    },
  },
  handler: (args, ctx) => {
    const query = asString(args.query).trim();
    if (!query) return fail('query 不能为空');
    const limit = Math.min(Math.max(asInt(args.limit, 8), 1), 20);
    const needle = query.toLowerCase();
    const hits = ctx.blocks.filter((b) => b.text.toLowerCase().includes(needle)).slice(0, limit);
    if (hits.length === 0) {
      return { ok: true, summary: `未命中「${query}」`, content: `文档中没有包含「${query}」的块。` };
    }
    const body = hits
      .map((b) => {
        const idx = b.text.toLowerCase().indexOf(needle);
        const from = Math.max(0, idx - 60);
        const snippet = b.text.slice(from, idx + needle.length + 60);
        return `[块 ${b.id}] …${snippet}…`;
      })
      .join('\n');
    return { ok: true, summary: `命中 ${hits.length} 块`, content: body };
  },
};

const searchKnowledge: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        '在向量知识库中检索与查询相关的资料片段（已入库的历史文档）。当需要事实依据、术语口径、既往写法时调用。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索问题或关键词' },
          top_k: { type: 'integer', description: '返回条数，默认取服务端配置' },
        },
        required: ['query'],
      },
    },
  },
  handler: async (args, ctx) => {
    const query = asString(args.query).trim();
    if (!query) return fail('query 不能为空');
    if (ctx.enabledSources && ctx.enabledSources.length === 0) {
      return {
        ok: true,
        summary: '知识库中没有已启用的检索来源',
        content: '（知识库中没有已启用的检索来源，请提示用户在「来源」面板中启用至少一个文档后再检索）',
      };
    }
    const cacheKey = `${query.toLowerCase()}::${asInt(args.top_k, 0)}`;
    const cached = ctx.searchCache.get(cacheKey);
    if (cached) return { ...cached, summary: `${cached.summary}（本轮已检索过，复用结果）` };

    const { topK } = config.retrieval;
    const k = Math.min(Math.max(asInt(args.top_k, topK), 1), 20);
    const chunks = await retrieveChunks(query, k, ctx.projectId, ctx.enabledSources);

    // 记下每条命中在 ctx.sources 里的下标：它就是回填给模型的引用编号（sourceRef）。
    // 已经出现过的来源复用旧下标，模型在后续轮里引用同一份资料时编号不会漂移。
    const refIndexes = chunks.map((c) => {
      const existing = ctx.sources.findIndex((s) => s.docId === c.docId && s.chunkIndex === c.chunkIndex);
      if (existing !== -1) return existing;
      return ctx.sources.push(c) - 1;
    });

    if (chunks.length === 0) {
      const outcome: ToolOutcome = { ok: true, summary: `知识库无「${query}」相关资料`, content: '（知识库中没有检索到相关资料）' };
      ctx.searchCache.set(cacheKey, outcome);
      return outcome;
    }
    const body = chunks
      .map(
        (c, i) =>
          `<source ref="${sourceRef(refIndexes[i])}" name=${JSON.stringify(displayName(c))} chunk="${c.chunkIndex}">\n${c.text}\n</source>`,
      )
      .join('\n\n');
    const outcome: ToolOutcome = {
      ok: true,
      summary: `召回 ${chunks.length} 条资料`,
      content: `${body}\n\n（依据以上资料提出改动时，在 propose_* 的 sources 里填对应的 ref，如 ["${sourceRef(refIndexes[0])}"]。）`,
    };
    ctx.searchCache.set(cacheKey, outcome);
    return outcome;
  },
};

/**
 * 「项目里有哪些文档」——在此之前 Agent 完全看不见这件事，只能拿关键词盲搜。
 *
 * 这一条空白同时挡住了两类最常被要求的活：「这两版有什么差异」和「从这几份里各抽一组字段出来」。
 * 它们都要先能**点名文档**，而不是碰运气让向量检索把对的那份捞上来。
 */
const listSources: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'list_sources',
      description:
        '列出当前项目可检索的知识库文档（编号 + 文件名）。需要按文档办事时先调用它：' +
        '比较两份文档的差异、从多份文档里逐份抽取信息、或者用户提到的文件名你拿不准对应哪一份。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  handler: (_args, ctx) => {
    const enabled = ctx.enabledSources;
    if (enabled && enabled.length === 0) {
      return { ok: true, summary: '没有已启用的来源', content: '（「来源」面板里一个文档都没启用，请提示用户先启用）' };
    }
    // 与检索同源：用户在「来源」面板里关掉的文档，这里也不该列出来
    const scope = readScope(ctx.projectId);
    const docIds = enabled ?? listProjectSources(ctx.projectId).filter((r) => r.enabled).map((r) => r.docId);
    if (docIds.length === 0) {
      return { ok: true, summary: '项目里还没有文档', content: '（这个项目下还没有已入库的知识库文档）' };
    }
    const rows = resolveDocumentsIn(scope, docIds);
    if (rows.length === 0) {
      return { ok: true, summary: '项目里还没有文档', content: '（这个项目下还没有已入库的知识库文档）' };
    }
    const lines = rows.map((r, i) => `D${i + 1}\t${r.filename || '（未命名）'}\t版本 ${r.version}`);
    return {
      ok: true,
      summary: `列出 ${rows.length} 份文档`,
      content: `${lines.join('\n')}\n\n（用 read_source 按编号 D1/D2… 或文件名读取某一份的正文。）`,
    };
  },
};

/**
 * 按编号/文件名读一份来源的正文。
 *
 * 复用「全局性问题按目录取正文」那条路径（buildGlobalContext）：按章节优先级在字符预算内取，
 * 而不是简单截断——截断会把结论章节（通常在文末）整个切掉，恰好丢的就是最该保留的部分。
 * 读到的分块同样进 ctx.sources，所以基于它提出的改动照样能用 sources 引用编号溯源。
 */
const readSource: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'read_source',
      description:
        '读取知识库里某一份文档的正文（按章节优先级在预算内取，不是全文）。' +
        '用于逐份对比、逐份抽取这类"必须点名文档"的任务；只想找某个事实时用 search_knowledge 更省。',
      parameters: {
        type: 'object',
        properties: {
          source: { type: 'string', description: 'list_sources 给出的编号（如 D1）或文件名' },
        },
        required: ['source'],
      },
    },
  },
  handler: async (args, ctx) => {
    const input = asString(args.source).trim();
    if (!input) return fail('source 不能为空');

    const scope = readScope(ctx.projectId);
    const enabled = ctx.enabledSources;
    const docIds = enabled ?? listProjectSources(ctx.projectId).filter((r) => r.enabled).map((r) => r.docId);
    const rows = resolveDocumentsIn(scope, docIds);
    if (rows.length === 0) return fail('这个项目下还没有已入库的文档');

    const byIndex = /^[dD](\d+)$/.exec(input);
    let target = byIndex ? rows[Number.parseInt(byIndex[1], 10) - 1] : undefined;
    if (!target) {
      const needle = input.toLowerCase();
      target =
        rows.find((r) => r.filename.toLowerCase() === needle) ??
        rows.find((r) => r.filename.toLowerCase().includes(needle));
    }
    if (!target) {
      return fail(
        `找不到来源「${input}」`,
        `当前可用：\n${rows.map((r, i) => `D${i + 1}\t${r.filename || '（未命名）'}`).join('\n')}`,
      );
    }

    const chunks = await buildGlobalContext([target.docId], ctx.projectId);
    if (chunks.length === 0) return fail(`来源「${target.filename}」读不到正文`, '它可能刚被删除或重新入库中。');

    // 与 search_knowledge 共用一套引用编号，读来的内容照样能被 propose_* 的 sources 指名
    const refIndexes = chunks.map((c) => {
      const existing = ctx.sources.findIndex((s) => s.docId === c.docId && s.chunkIndex === c.chunkIndex);
      if (existing !== -1) return existing;
      return ctx.sources.push(c) - 1;
    });

    const body = chunks
      .map((c, i) => `<source ref="${sourceRef(refIndexes[i])}" chunk="${c.chunkIndex}">\n${c.text}\n</source>`)
      .join('\n\n');
    const chars = chunks.reduce((sum, c) => sum + c.text.length, 0);
    return {
      ok: true,
      summary: `读取 ${target.filename || '未命名文档'}（${chunks.length} 块）`,
      content: `文档：${target.filename}（版本 ${target.version}）\n共取到 ${chunks.length} 块、${chars} 字符（按章节优先级在预算内选取，可能不是全文）。\n\n${body}`,
    };
  },
};

const proposeReplace: Tool = {
  mutating: true,
  definition: {
    type: 'function',
    function: {
      name: 'propose_replace',
      description:
        '对某一块提出替换建议。给出 find 时只替换块内该片段（精确字符串匹配，推荐，改动最小）；不给 find 时替换整块正文。' +
        '这是提案，会在编辑器里以 diff 呈现，由用户 Accept 后才真正生效。一次回复可连续提出多处。' +
        '如果这处改动有明显不同的写法（如更正式 vs 更简洁），可在 variants 里额外给出 1-2 个候选，供用户切换挑选。',
      parameters: {
        type: 'object',
        properties: {
          block_id: { type: 'integer', description: '目标块序号' },
          find: { type: 'string', description: '块内要被替换的原文片段，必须与原文逐字一致；省略则替换整块' },
          replace: { type: 'string', description: '替换后的新文本（纯文本或 Markdown 行内语法），作为默认候选' },
          variants: {
            type: 'array',
            items: { type: 'string' },
            description: '可选，额外的候选写法（最多 2 个），与 replace 风格/长度明显不同，而不是同义改写',
          },
          reason: { type: 'string', description: '一句话说明为什么这样改，会展示给用户' },
          sources: SOURCES_PARAM,
        },
        required: ['block_id', 'replace', 'reason'],
      },
    },
  },
  handler: (args, ctx) => {
    const blockId = asInt(args.block_id, -1);
    const block = findBlock(ctx, blockId);
    if (!block) return fail(`块 ${blockId} 不存在`, `合法序号范围 0..${ctx.blocks.length - 1}。`);

    const replacement = asString(args.replace);
    const find = asString(args.find).trim() ? asString(args.find) : undefined;
    if (find && !block.text.includes(find)) {
      return fail(
        `块 ${blockId} 中找不到 find 片段`,
        `请先用 read_blocks 读取块 ${blockId} 原文，find 必须与原文逐字一致（含标点）。当前块正文：\n${block.text.slice(0, 400)}`,
      );
    }
    if (!replacement.trim() && !find) return fail('replace 不能为空（若要删除整块请用 propose_delete）');
    const original = find ?? block.text;
    if (original === replacement) return fail('新旧内容完全相同，无需修改');

    const dedupeKey = `replace:${blockId}:${find ?? ''}`;
    if (ctx.proposedKeys.has(dedupeKey)) return fail(`块 ${blockId} 的这处内容已经提过案了`, '不要重复提交同一处修改，继续处理其他位置。');
    ctx.proposedKeys.add(dedupeKey);

    const variants = Array.isArray(args.variants)
      ? args.variants.map((v) => asString(v)).filter((v) => v.trim() && v !== replacement).slice(0, 2)
      : undefined;

    const cited = resolveProposalSources(args.sources, ctx);
    if (cited.error) {
      // 引用无效不算"这处已提过案"，撤回去重登记，模型改对编号后还能重提同一处
      ctx.proposedKeys.delete(dedupeKey);
      return cited.error;
    }

    const edit: EditProposal = {
      id: nextEditId(ctx),
      kind: 'replace',
      blockId,
      blockText: block.text,
      find,
      replacement,
      reason: asString(args.reason, '优化表达'),
      variants: variants && variants.length > 0 ? variants : undefined,
      sources: cited.sources,
    };
    ctx.edits.push(edit);
    ctx.emit({ type: 'edit', edit });
    syncReplace(ctx, blockId, find, replacement);
    const citedSuffix = cited.sources ? ` · 依据 ${cited.sources.map((c) => c.ref).join(' ')}` : '';
    return {
      ok: true,
      summary: `建议修改 ${blockLabel(block)}${citedSuffix}`,
      content: `已提出替换提案（等待用户 Accept）：块 ${blockId}，${original.length} 字 → ${replacement.length} 字。不要重复提交同一处修改。`,
    };
  },
};

const proposeInsert: Tool = {
  mutating: true,
  definition: {
    type: 'function',
    function: {
      name: 'propose_insert',
      description: '在某一块之后插入新内容（新增段落 / 小标题 / 列表）。支持 Markdown。同样是待用户 Accept 的提案。',
      parameters: {
        type: 'object',
        properties: {
          after_block_id: { type: 'integer', description: '插入到该序号的块之后；填 -1 表示插到文档最前面' },
          content: { type: 'string', description: '要插入的 Markdown 内容' },
          reason: { type: 'string', description: '一句话说明插入原因' },
          sources: SOURCES_PARAM,
        },
        required: ['after_block_id', 'content', 'reason'],
      },
    },
  },
  handler: (args, ctx) => {
    const afterId = asInt(args.after_block_id, -1);
    if (afterId >= 0 && !findBlock(ctx, afterId)) {
      return fail(`块 ${afterId} 不存在`, `合法序号范围 0..${ctx.blocks.length - 1}，或用 -1 插到文档开头。`);
    }
    const content = asString(args.content);
    if (!content.trim()) return fail('content 不能为空');

    const dedupeKey = `insert:${afterId}:${content}`;
    if (ctx.proposedKeys.has(dedupeKey)) return fail(`这处插入已经提过案了`, '不要重复提交同一处修改，继续处理其他位置。');
    ctx.proposedKeys.add(dedupeKey);

    const cited = resolveProposalSources(args.sources, ctx);
    if (cited.error) {
      ctx.proposedKeys.delete(dedupeKey);
      return cited.error;
    }

    const edit: EditProposal = {
      id: nextEditId(ctx),
      kind: 'insert',
      blockId: afterId,
      blockText: afterId >= 0 ? (findBlock(ctx, afterId)?.text ?? '') : '',
      replacement: content,
      reason: asString(args.reason, '补充内容'),
      sources: cited.sources,
    };
    ctx.edits.push(edit);
    ctx.emit({ type: 'edit', edit });
    syncInsert(ctx, afterId, content);
    const citedSuffix = cited.sources ? ` · 依据 ${cited.sources.map((c) => c.ref).join(' ')}` : '';
    return {
      ok: true,
      summary: (afterId >= 0 ? `建议在块 ${afterId} 后插入内容` : '建议在文档开头插入内容') + citedSuffix,
      content: `已提出插入提案（等待用户 Accept）：${content.length} 字。`,
    };
  },
};

const proposeDelete: Tool = {
  mutating: true,
  definition: {
    type: 'function',
    function: {
      name: 'propose_delete',
      description: '建议删除整块内容（冗余段落、重复表述等）。待用户 Accept 的提案。',
      parameters: {
        type: 'object',
        properties: {
          block_id: { type: 'integer', description: '要删除的块序号' },
          reason: { type: 'string', description: '一句话说明删除原因' },
        },
        required: ['block_id', 'reason'],
      },
    },
  },
  handler: (args, ctx) => {
    const blockId = asInt(args.block_id, -1);
    const block = findBlock(ctx, blockId);
    if (!block) return fail(`块 ${blockId} 不存在`, `合法序号范围 0..${ctx.blocks.length - 1}。`);

    const dedupeKey = `delete:${blockId}`;
    if (ctx.proposedKeys.has(dedupeKey)) return fail(`块 ${blockId} 已经提过删除案了`, '不要重复提交同一处修改，继续处理其他位置。');
    ctx.proposedKeys.add(dedupeKey);

    const edit: EditProposal = {
      id: nextEditId(ctx),
      kind: 'delete',
      blockId,
      blockText: block.text,
      replacement: '',
      reason: asString(args.reason, '内容冗余'),
    };
    ctx.edits.push(edit);
    ctx.emit({ type: 'edit', edit });
    syncDelete(ctx, blockId);
    return { ok: true, summary: `建议删除 ${blockLabel(block)}`, content: `已提出删除提案（等待用户 Accept）：块 ${blockId}。` };
  },
};

const setPlan: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'set_plan',
      description:
        '当用户的指令涉及多处/全文范围的改动时（如"全文润色""重写第二到第五章"），先调用本工具给出一份分步计划' +
        '（3-8 条，每条一句话，覆盖你打算依次处理的范围），再开始逐处 propose_*。简单的单点修改不需要调用。' +
        '一次任务只在开头调用一次。',
      parameters: {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: { type: 'string' },
            description: '计划步骤列表，按执行顺序排列',
          },
        },
        required: ['items'],
      },
    },
  },
  handler: (args, ctx) => {
    const items = Array.isArray(args.items) ? args.items.map((v) => asString(v).trim()).filter(Boolean).slice(0, 12) : [];
    if (items.length === 0) return fail('items 不能为空');
    ctx.emit({ type: 'plan', items });
    return { ok: true, summary: `给出 ${items.length} 步计划`, content: '计划已展示给用户，继续按计划执行。' };
  },
};

const rememberPreference: Tool = {
  mutating: false,
  definition: {
    type: 'function',
    function: {
      name: 'remember_preference',
      description:
        '当用户明确表达了一条会长期适用的偏好或规则时（例如写作风格、术语选用、格式要求），调用本工具记住它。' +
        '之后每次对话都会把已记住的偏好提醒给你，不必用户重复说明。只记真正长期有效的规则，不要记一次性的指令。',
      parameters: {
        type: 'object',
        properties: {
          content: { type: 'string', description: '要记住的偏好，用一句陈述句概括（如"术语统一用『用户』而非『客户』"）' },
        },
        required: ['content'],
      },
    },
  },
  handler: (args, ctx) => {
    const content = asString(args.content).trim();
    if (!content) return fail('content 不能为空');
    addMemory('agent_note', content, ctx.projectId);
    return { ok: true, summary: '已记住偏好', content: '已记住，后续对话会自动带上这条偏好。' };
  },
};

const ALL_TOOLS: Tool[] = [
  readBlocks,
  findInDocument,
  searchKnowledge,
  listSources,
  readSource,
  setPlan,
  rememberPreference,
  proposeReplace,
  proposeInsert,
  proposeDelete,
];

/** 工具的中文标签/说明——前端「工具开关」UI 与 trace 展示的唯一来源，避免前后端各写一份 */
const TOOL_LABELS: Record<string, { label: string; description: string }> = {
  read_blocks: { label: '读取文档', description: '读取文档中连续若干块的完整正文' },
  find_in_document: { label: '定位内容', description: '按关键词在文档中检索定位' },
  search_knowledge: { label: '检索知识库', description: '在向量知识库中检索相关资料' },
  list_sources: { label: '列出来源', description: '列出项目里可检索的文档，用于点名某一份办事' },
  read_source: { label: '读取来源', description: '读取某一份知识库文档的正文（按章节优先级取）' },
  set_plan: { label: '制定计划', description: '给出分步执行计划' },
  remember_preference: { label: '记住偏好', description: '记住用户长期有效的偏好/规则' },
  propose_replace: { label: '提出修改', description: '对某一块提出替换建议' },
  propose_insert: { label: '提出新增', description: '在某一块之后插入新内容' },
  propose_delete: { label: '提出删除', description: '建议删除整块内容' },
};

/** 供前端渲染工具目录/开关 UI；也是判断某个工具名是否合法的权威来源 */
export const TOOL_CATALOG: AgentToolMeta[] = ALL_TOOLS.map((t) => {
  const name = t.definition.function.name;
  const meta = TOOL_LABELS[name];
  return { name, label: meta?.label ?? name, description: meta?.description ?? t.definition.function.description, mutating: t.mutating };
});

/**
 * 按 mode + 预设工具开关暴露工具。mode 的 mutating 门槛是硬底线：
 * ask 模式下无论预设怎么配置都不会拿到 propose_* 工具；enabledToolNames 只能在这个底线之上做子集过滤，
 * 不能反向放开。enabledToolNames 为 undefined 表示预设未设置工具开关（即"全部允许"）。
 */
export function toolsForRequest(
  mode: AgentMode,
  enabledToolNames?: string[] | null,
  excludeToolNames?: string[] | null,
): ToolDefinition[] {
  return ALL_TOOLS.filter((t) => mode === 'agent' || !t.mutating)
    .filter((t) => !enabledToolNames || enabledToolNames.includes(t.definition.function.name))
    .filter((t) => !excludeToolNames?.includes(t.definition.function.name))
    .map((t) => t.definition);
}

/** @deprecated 用 toolsForRequest(mode) 替代；保留仅为兼容旧调用点 */
export function toolsForMode(mode: AgentMode): ToolDefinition[] {
  return toolsForRequest(mode);
}

/**
 * 执行一次工具调用；参数解析失败会作为工具错误回填给模型，让它自行纠正而不是中断整个会话。
 *
 * mode/enabledToolNames 在这里必须再校验一次——`toolsForRequest` 只是决定"暴露给模型哪些工具定义"，
 * 模型仍可能在响应里编造一个未暴露的工具名；不在执行入口兜底的话，mode 门槛和预设的工具开关都形同虚设。
 */
export async function executeTool(
  name: string,
  rawArgs: string,
  ctx: ToolContext,
  mode: AgentMode = 'agent',
  enabledToolNames?: string[] | null,
  excludeToolNames?: string[] | null,
): Promise<ToolOutcome> {
  const tool = ALL_TOOLS.find((t) => t.definition.function.name === name);
  if (!tool) return fail(`未知工具 ${name}`, `可用工具：${ALL_TOOLS.map((t) => t.definition.function.name).join(', ')}`);
  if (tool.mutating && mode !== 'agent') return fail(`工具 ${name} 仅在 agent 模式下可用`);
  if (enabledToolNames && !enabledToolNames.includes(name)) return fail(`工具 ${name} 未在当前预设中启用`);
  // 与 mode/预设同理：只在工具定义里藏起来是不够的，模型仍可能凭记忆编出这个名字来调
  if (excludeToolNames?.includes(name)) return fail(`工具 ${name} 在本轮被禁用`);

  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawArgs || '{}');
    args = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return fail(`工具 ${name} 的参数不是合法 JSON`, `收到：${rawArgs.slice(0, 200)}`);
  }

  try {
    return await tool.handler(args, ctx);
  } catch (err) {
    return fail(`工具 ${name} 执行失败：${err instanceof Error ? err.message : String(err)}`);
  }
}
