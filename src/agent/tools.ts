import { config } from '../config.js';
import { embedder } from '../services/embedder.js';
import type { ToolDefinition } from '../services/llm.js';
import { hybridSearch, nearVectorSearch } from '../services/weaviate.js';
import type { RetrievedChunk } from '../types.js';
import type { AgentEvent, AgentMode, DocBlock, EditProposal } from './types.js';

/** 工具执行期间共享的会话上下文 */
export interface ToolContext {
  blocks: DocBlock[];
  selection?: { blockIds: number[]; text: string } | null;
  emit: (event: AgentEvent) => void;
  /** 本轮累计召回到的来源（去重后在 done 前统一下发） */
  sources: RetrievedChunk[];
  /** 本轮已产出的编辑提案 */
  edits: EditProposal[];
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
    const { topK, searchMode, hybridAlpha } = config.retrieval;
    const k = Math.min(Math.max(asInt(args.top_k, topK), 1), 20);
    const [vector] = await embedder.embed([query]);
    const chunks =
      searchMode === 'hybrid' ? await hybridSearch(query, vector, k, hybridAlpha) : await nearVectorSearch(vector, k);

    for (const c of chunks) {
      const dup = ctx.sources.some((s) => s.source === c.source && s.chunkIndex === c.chunkIndex);
      if (!dup) ctx.sources.push(c);
    }

    if (chunks.length === 0) {
      return { ok: true, summary: `知识库无「${query}」相关资料`, content: '（知识库中没有检索到相关资料）' };
    }
    const body = chunks
      .map((c, i) => `[资料${i + 1}]（来源: ${c.source}，块 ${c.chunkIndex}）\n${c.text}`)
      .join('\n\n');
    return { ok: true, summary: `召回 ${chunks.length} 条资料`, content: body };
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
        '这是提案，会在编辑器里以 diff 呈现，由用户 Accept 后才真正生效。一次回复可连续提出多处。',
      parameters: {
        type: 'object',
        properties: {
          block_id: { type: 'integer', description: '目标块序号' },
          find: { type: 'string', description: '块内要被替换的原文片段，必须与原文逐字一致；省略则替换整块' },
          replace: { type: 'string', description: '替换后的新文本（纯文本或 Markdown 行内语法）' },
          reason: { type: 'string', description: '一句话说明为什么这样改，会展示给用户' },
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

    const edit: EditProposal = {
      id: nextEditId(ctx),
      kind: 'replace',
      blockId,
      blockText: block.text,
      find,
      replacement,
      reason: asString(args.reason, '优化表达'),
    };
    ctx.edits.push(edit);
    ctx.emit({ type: 'edit', edit });
    return {
      ok: true,
      summary: `建议修改 ${blockLabel(block)}`,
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

    const edit: EditProposal = {
      id: nextEditId(ctx),
      kind: 'insert',
      blockId: afterId,
      blockText: afterId >= 0 ? (findBlock(ctx, afterId)?.text ?? '') : '',
      replacement: content,
      reason: asString(args.reason, '补充内容'),
    };
    ctx.edits.push(edit);
    ctx.emit({ type: 'edit', edit });
    return {
      ok: true,
      summary: afterId >= 0 ? `建议在块 ${afterId} 后插入内容` : '建议在文档开头插入内容',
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
    return { ok: true, summary: `建议删除 ${blockLabel(block)}`, content: `已提出删除提案（等待用户 Accept）：块 ${blockId}。` };
  },
};

const ALL_TOOLS: Tool[] = [readBlocks, findInDocument, searchKnowledge, proposeReplace, proposeInsert, proposeDelete];

/** 按模式暴露工具：ask 模式只读，agent 模式可提出编辑 */
export function toolsForMode(mode: AgentMode): ToolDefinition[] {
  return ALL_TOOLS.filter((t) => mode === 'agent' || !t.mutating).map((t) => t.definition);
}

/** 执行一次工具调用；参数解析失败会作为工具错误回填给模型，让它自行纠正而不是中断整个会话 */
export async function executeTool(name: string, rawArgs: string, ctx: ToolContext): Promise<ToolOutcome> {
  const tool = ALL_TOOLS.find((t) => t.definition.function.name === name);
  if (!tool) return fail(`未知工具 ${name}`, `可用工具：${ALL_TOOLS.map((t) => t.definition.function.name).join(', ')}`);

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
