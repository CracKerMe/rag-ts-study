import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from './logger.js';
import { ingestText } from './ingest.js';
import { answerQuestion, improveText, searchSources } from './rag.js';
import { completeInline } from './complete.js';
import { runAgent } from './agent/loop.js';
import type { AgentEvent, AgentMode, AgentRequest, AgentTurn, DocBlock, EditProposal } from './agent/types.js';
import { config } from './config.js';
import { deleteBySource, ensureSchema, listChunksBySource, listSources, waitForReady } from './services/weaviate.js';
import { isSupported, parseDocument } from './services/document.js';
import {
  addMemory,
  appendMessage,
  createSession,
  decideProposal,
  deleteDocument,
  deleteMemory,
  deleteSession,
  getSession,
  initDb,
  listAllMemories,
  listDocuments,
  listMessages,
  listSessions,
  maybeRenameSession,
  saveProposal,
} from './services/db.js';

const app = express();
app.use(express.json({ limit: '8mb' })); // Agent 请求会带上整篇文档的块列表

// TanStack Router 前端生产构建；API 与 SPA 同源部署。
const here = fileURLToPath(new URL('.', import.meta.url));
const frontendDist = join(here, '../frond-client/dist');
app.use(express.static(frontendDist));

// 上传：写入系统临时目录并保留原始扩展名，便于 parseDocument 识别
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, tmpdir()),
  filename: (_req, file, cb) => {
    const ext = extname(file.originalname).toLowerCase();
    cb(null, `rag-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  },
});

/**
 * 修复 multer 2.x 默认按 latin1 解码 multipart 中 UTF-8 字节导致的文件名乱码。
 * 浏览器以 UTF-8 发送 Content-Disposition 的 filename，multer/busboy 默认按 latin1 解码，
 * 会得到 "å·®æ—\u0085æŠ¥é”€-v2.md" 这种被错解的字节序列；
 * 我们将 latin1 字符串重新作为 UTF-8 字节解读即可还原。仅当结果不含替换字符 \uFFFD 时才采用。
 */
function repairFilename(raw: string): string {
  if (!raw) return raw;
  // 仅当字符串里出现高位字节（>0x7F）时才尝试反转，避免把真正的 latin1 当作 UTF-8 误转
  let hasHighByte = false;
  for (let i = 0; i < raw.length; i++) {
    if (raw.charCodeAt(i) > 0x7f) { hasHighByte = true; break; }
  }
  if (!hasHighByte) return raw;
  try {
    const buf = Buffer.from(raw, 'latin1');
    const utf8 = buf.toString('utf8');
    if (utf8 && !utf8.includes('\uFFFD')) return utf8;
  } catch {
    /* fallthrough */
  }
  return raw;
}

const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (_req, file, cb) => {
    const fixed = repairFilename(file.originalname);
    if (fixed !== file.originalname) file.originalname = fixed;
    if (isSupported(file.originalname)) cb(null, true);
    else cb(new Error('仅支持 .pdf / .docx / .md / .markdown / .txt 文件'));
  },
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// 文件上传：解析 -> 入库 -> 返回文本与 HTML（供 Agent Editor 加载）
app.post('/upload', upload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: '缺少 file 字段（表单字段名须为 file）' });
    return;
  }
  try {
    logger.info(`[upload] 收到上传: ${req.file.originalname}`);
    const doc = await parseDocument(req.file.path);
    const chunks = doc.text.trim() ? (await ingestText(doc.text, req.file.originalname)).chunks : 0;
    res.json({
      ok: true,
      source: req.file.originalname,
      format: doc.format,
      text: doc.text,
      html: doc.html,
      chunks,
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    await rm(req.file.path, { force: true }).catch(() => {});
  }
});

// 兼容旧 playground：上传入库（多格式）
app.post('/ingest', upload.single('file'), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: '缺少 file 字段（表单字段名须为 file）' });
    return;
  }
  try {
    logger.info(`[ingest] 收到上传: ${req.file.originalname}`);
    const doc = await parseDocument(req.file.path);
    const result = await ingestText(doc.text, req.file.originalname);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    await rm(req.file.path, { force: true }).catch(() => {});
  }
});

// 「检索来源」面板：列出已入库文档（按 source 分组）
app.get('/sources', async (_req, res) => {
  try {
    const sources = await listSources();
    const versions = new Map(listDocuments().map((d) => [d.source, d]));
    const enriched = sources.map((s) => {
      const doc = versions.get(s.source);
      return { ...s, version: doc?.version ?? 1, updatedAt: doc ? new Date(doc.updatedAt).toISOString() : s.createdAt };
    });
    res.json({ ok: true, sources: enriched });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「检索来源」面板：预览某个来源的全部分块（按标题分组展示，不做无损拼接）
app.get('/sources/:source/chunks', async (req, res) => {
  const source = decodeURIComponent(req.params.source ?? '').trim();
  if (!source) {
    res.status(400).json({ error: '缺少 source 参数' });
    return;
  }
  try {
    const chunks = await listChunksBySource(source);
    res.json({ ok: true, source, chunks });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「添加来源 · 检索召回」：按 query 召回并按来源聚合，供用户勾选后加入检索范围
app.post('/sources/search', async (req, res) => {
  const query = String(req.body?.query ?? '').trim();
  if (!query) {
    res.status(400).json({ error: '缺少 query 字段' });
    return;
  }
  try {
    const limit = Math.min(Math.max(Number(req.body?.limit) || config.retrieval.topK * 3, 1), 100);
    const results = await searchSources(query, limit);
    res.json({ ok: true, results });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「检索来源」面板：删除某个来源的全部分块
app.delete('/sources/:source', async (req, res) => {
  const source = decodeURIComponent(req.params.source ?? '').trim();
  if (!source) {
    res.status(400).json({ error: '缺少 source 参数' });
    return;
  }
  try {
    logger.info(`[sources] 删除来源: ${source}`);
    await deleteBySource(source);
    deleteDocument(source);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ---------- 会话持久化（历史 / 多会话切换） ----------

app.get('/sessions', (_req, res) => {
  res.json({ ok: true, sessions: listSessions() });
});

app.post('/sessions', (_req, res) => {
  const session = createSession(randomUUID());
  res.json({ ok: true, session });
});

app.get('/sessions/:id', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: '会话不存在' });
    return;
  }
  res.json({ ok: true, session, messages: listMessages(session.id) });
});

app.delete('/sessions/:id', (req, res) => {
  deleteSession(req.params.id);
  res.json({ ok: true });
});

// 用户在审阅层 Accept/Reject 一处提案后回调：Reject 附带的理由会作为长期记忆注入后续对话，
// 让 Agent 下次别再犯同样的问题，而不是每次都要用户重新解释一遍。
app.post('/proposals/:id/decision', (req, res) => {
  const id = req.params.id;
  const status = req.body?.status === 'accepted' ? 'accepted' : 'rejected';
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) : '';
  decideProposal(id, status, reason || undefined);
  if (status === 'rejected' && reason) {
    addMemory('reject_feedback', `用户拒绝过一处修改，理由："${reason}"——下次同类改动请避免同样的问题。`);
  }
  res.json({ ok: true });
});

// 长期记忆的透明化管理：用户应该能看到 Agent 记住了什么、并能删掉记错/过期的条目，
// 而不是一个只增不减的黑盒。
app.get('/memories', (_req, res) => {
  res.json({ ok: true, memories: listAllMemories() });
});

app.delete('/memories/:id', (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'id 必须是整数' });
    return;
  }
  deleteMemory(id);
  res.json({ ok: true });
});

/** 配置 SSE 响应头并返回 send 函数 */
function setupSSE(res: express.Response): (payload: unknown) => void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  return (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

// 流式问答（SSE）
app.post('/ask', async (req, res) => {
  const question = String(req.body?.question ?? '').trim();
  if (!question) {
    res.status(400).json({ error: '缺少 question 字段' });
    return;
  }

  const send = setupSSE(res);
  try {
    const { sources } = await answerQuestion(question, (token) => send({ type: 'delta', content: token }));
    send({ type: 'sources', sources });
    send({ type: 'done' });
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

// Agent Editor 改进（SSE）：选中文本 + 指令 -> 召回 -> LLM 流式改写
/**
 * 行内自动续写：光标在段落末尾停住时由前端触发。
 *
 * 刻意不走知识库检索——它是打字间隙里的一次轻量补全，多一次向量检索就会慢到
 * 用户已经继续敲下去了。要引用资料的场景交给 /agent。
 */
app.post('/complete', async (req, res) => {
  const before = String(req.body?.before ?? '');
  const heading = String(req.body?.heading ?? '').trim() || undefined;
  if (before.trim().length < 4) {
    res.json({ text: '' });
    return;
  }

  /**
   * 用户继续打字时前端会 abort 这次 fetch，这里同步掐断上游 LLM 请求，
   * 别让废弃的续写继续烧额度。
   *
   * 必须挂在 res 上、不能挂在 req 上：req（请求体读取流）在 express.json()
   * 消费完 body 后很快就会自己触发 'close'，跟客户端是否还连着毫无关系——
   * 挂在那上面会导致每次请求还没等 LLM 返回就被自己误伤为「已中断」，
   * 处理函数直接 return 而从不响应，请求就此挂死。res 的 'close' 才真正对应
   * 「客户端提前断开连接」这件事。
   */
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const text = await completeInline({ before, heading, signal: controller.signal });
    if (!res.writableEnded) res.json({ text });
  } catch (err) {
    if (controller.signal.aborted) return;
    logger.error(`[complete] ${err instanceof Error ? err.message : String(err)}`);
    if (!res.writableEnded) res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post('/improve', async (req, res) => {
  const text = String(req.body?.text ?? '').trim();
  const action = String(req.body?.action ?? 'improve').trim();
  if (!text) {
    res.status(400).json({ error: '缺少 text 字段（需为编辑器选中的文本）' });
    return;
  }

  const send = setupSSE(res);
  try {
    const { sources } = await improveText(text, action, (token) => send({ type: 'delta', content: token }));
    send({ type: 'sources', sources });
    send({ type: 'done' });
  } catch (err) {
    send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    res.end();
  }
});

/** 校验并规整前端传来的文档块列表（越界/超长数据在这里被挡掉，Agent 侧就不用再防御） */
function normalizeBlocks(raw: unknown): DocBlock[] {
  if (!Array.isArray(raw)) return [];
  const blocks: DocBlock[] = [];
  for (const item of raw.slice(0, config.agent.maxBlocks)) {
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 0) continue;
    blocks.push({
      id,
      type: String(b.type ?? 'paragraph'),
      level: typeof b.level === 'number' ? b.level : undefined,
      text: String(b.text ?? ''),
    });
  }
  return blocks;
}

/** 「检索来源」面板传来的启用列表：undefined 表示不过滤，非法值一律按未传处理 */
function normalizeEnabledSources(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  for (const item of raw.slice(0, 200)) {
    const s = String(item ?? '').trim();
    if (s) seen.add(s);
  }
  return [...seen];
}

function normalizeHistory(raw: unknown): AgentTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-12)
    .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object')
    .map((t) => ({
      role: t.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: String(t.content ?? '').slice(0, 4000),
    }))
    .filter((t) => t.content.trim());
}

/**
 * Agent Editor 主入口（SSE）：自然语言指令 -> Agent 自主读文档 / 检索知识库 / 提出编辑提案。
 * 事件类型见 src/agent/types.ts 的 AgentEvent。客户端断开时通过 AbortSignal 及时终止推理。
 */
app.post('/agent', async (req, res) => {
  const message = String(req.body?.message ?? '').trim();
  if (!message) {
    res.status(400).json({ error: '缺少 message 字段（Agent 指令）' });
    return;
  }

  const mode: AgentMode = req.body?.mode === 'ask' ? 'ask' : 'agent';
  const selectionRaw = req.body?.selection;
  const payload: AgentRequest = {
    message: message.slice(0, 8000),
    mode,
    blocks: normalizeBlocks(req.body?.blocks),
    selection:
      selectionRaw && typeof selectionRaw === 'object' && String(selectionRaw.text ?? '').trim()
        ? {
            blockIds: Array.isArray(selectionRaw.blockIds) ? selectionRaw.blockIds.map(Number).filter(Number.isInteger) : [],
            text: String(selectionRaw.text).slice(0, 8000),
          }
        : null,
    history: normalizeHistory(req.body?.history),
    enabledSources: normalizeEnabledSources(req.body?.enabledSources),
  };

  const requestedSessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId.trim() : '';
  const session = (requestedSessionId && getSession(requestedSessionId)) || createSession(requestedSessionId || randomUUID());
  const turnId = randomUUID();
  appendMessage(session.id, 'user', payload.message, turnId);
  maybeRenameSession(session.id, payload.message);

  // 注意必须监听 res 而不是 req：body 被 express.json() 读完后 req 立刻触发 close，
  // 挂在 req 上会在推理刚开始时就把自己 abort 掉。
  const controller = new AbortController();
  res.on('close', () => controller.abort());

  const send = setupSSE(res);
  send({ type: 'session', sessionId: session.id } satisfies AgentEvent);
  const edits: EditProposal[] = [];
  try {
    const result = await runAgent(
      payload,
      (event) => {
        if (event.type === 'edit') {
          edits.push(event.edit);
          saveProposal(session.id, turnId, event.edit);
        }
        send(event);
      },
      controller.signal,
    );
    if (result.answer.trim() || edits.length > 0) {
      const summary = result.answer.trim() || `提出了 ${edits.length} 处修改建议。`;
      appendMessage(session.id, 'assistant', summary, turnId);
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      send({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    res.end();
  }
});

// 文件路由的 history fallback：/editor 或未匹配的 GET 均交回 TanStack Router。
// 只兜底"看起来像页面导航"的请求（路径末段不带文件扩展名）——否则像 /favicon.ico、
// 过期缓存引用的旧 hashed chunk 这类请求会因为 Accept 里带 */* 而被误判成"接受 html"，
// 悄悄拿到 200 的 index.html 而不是应有的 404。
app.get('*', (req, res, next) => {
  if (!req.accepts('html') || /\.[^./]+$/.test(req.path)) {
    next();
    return;
  }
  res.sendFile(join(frontendDist, 'index.html'), (err) => {
    if (!err) return;
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      // frond-client/dist 未构建（忘了先跑 pnpm build / pnpm build:client）：
      // 明确回 404 并给出提示，而不是掉进下面的通用错误处理把文件系统报错当成 400 抛回去。
      res.status(404).send('前端构建产物不存在：请先执行 `pnpm build`（或仅前端 `pnpm build:client`）。');
      return;
    }
    next(err);
  });
});

// 统一错误处理（含 multer 错误）
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err instanceof multer.MulterError) {
    res.status(400).json({ error: `上传失败: ${err.message}` });
  } else if (err instanceof Error) {
    res.status(400).json({ error: err.message });
  } else {
    res.status(500).json({ error: '服务器内部错误' });
  }
});

async function bootstrap(): Promise<void> {
  initDb();
  logger.info('等待 Weaviate 就绪...');
  await waitForReady();
  await ensureSchema();

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, () => {
    logger.info(`RAG Playground 已启动: http://localhost:${port}`);
    logger.info(`  - Agent Editor: http://localhost:${port}/editor`);
    logger.info('  - 上传入库: POST /upload 或 /ingest (multipart, 字段 file)');
    logger.info('  - 检索来源: GET /sources · DELETE /sources/:source');
    logger.info('  - 流式问答: POST /ask');
    logger.info('  - 行内续写: POST /complete');
    logger.info('  - 编辑器改进: POST /improve (SSE)');
    logger.info('  - Agent 主循环: POST /agent (SSE, 工具调用)');
  });
}

bootstrap().catch((err) => {
  console.error('[错误]', err instanceof Error ? err.message : err);
  process.exit(1);
});
