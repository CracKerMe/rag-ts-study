import express from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "./logger.js";
import { ingestText } from "./ingest.js";
import { answerQuestion, improveText, searchSources } from "./rag.js";
import { completeInline } from "./complete.js";
import { lintParagraph } from "./lint.js";
import { checkConsistency } from "./consistency.js";
import { cancelJob, enqueueJob, getJobById, listProjectJobs, recoverJobsOnBoot } from "./agent/jobs.js";
import { runAgent } from "./agent/loop.js";
import { TOOL_CATALOG } from "./agent/tools.js";
import {
  TrajectoryRecorder,
  listTrajectories,
  persistTrajectory,
  readTrajectory,
  readTrajectoryRaw,
} from "./agent/trajectory.js";
import type {
  AgentEvent,
  AgentMode,
  AgentRequest,
  AgentTurn,
  DocBlock,
  EditProposal,
} from "./agent/types.js";
import { config } from "./config.js";
import {
  deleteByDocId,
  deleteByProject,
  ensureSchema,
  listChunksByDocId,
  listDocs,
  readScope,
  waitForReady,
} from "./services/weaviate.js";
import { isSupported, parseDocument, supportedExtensionsLabel } from "./services/document.js";
import {
  assertFetchableUrl,
  fetchWebContent,
  isWebSearchConfigured,
  searchWeb,
  type FiletypeFilter,
  type WebSearchProvider,
} from "./services/webSearch.js";
import {
  addGlossaryTerm,
  addMemory,
  addProjectSource,
  appendMessage,
  createAgentPreset,
  createCustomAction,
  createDocumentSnapshot,
  createProject,
  createSession,
  decideProposal,
  deleteAgentPreset,
  deleteCustomAction,
  deleteDocument,
  deleteDocumentSnapshot,
  deleteGlossaryTerm,
  deleteMemory,
  deleteProject,
  deleteSession,
  getAgentPreset,
  getCompletionStats,
  getDocument,
  isSourceStale,
  getDocumentContent,
  isStaleDocumentWrite,
  getDocumentSnapshot,
  findDocumentByFilename,
  getProject,
  getProposal,
  recordTokenUsage,
  getTokenUsage,
  getTokenUsageByModel,
  getTokenUsageByDay,
  getProposalStats,
  getProposalStatsByDay,
  getProposalStatsByPreset,
  getSession,
  getStyleGuide,
  initDb,
  latestDocumentSnapshotHtml,
  listAgentPresets,
  listAllMemories,
  listCustomActions,
  listDocumentSnapshots,
  listGlossaryTerms,
  listMessages,
  listProjects,
  listProjectSources,
  listProposals,
  listRejectReasons,
  listSessions,
  maybeRenameSession,
  resolveFilenames,
  recordCompletionEvent,
  removeProjectSource,
  saveDocumentContent,
  saveProposal,
  setProjectSourceEnabled,
  setStyleGuide,
  updateAgentPreset,
  updateCustomAction,
  updateDocumentContentChunks,
  updateGlossaryTerm,
  type CompletionEvent,
} from "./services/db.js";

const app = express();
app.use(express.json({ limit: "8mb" })); // Agent 请求会带上整篇文档的块列表

/** 同一项目的入库/重索引严格按请求到达顺序串行，避免并发替换同名文档时新旧版本互相覆盖；
 * 全局再加一个容量上限，避免大 PDF / OCR 任务把解析队列排满并拖死所有后续上传。
 */
const ingestTails = new Map<string, Promise<void>>();
const waitingIngestSlots: Array<() => void> = [];
let activeIngestCount = 0;

function acquireIngestSlot(): Promise<void> {
  if (activeIngestCount < config.ingest.maxParallel) {
    activeIngestCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    waitingIngestSlots.push(resolve);
  });
}

function releaseIngestSlot(): void {
  activeIngestCount = Math.max(0, activeIngestCount - 1);
  if (waitingIngestSlots.length > 0 && activeIngestCount < config.ingest.maxParallel) {
    const resolveNext = waitingIngestSlots.shift();
    if (resolveNext) {
      activeIngestCount += 1;
      resolveNext();
    }
  }
}

async function enqueueIngest<T>(
  projectId: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = ingestTails.get(projectId) ?? Promise.resolve();
  let resolveRun!: (value: T) => void;
  let rejectRun!: (reason?: unknown) => void;

  const run = previous
    .catch(() => undefined)
    .then(async () => {
      await acquireIngestSlot();
      try {
        const value = await task();
        resolveRun(value);
        return value;
      } catch (error) {
        rejectRun(error);
        throw error;
      } finally {
        releaseIngestSlot();
      }
    });

  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  ingestTails.set(projectId, tail);

  try {
    return await new Promise<T>((resolve, reject) => {
      resolveRun = resolve;
      rejectRun = reject;
    });
  } finally {
    if (ingestTails.get(projectId) === tail) ingestTails.delete(projectId);
  }
}

/** 首页旧 Playground（/ingest、/ask）不接入 Project 概念，统一落在这个固定项目桶下，与 Editor 的各 Project 互相隔离 */
const COMMON_PROJECT_ID = config.retrieval.commonProjectId;
/** /ask 允许前端调到的 topK 上限：再大只会把无关分块塞进上下文，还成倍拉长 LLM 延迟 */
const MAX_ASK_TOP_K = 20;

function parseChunkPageQuery(req: express.Request): { page: number; pageSize: number } {
  const readInt = (value: unknown, fallback: number, minimum: number): number => {
    const num = Number(value ?? fallback);
    if (!Number.isFinite(num)) return fallback;
    return Math.max(minimum, Math.trunc(num));
  };

  const page = readInt(req.query.page ?? req.query.pageno, 1, 1);
  const pageSize = readInt(req.query.pageSize ?? req.query.limit, 50, 1);
  return {
    page,
    pageSize: Math.min(pageSize, 200),
  };
}

async function countChunksForPreview(docId: string, projectId: string): Promise<number> {
  const owners = Array.from(
    new Set(
      [projectId, config.retrieval.commonProjectId].filter(
        (id): id is string => typeof id === "string" && id.length > 0,
      ),
    ),
  );
  for (const owner of owners) {
    const match = (await listDocs(owner)).find((doc) => doc.docId === docId);
    if (match) return match.chunks;
  }
  return 0;
}

// TanStack Router 前端生产构建；API 与 SPA 同源部署。
const here = fileURLToPath(new URL(".", import.meta.url));
const frontendDist = join(here, "../web/dist");
app.use(express.static(frontendDist));

// 上传：写入系统临时目录并保留原始扩展名，便于 parseDocument 识别
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, tmpdir()),
  filename: (_req, file, cb) => {
    const ext = extname(file.originalname).toLowerCase();
    cb(
      null,
      `rag-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`,
    );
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
    if (raw.charCodeAt(i) > 0x7f) {
      hasHighByte = true;
      break;
    }
  }
  if (!hasHighByte) return raw;
  try {
    const buf = Buffer.from(raw, "latin1");
    const utf8 = buf.toString("utf8");
    if (utf8 && !utf8.includes("\uFFFD")) return utf8;
  } catch {
    /* fallthrough */
  }
  return raw;
}

const upload = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 }, // 200MB
  fileFilter: (_req, file, cb) => {
    const fixed = repairFilename(file.originalname);
    if (fixed !== file.originalname) file.originalname = fixed;
    if (isSupported(file.originalname)) cb(null, true);
    else cb(new Error(`仅支持 ${supportedExtensionsLabel} 文件`));
  },
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", time: new Date().toISOString() });
});

/** 前端据此决定「全网检索」入口是否可用（默认可用无 Key 的 DuckDuckGo 降级） */
app.get("/api/capabilities", (_req, res) => {
  res.json({ ok: true, webSearch: isWebSearchConfigured() });
});

// ---------- 项目管理：Editor 的资料（sources/documents）与会话都严格隔离在各自项目下 ----------

app.get("/api/projects", (_req, res) => {
  res.json({ ok: true, projects: listProjects() });
});

app.post("/api/projects", (req, res) => {
  const name = String(req.body?.name ?? "")
    .trim()
    .slice(0, 100);
  if (!name) {
    res.status(400).json({ error: "缺少 name 字段" });
    return;
  }
  const project = createProject(randomUUID(), name);
  res.json({ ok: true, project });
});

app.delete("/api/projects/:id", async (req, res) => {
  const id = req.params.id;
  if (!getProject(id)) {
    res.status(404).json({ error: "项目不存在" });
    return;
  }
  try {
    logger.info(`[projects] 删除项目: ${id}`);
    await deleteByProject(id);
    deleteProject(id);
    res.json({ ok: true });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** 校验路径里的 :projectId 是否存在，供下面所有按项目隔离的路由复用 */
function requireProject(
  req: express.Request,
  res: express.Response,
): string | null {
  const projectId = req.params.projectId;
  if (!getProject(projectId)) {
    res.status(404).json({ error: "项目不存在" });
    return null;
  }
  return projectId;
}

/**
 * requireProject 校验失败或参数缺失时的早退清理：multer 是前置中间件，此时文件已经落盘到
 * tmpdir，不清理的话每次「stale projectId + 上传」都会永久泄漏一个最大 200MB 的临时文件。
 */
async function discardUpload(req: express.Request): Promise<void> {
  if (req.file) await rm(req.file.path, { force: true }).catch(() => {});
}

// 文件上传：解析 -> 入库 -> 返回文本与 HTML（供 Agent Editor 加载）
app.post(
  "/api/projects/:projectId/upload",
  upload.single("file"),
  async (req, res) => {
    const projectId = requireProject(req, res);
    if (!projectId) {
      await discardUpload(req);
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: "缺少 file 字段（表单字段名须为 file）" });
      return;
    }
    try {
      logger.info(
        `[upload] 收到上传: ${req.file.originalname} (project=${projectId})`,
      );
      const doc = await parseDocument(req.file.path);
      if (!doc.text.trim()) {
        res
          .status(422)
          .json({ error: "文档没有可提取文本；扫描版 PDF / 图片文件请确认 OCR 依赖已安装并重试" });
        return;
      }
      const ingested = await enqueueIngest(projectId, () =>
        ingestText(doc.text, req.file!.originalname, projectId),
      );
      // 内容查重命中时 chunks 是库里已有的分块数，正文照样导入，只是不重复写向量
      const chunks = ingested.chunks;
      saveDocumentContent(projectId, {
        html: doc.html,
        source: req.file.originalname,
        format: doc.format,
        chunks,
      });
      res.json({
        ok: true,
        docId: ingested.docId,
        filename: req.file.originalname,
        format: doc.format,
        text: doc.text,
        html: doc.html,
        chunks,
        skipped: ingested.skipped ?? false,
        duplicateOf: ingested.duplicateOf,
      });
    } catch (err) {
      res
        .status(500)
        .json({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      await rm(req.file.path, { force: true }).catch(() => {});
    }
  },
);

// 编辑器正文持久化：项目当前打开的主文档（与 Weaviate 里的检索分块相互独立）
app.get("/api/projects/:projectId/document", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const doc = getDocumentContent(projectId);
  res.json({ ok: true, document: doc ?? null });
});

app.put("/api/projects/:projectId/document", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const html = typeof req.body?.html === "string" ? req.body.html : null;
  if (html === null) {
    res.status(400).json({ error: "缺少 html 字段" });
    return;
  }
  // 并发写保护：客户端带上它拿到的那份正文的 updatedAt，服务端这边更新了就拒绝。
  // 少了这一步，两个标签页（或一个标签页 + 一次 Agent 后台作业）就是后写覆盖先写，
  // 而且没有任何提示——用户只会发现"我刚写的段落没了"。
  const baseUpdatedAt =
    typeof req.body?.baseUpdatedAt === "number" ? req.body.baseUpdatedAt : null;
  if (isStaleDocumentWrite(projectId, baseUpdatedAt)) {
    res.status(409).json({ error: "文档已在别处被修改", document: getDocumentContent(projectId) });
    return;
  }

  const doc = saveDocumentContent(projectId, {
    html,
    source: typeof req.body?.source === "string" ? req.body.source : undefined,
    format: typeof req.body?.format === "string" ? req.body.format : undefined,
    chunks: typeof req.body?.chunks === "number" ? req.body.chunks : undefined,
  });
  maybeAutoSnapshot(projectId, doc);
  res.json({ ok: true, document: doc });
});

/** 自动快照最短间隔：自动保存本身是高频防抖调用，不加节流的话版本历史会被同一次编辑撑爆 */
const AUTO_SNAPSHOT_MIN_INTERVAL_MS = 5 * 60 * 1000;

/** 内容和上一条快照没变，或者离上一条太近时跳过——只在「隔了一阵子且内容确实变了」时才留痕 */
function maybeAutoSnapshot(
  projectId: string,
  doc: {
    html: string;
    source: string | null;
    format: string | null;
    chunks: number;
  },
): void {
  if (!doc.html.trim()) return;
  const latest = latestDocumentSnapshotHtml(projectId);
  if (
    latest &&
    (Date.now() - latest.createdAt < AUTO_SNAPSHOT_MIN_INTERVAL_MS ||
      latest.html === doc.html)
  )
    return;
  createDocumentSnapshot(projectId, doc);
}

// ---------- 正文版本历史：自动快照（节流）+ 手动命名快照，供误删/想回退时找回 ----------

app.get("/api/projects/:projectId/document/snapshots", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  res.json({ ok: true, snapshots: listDocumentSnapshots(projectId) });
});

app.post("/api/projects/:projectId/document/snapshots", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const current = getDocumentContent(projectId);
  if (!current) {
    res.status(409).json({ error: "当前项目还没有正文，无法保存版本" });
    return;
  }
  const label =
    typeof req.body?.label === "string"
      ? req.body.label.trim().slice(0, 60) || undefined
      : undefined;
  const snapshot = createDocumentSnapshot(projectId, current, label);
  res.json({ ok: true, snapshot });
});

app.get("/api/projects/:projectId/document/snapshots/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const id = Number(req.params.id);
  const snapshot = getDocumentSnapshot(projectId, id);
  if (!snapshot) {
    res.status(404).json({ error: "版本不存在" });
    return;
  }
  res.json({ ok: true, snapshot });
});

app.post(
  "/api/projects/:projectId/document/snapshots/:id/restore",
  (req, res) => {
    const projectId = requireProject(req, res);
    if (!projectId) return;
    const id = Number(req.params.id);
    const snapshot = getDocumentSnapshot(projectId, id);
    if (!snapshot) {
      res.status(404).json({ error: "版本不存在" });
      return;
    }
    // 回退前先把「回退之前」的当下状态也存一份，误点恢复了还能再退回来
    const current = getDocumentContent(projectId);
    if (current) createDocumentSnapshot(projectId, current, "恢复前自动保存");
    const doc = saveDocumentContent(projectId, {
      html: snapshot.html,
      source: snapshot.source,
      format: snapshot.format,
      chunks: snapshot.chunks,
    });
    res.json({ ok: true, document: doc });
  },
);

app.delete("/api/projects/:projectId/document/snapshots/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  deleteDocumentSnapshot(projectId, Number(req.params.id));
  res.json({ ok: true });
});

// ---------- 项目术语表 + 写作风格：注入续写与 Agent 的系统提示，保证专有名词与语气一致 ----------

app.get("/api/projects/:projectId/glossary", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  res.json({
    ok: true,
    styleGuide: getStyleGuide(projectId),
    terms: listGlossaryTerms(projectId),
  });
});

app.put("/api/projects/:projectId/glossary/style", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const content =
    typeof req.body?.content === "string"
      ? req.body.content.slice(0, 4000)
      : "";
  setStyleGuide(projectId, content);
  res.json({ ok: true });
});

app.post("/api/projects/:projectId/glossary/terms", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const term = String(req.body?.term ?? "")
    .trim()
    .slice(0, 100);
  const definition = String(req.body?.definition ?? "")
    .trim()
    .slice(0, 500);
  if (!term) {
    res.status(400).json({ error: "缺少 term 字段" });
    return;
  }
  const row = addGlossaryTerm(randomUUID(), projectId, term, definition);
  res.json({ ok: true, term: row });
});

app.put("/api/projects/:projectId/glossary/terms/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const patch: { term?: string; definition?: string } = {};
  if (typeof req.body?.term === "string")
    patch.term = req.body.term.trim().slice(0, 100);
  if (typeof req.body?.definition === "string")
    patch.definition = req.body.definition.trim().slice(0, 500);
  updateGlossaryTerm(req.params.id, projectId, patch);
  res.json({ ok: true });
});

app.delete("/api/projects/:projectId/glossary/terms/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  deleteGlossaryTerm(req.params.id, projectId);
  res.json({ ok: true });
});

app.post("/api/projects/:projectId/document/reindex", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  const current = getDocumentContent(projectId);
  const filename = current?.source?.trim();
  if (!filename) {
    res.status(409).json({ error: "当前正文尚未关联来源文件，请先导入文档" });
    return;
  }
  try {
    if (!text) {
      const existing = findDocumentByFilename(projectId, filename);
      if (existing) {
        await enqueueIngest(projectId, async () => {
          await deleteByDocId(existing.docId, projectId);
          deleteDocument(existing.docId, projectId);
        });
      }
      updateDocumentContentChunks(projectId, 0);
      res.json({ ok: true, chunks: 0 });
      return;
    }
    const result = await enqueueIngest(projectId, () =>
      ingestText(text, filename, projectId),
    );
    if (current) updateDocumentContentChunks(projectId, result.chunks);
    res.json({
      ok: true,
      chunks: result.chunks,
      docId: result.docId,
      skipped: result.skipped ?? false,
    });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「添加来源 · 本地上传」：上传入库（多格式），不替换编辑器正文
app.post(
  "/api/projects/:projectId/ingest",
  upload.single("file"),
  async (req, res) => {
    const projectId = requireProject(req, res);
    if (!projectId) {
      await discardUpload(req);
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: "缺少 file 字段（表单字段名须为 file）" });
      return;
    }
    try {
      logger.info(
        `[ingest] 收到上传: ${req.file.originalname} (project=${projectId})`,
      );
      const doc = await parseDocument(req.file.path);
      if (!doc.text.trim()) {
        res
          .status(422)
          .json({ error: "文档没有可提取文本；扫描版 PDF / 图片文件请确认 OCR 依赖已安装并重试" });
        return;
      }
      const result = await enqueueIngest(projectId, () =>
        ingestText(doc.text, req.file!.originalname, projectId),
      );
      res.json({ ok: true, ...result });
    } catch (err) {
      res
        .status(500)
        .json({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      await rm(req.file.path, { force: true }).catch(() => {});
    }
  },
);

// 兼容旧 Playground 首页（/）：上传入库（多格式），不接入 Project，落在公共库桶（COMMON_PROJECT_ID）下
app.post("/ingest", upload.single("file"), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "缺少 file 字段（表单字段名须为 file）" });
    return;
  }
  try {
    logger.info(
      `[ingest] 收到上传（旧版 Playground）: ${req.file.originalname}`,
    );
    const doc = await parseDocument(req.file.path);
    if (!doc.text.trim()) {
      res
        .status(422)
        .json({ error: "文档没有可提取文本；扫描版 PDF 请先 OCR 后再上传" });
      return;
    }
    const result = await enqueueIngest(COMMON_PROJECT_ID, () =>
      ingestText(doc.text, req.file!.originalname, COMMON_PROJECT_ID),
    );
    res.json({ ok: true, ...result });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  } finally {
    await rm(req.file.path, { force: true }).catch(() => {});
  }
});

/**
 * Playground 知识库面板：列出公共库桶里的全部文档。公共桶没有 projects 行、也没有
 * project_sources 挂载记录，走不了 /api/projects/:id/sources（会被 requireProject 判 404），
 * 所以这里单独实现一份——向量库按 docId 聚合出分块数，文件名/版本/更新时间再从 SQLite 关联查出。
 * count 字段保留，老前端只读它。
 */
app.get("/sources", async (_req, res) => {
  try {
    const summaries = await listDocs(COMMON_PROJECT_ID);
    const sources = summaries.flatMap((doc) => {
      const row = getDocument(COMMON_PROJECT_ID, doc.docId);
      // SQLite 里没有映射（历史脏数据、或删除只删了一半）：没有文件名就没法展示，跳过
      if (!row) return [];
      return [
        {
          ...doc,
          filename: row.filename,
          version: row.version,
          updatedAt: new Date(row.updatedAt).toISOString(),
          sourceProjectId: COMMON_PROJECT_ID,
        },
      ];
    });
    res.json({ ok: true, count: sources.length, sources });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// Playground 来源预览：列出某份文档的全部分块（返回体与项目版逐字段一致，前端复用同一个弹窗）
app.get("/sources/:docId/chunks", async (req, res) => {
  const docId = decodeURIComponent(req.params.docId ?? "").trim();
  if (!docId) {
    res.status(400).json({ error: "缺少 docId 参数" });
    return;
  }
  try {
    const { page, pageSize } = parseChunkPageQuery(req);
    const total = await countChunksForPreview(docId, COMMON_PROJECT_ID);
    const offset = (page - 1) * pageSize;
    const chunks = await listChunksByDocId(docId, COMMON_PROJECT_ID, {
      limit: pageSize,
      offset,
    });
    const filename =
      resolveFilenames([COMMON_PROJECT_ID], [docId]).get(docId) ?? "";
    res.json({
      ok: true,
      docId,
      filename,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      hasMore: page * pageSize < total,
      chunks,
    });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * Playground 删除来源。公共桶里的文档都是自有的（没有「挂载别人的来源」这回事），
 * 所以直接删向量 + 删业务行，没有项目版里解除挂载的分支。
 * 这也是目前唯一能清理公共库的入口——在此之前文档进了 common 就再也删不掉。
 */
app.delete("/sources/:docId", async (req, res) => {
  const docId = decodeURIComponent(req.params.docId ?? "").trim();
  if (!docId) {
    res.status(400).json({ error: "缺少 docId 参数" });
    return;
  }
  if (!getDocument(COMMON_PROJECT_ID, docId)) {
    res.status(404).json({ error: "来源不存在" });
    return;
  }
  try {
    logger.info(`[sources] 删除公共库来源: docId=${docId}`);
    await deleteByDocId(docId, COMMON_PROJECT_ID);
    deleteDocument(docId, COMMON_PROJECT_ID);
    res.json({ ok: true });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/**
 * 「检索来源」面板：列出已入库文档。向量库只按 docId 分组统计分块数，文件名、版本号这些
 * 业务属性在这里用 SQLite 的 documents 表关联查出来拼给前端——这就是「原始文件名由业务
 * 接口关联查询后展示」的落点。
 */
app.get("/api/projects/:projectId/sources", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  try {
    const refs = listProjectSources(projectId);
    const owners = [...new Set(refs.map((ref) => ref.sourceProjectId))];
    const summaries = new Map<
      string,
      Awaited<ReturnType<typeof listDocs>>[number]
    >();
    for (const owner of owners) {
      for (const doc of await listDocs(owner))
        summaries.set(`${owner}:${doc.docId}`, doc);
    }
    const enriched = refs.flatMap((ref) => {
      const doc = summaries.get(`${ref.sourceProjectId}:${ref.docId}`);
      const row = getDocument(ref.sourceProjectId, ref.docId);
      if (!doc || !row) {
        removeProjectSource(projectId, ref.docId);
        return [];
      }
      return [
        {
          ...doc,
          filename: row.filename,
          version: row.version,
          updatedAt: new Date(row.updatedAt).toISOString(),
          sourceProjectId: ref.sourceProjectId,
          enabled: ref.enabled,
        },
      ];
    });
    res.json({ ok: true, sources: enriched });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 将公共库/本项目检索到的候选正式挂到当前项目。挂载是业务关系，不复制向量。
app.post("/api/projects/:projectId/sources/attach", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const docIds = Array.isArray(req.body?.docIds)
    ? [
        ...new Set<string>(
          (req.body.docIds as unknown[])
            .map((value: unknown) => String(value).trim())
            .filter(Boolean),
        ),
      ].slice(0, 100)
    : [];
  if (docIds.length === 0) {
    res.status(400).json({ error: "缺少 docIds 字段" });
    return;
  }
  try {
    const attached: string[] = [];
    for (const docId of docIds) {
      const owner = getDocument(projectId, docId)
        ? projectId
        : getDocument(COMMON_PROJECT_ID, docId)
          ? COMMON_PROJECT_ID
          : null;
      if (!owner) continue;
      addProjectSource(projectId, docId, owner);
      attached.push(docId);
    }
    if (attached.length === 0) {
      res.status(404).json({ error: "指定来源不存在或不在可挂载范围内" });
      return;
    }
    res.json({ ok: true, attached });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.patch("/api/projects/:projectId/sources/:docId", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  if (typeof req.body?.enabled !== "boolean") {
    res.status(400).json({ error: "enabled 必须是布尔值" });
    return;
  }
  if (
    !setProjectSourceEnabled(
      projectId,
      decodeURIComponent(req.params.docId),
      req.body.enabled,
    )
  ) {
    res.status(404).json({ error: "来源未添加到当前项目" });
    return;
  }
  res.json({ ok: true });
});

// 「检索来源」面板：预览某个来源的全部分块（按标题分组展示，不做无损拼接）
app.get("/api/projects/:projectId/sources/:docId/chunks", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const docId = decodeURIComponent(req.params.docId ?? "").trim();
  if (!docId) {
    res.status(400).json({ error: "缺少 docId 参数" });
    return;
  }
  try {
    const { page, pageSize } = parseChunkPageQuery(req);
    const total = await countChunksForPreview(docId, projectId);
    const offset = (page - 1) * pageSize;
    const chunks = await listChunksByDocId(docId, projectId, {
      limit: pageSize,
      offset,
    });
    // 分块本身按 readScope 取（公共库桶里的文档也能预览），文件名的关联查询就得用同一个范围，
    // 否则「添加来源」里靠文件名找到的公共文档，一点预览标题就成了空
    const filename =
      resolveFilenames(readScope(projectId), [docId]).get(docId) ?? "";
    res.json({
      ok: true,
      docId,
      filename,
      page,
      pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      hasMore: page * pageSize < total,
      chunks,
    });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「添加来源 · 检索召回」：按 query 召回并按来源聚合，供用户勾选后加入检索范围
app.post("/api/projects/:projectId/sources/search", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const query = String(req.body?.query ?? "").trim();
  if (!query) {
    res.status(400).json({ error: "缺少 query 字段" });
    return;
  }
  try {
    const limit = Math.min(
      Math.max(Number(req.body?.limit) || config.retrieval.topK * 3, 1),
      100,
    );
    const results = await searchSources(query, projectId, limit);
    res.json({ ok: true, results });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「添加来源 · 全网检索」：调搜索引擎列出候选网页，用户勾选后再抓取入库
app.post("/api/projects/:projectId/sources/web-search", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const query = String(req.body?.query ?? "").trim();
  if (!query) {
    res.status(400).json({ error: "缺少 query 字段" });
    return;
  }
  const limit = Math.min(Math.max(Number(req.body?.limit) || 20, 1), 20);
  // offset 是翻页用的「跳过前多少条」，前端点「加载更多」时按 limit 递增
  const offset = Math.min(
    Math.max(Math.trunc(Number(req.body?.offset)) || 0, 0),
    200,
  );
  // filetype 过滤：追加 filetype:xxx 到查询并按 URL 扩展名后过滤
  const rawFiletype = String(req.body?.filetype ?? "")
    .trim()
    .toLowerCase();
  const VALID_FILETYPES: FiletypeFilter[] = [
    "pdf",
    "doc",
    "docx",
    "ppt",
    "pptx",
    "xls",
    "xlsx",
    "txt",
    "md",
    "csv",
    "json",
    "xml",
    "html",
  ];
  const filetype: FiletypeFilter | undefined = VALID_FILETYPES.includes(
    rawFiletype as FiletypeFilter,
  )
    ? (rawFiletype as FiletypeFilter)
    : undefined;
  // 翻页时前端把首页命中的引擎带回来，钉死同一个引擎，避免中途换引擎导致 offset 错位
  const VALID_PROVIDERS: WebSearchProvider[] = [
    "tavily",
    "brave",
    "searxng",
    "duckduckgo",
  ];
  const rawProvider = String(req.body?.provider ?? "");
  const pinnedProvider: WebSearchProvider | null =
    offset > 0 && VALID_PROVIDERS.includes(rawProvider as WebSearchProvider)
      ? (rawProvider as WebSearchProvider)
      : null;

  let outcome: Awaited<ReturnType<typeof searchWeb>> | null = null;
  let webError: unknown;
  try {
    outcome = await searchWeb(query, limit, offset, filetype, pinnedProvider);
  } catch (err) {
    webError = err;
  }

  if (outcome && outcome.results.length > 0) {
    res.json({ ok: true, ...outcome });
    return;
  }

  // 翻页翻到没有了是正常终点，不该把用户甩回本地知识库，直接告诉前端没有下一页
  if (offset > 0) {
    if (outcome) {
      res.json({ ok: true, ...outcome, hasMore: false });
    } else {
      res
        .status(503)
        .json({
          error:
            webError instanceof Error ? webError.message : String(webError),
        });
    }
    return;
  }

  // 首页公网引擎全部不可用或无结果时，最后回退到当前项目的本地 RAG。
  try {
    const localResults = await searchSources(query, projectId, limit);
    if (localResults.length > 0) {
      res.json({
        ok: true,
        ...(outcome ?? {
          results: [],
          provider: null,
          cached: false,
          failures: [
            webError instanceof Error ? webError.message : String(webError),
          ],
          offset,
          hasMore: false,
        }),
        degraded: true,
        localResults,
        message: webError
          ? "公网搜索暂不可用，已回退到本地知识库。"
          : "公网未找到结果，已回退到本地知识库。",
      });
      return;
    }
  } catch (localErr) {
    logger.warn(
      `[web-search] 本地知识库降级失败: ${localErr instanceof Error ? localErr.message : String(localErr)}`,
    );
  }

  if (outcome) {
    res.json({ ok: true, ...outcome, degraded: true });
  } else {
    res
      .status(503)
      .json({
        error: webError instanceof Error ? webError.message : String(webError),
      });
  }
});

// 「添加来源 · 全网检索」：抓取选中的网页正文并入库（与本地上传共用 ingestText 与项目串行队列）
// 知识沉淀回流：把一轮问答得出的结论直接存回知识库。
//
// 在此之前这条路是断的——Agent 辛苦检索几份资料、推出一个结论，用户觉得有用，
// 却只能手工复制粘贴再传一遍。而复用 ingestText 这条管线本来就够了，
// 差的只是一个入口。沉淀下来的内容下次提问时会被正常召回，知识库因此会长。
app.post("/api/projects/:projectId/sources/from-answer", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const content = String(req.body?.content ?? "").trim();
  const title = String(req.body?.title ?? "").trim();
  if (!content) {
    res.status(400).json({ ok: false, error: "content 不能为空" });
    return;
  }
  if (content.length < 20) {
    res.status(400).json({ ok: false, error: "内容太短，沉淀进知识库没有意义" });
    return;
  }
  try {
    // 文件名带上「结论」前缀与日期：来源列表里要一眼看出这条不是上传的原始资料，
    // 而是这个项目自己讨论出来的，两者的可信度不是一回事。
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `结论 · ${(title || content.slice(0, 24)).replace(/\s+/g, " ")} (${stamp})`.slice(0, 200);
    const result = await enqueueIngest(projectId, () => ingestText(content, filename, projectId));
    logger.info(`[from-answer] 已沉淀为来源: ${filename} (project=${projectId})`);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/projects/:projectId/sources/web-ingest", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const url = String(req.body?.url ?? "").trim();
  if (!url) {
    res.status(400).json({ error: "缺少 url 字段" });
    return;
  }
  let target: URL;
  try {
    target = assertFetchableUrl(url);
  } catch (err) {
    res
      .status(400)
      .json({ error: err instanceof Error ? err.message : String(err) });
    return;
  }
  try {
    logger.info(`[web-ingest] 抓取网页: ${target.href} (project=${projectId})`);
    const { title, text } = await fetchWebContent(target.href);
    if (!text.trim()) {
      res
        .status(422)
        .json({ error: "该网页没有可提取的正文（可能是纯前端渲染页面）" });
      return;
    }
    // 文件名带上域名，来源列表里一眼能看出是哪个站点抓来的
    const filename = `${title || target.hostname} - ${target.hostname}`.slice(
      0,
      200,
    );
    const result = await enqueueIngest(projectId, () =>
      ingestText(text, filename, projectId),
    );
    res.json({ ok: true, url: target.href, ...result });
  } catch (err) {
    res
      .status(502)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 「检索来源」面板：删除某个来源的全部分块
app.delete("/api/projects/:projectId/sources/:docId", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const docId = decodeURIComponent(req.params.docId ?? "").trim();
  if (!docId) {
    res.status(400).json({ error: "缺少 docId 参数" });
    return;
  }
  try {
    const ref = listProjectSources(projectId).find(
      (item) => item.docId === docId,
    );
    if (!ref) {
      res.status(404).json({ error: "来源不存在" });
      return;
    }
    if (ref.sourceProjectId === projectId) {
      logger.info(
        `[sources] 删除项目自有来源: docId=${docId} (project=${projectId})`,
      );
      await deleteByDocId(docId, projectId);
      deleteDocument(docId, projectId);
    } else {
      logger.info(
        `[sources] 解除共享来源挂载: docId=${docId} (project=${projectId})`,
      );
      removeProjectSource(projectId, docId);
    }
    res.json({ ok: true });
  } catch (err) {
    res
      .status(500)
      .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// ---------- 会话持久化（历史 / 多会话切换，按项目隔离） ----------

app.get("/api/projects/:projectId/sessions", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  res.json({ ok: true, sessions: listSessions(projectId) });
});

app.post("/api/projects/:projectId/sessions", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const session = createSession(randomUUID(), projectId);
  res.json({ ok: true, session });
});

app.get("/api/projects/:projectId/sessions/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const session = getSession(req.params.id);
  if (!session || session.projectId !== projectId) {
    res.status(404).json({ error: "会话不存在" });
    return;
  }
  res.json({ ok: true, session, messages: listMessages(session.id) });
});

app.delete("/api/projects/:projectId/sessions/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const session = getSession(req.params.id);
  if (session && session.projectId === projectId) deleteSession(req.params.id);
  res.json({ ok: true });
});

// ---------- Agent 预设：按项目定制系统提示词 / 工具开关 / 模型参数 ----------

app.get("/api/agent-tools/catalog", (_req, res) => {
  res.json({ ok: true, tools: TOOL_CATALOG });
});

app.get("/api/projects/:projectId/agent-presets", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  res.json({ ok: true, presets: listAgentPresets(projectId) });
});

app.post("/api/projects/:projectId/agent-presets", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const name = String(req.body?.name ?? "").trim();
  if (!name) {
    res.status(400).json({ error: "缺少 name 字段" });
    return;
  }
  const preset = createAgentPreset(randomUUID(), projectId, {
    name,
    systemPrompt:
      typeof req.body?.systemPrompt === "string" ? req.body.systemPrompt : null,
    tools: Array.isArray(req.body?.tools) ? req.body.tools.map(String) : null,
    model: typeof req.body?.model === "string" ? req.body.model : null,
    temperature:
      typeof req.body?.temperature === "number" ? req.body.temperature : null,
    maxTokens:
      typeof req.body?.maxTokens === "number" ? req.body.maxTokens : null,
  });
  res.json({ ok: true, preset });
});

app.patch("/api/projects/:projectId/agent-presets/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const existing = getAgentPreset(req.params.id);
  if (!existing || existing.projectId !== projectId) {
    res.status(404).json({ error: "预设不存在" });
    return;
  }
  const patch: Parameters<typeof updateAgentPreset>[1] = {};
  if (typeof req.body?.name === "string") patch.name = req.body.name;
  if ("systemPrompt" in (req.body ?? {}))
    patch.systemPrompt =
      typeof req.body.systemPrompt === "string" ? req.body.systemPrompt : null;
  if ("tools" in (req.body ?? {}))
    patch.tools = Array.isArray(req.body.tools)
      ? req.body.tools.map(String)
      : null;
  if ("model" in (req.body ?? {}))
    patch.model = typeof req.body.model === "string" ? req.body.model : null;
  if ("temperature" in (req.body ?? {}))
    patch.temperature =
      typeof req.body.temperature === "number" ? req.body.temperature : null;
  if ("maxTokens" in (req.body ?? {}))
    patch.maxTokens =
      typeof req.body.maxTokens === "number" ? req.body.maxTokens : null;
  const preset = updateAgentPreset(req.params.id, patch);
  res.json({ ok: true, preset });
});

app.delete("/api/projects/:projectId/agent-presets/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const existing = getAgentPreset(req.params.id);
  if (!existing || existing.projectId !== projectId) {
    res.status(404).json({ error: "预设不存在" });
    return;
  }
  const result = deleteAgentPreset(req.params.id);
  if (!result.ok) {
    res.status(409).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

// ---------- 项目级自定义选区快捷指令 ----------

app.get("/api/projects/:projectId/custom-actions", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  res.json({ ok: true, actions: listCustomActions(projectId) });
});

app.post("/api/projects/:projectId/custom-actions", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const label = String(req.body?.label ?? "").trim();
  const prompt = String(req.body?.prompt ?? "").trim();
  if (!label || !prompt) {
    res.status(400).json({ error: "缺少 label 或 prompt 字段" });
    return;
  }
  const action = createCustomAction(randomUUID(), projectId, {
    label,
    prompt,
    needsSelection: req.body?.needsSelection !== false,
    sortOrder: typeof req.body?.sortOrder === "number" ? req.body.sortOrder : 0,
  });
  res.json({ ok: true, action });
});

app.patch("/api/projects/:projectId/custom-actions/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const existing = listCustomActions(projectId).find(
    (a) => a.id === req.params.id,
  );
  if (!existing) {
    res.status(404).json({ error: "自定义指令不存在" });
    return;
  }
  updateCustomAction(req.params.id, {
    label: typeof req.body?.label === "string" ? req.body.label : undefined,
    prompt: typeof req.body?.prompt === "string" ? req.body.prompt : undefined,
    needsSelection:
      typeof req.body?.needsSelection === "boolean"
        ? req.body.needsSelection
        : undefined,
    sortOrder:
      typeof req.body?.sortOrder === "number" ? req.body.sortOrder : undefined,
  });
  res.json({ ok: true });
});

app.delete("/api/projects/:projectId/custom-actions/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const existing = listCustomActions(projectId).find(
    (a) => a.id === req.params.id,
  );
  if (!existing) {
    res.status(404).json({ error: "自定义指令不存在" });
    return;
  }
  deleteCustomAction(req.params.id);
  res.json({ ok: true });
});

// ---------- Accept/Reject 统计 与 编辑历史（均只统计正式会话，排除沙盒预览） ----------

function parseSince(raw: unknown): number | undefined {
  const s = String(raw ?? "").trim();
  const match = /^(\d+)d$/.exec(s);
  if (!match) return undefined;
  return Date.now() - Number(match[1]) * 24 * 60 * 60 * 1000;
}

app.get("/api/projects/:projectId/stats/proposals", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const sinceMs = parseSince(req.query.since);
  res.json({
    ok: true,
    overall: getProposalStats(projectId, sinceMs),
    byPreset: getProposalStatsByPreset(projectId, sinceMs),
    byDay: getProposalStatsByDay(projectId, sinceMs),
    rejectReasons: listRejectReasons(projectId, 30),
  });
});

// 正文引用角标的过期检查：前端把文档里所有 citation mark 的 (docId, 版本) 汇总上来，
// 服务端只回答"哪些来源已经不是当初那一版了"。判定与会话来源快照共用 isSourceStale，
// 避免"删掉的文档算不算过期"这类边角在两处分叉。
app.post("/api/projects/:projectId/citations/check", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const refs = Array.isArray(req.body?.refs) ? req.body.refs : [];
  if (refs.length > 500) {
    res.status(400).json({ ok: false, error: "refs 过多（上限 500）" });
    return;
  }
  const stale: string[] = [];
  for (const ref of refs) {
    const docId = typeof ref?.docId === "string" ? ref.docId : "";
    const version = Number(ref?.version);
    // 老角标没存版本号（引用绑定上线前写下的），无从判断新旧，一律当作未过期：
    // 报一个说不出依据的"已过期"比不报更糟。
    if (!docId || !Number.isFinite(version)) continue;
    const owner = typeof ref?.sourceProjectId === "string" && ref.sourceProjectId ? ref.sourceProjectId : projectId;
    if (isSourceStale(owner, docId, version)) stale.push(docId);
  }
  res.json({ ok: true, stale: [...new Set(stale)] });
});

// ---------- 后台作业 ----------
// 与 /agent 的分工：/agent 是"当场干完"的同步 SSE（改这一段），jobs 是"接活慢慢干"
// （按新术语表对齐全文）。产出落在同一张 proposals 表里，所以编辑器不需要第二套审阅逻辑。

app.post("/api/projects/:projectId/jobs", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const instruction = String(req.body?.instruction ?? "").trim();
  if (!instruction) {
    res.status(400).json({ ok: false, error: "instruction 不能为空" });
    return;
  }
  const blocks = Array.isArray(req.body?.blocks) ? req.body.blocks : [];
  if (blocks.length === 0) {
    res.status(400).json({ ok: false, error: "blocks 不能为空——后台任务要在建任务那一刻的正文快照上跑" });
    return;
  }
  const presetId = typeof req.body?.presetId === "string" ? req.body.presetId : undefined;
  const job = enqueueJob({ projectId, instruction, blocks, presetId });
  res.json({ ok: true, job });
});

app.get("/api/projects/:projectId/jobs", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  res.json({ ok: true, jobs: listProjectJobs(projectId, limit) });
});

app.get("/api/projects/:projectId/jobs/:id", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const job = getJobById(String(req.params.id));
  if (!job || job.projectId !== projectId) {
    res.status(404).json({ ok: false, error: "任务不存在" });
    return;
  }
  res.json({ ok: true, job });
});

app.post("/api/projects/:projectId/jobs/:id/cancel", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const job = getJobById(String(req.params.id));
  if (!job || job.projectId !== projectId) {
    res.status(404).json({ ok: false, error: "任务不存在" });
    return;
  }
  res.json({ ok: true, cancelled: cancelJob(job.id) });
});

// 额度统计：与采纳率统计并列。上游网关不返回 usage（需要 stream_options.include_usage）时
// 这里会是空的——显示"暂无数据"，而不是一个偏低的假数字。
app.get("/api/projects/:projectId/stats/tokens", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const sinceMs = parseSince(req.query.since);
  res.json({
    ok: true,
    overall: getTokenUsage(projectId, sinceMs),
    byModel: getTokenUsageByModel(projectId, sinceMs),
    byDay: getTokenUsageByDay(projectId, sinceMs),
  });
});

app.get("/api/projects/:projectId/proposals", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  res.json({ ok: true, proposals: listProposals(projectId, limit) });
});

const COMPLETION_EVENTS: CompletionEvent[] = ["shown", "accepted", "dismissed"];

// 行内自动续写埋点：曝光/采纳/放弃。前端 fire-and-forget 上报，用于设置面板里展示采纳率，
// 后续也可用来做「连续被忽略就自动拉长触发间隔」之类的自适应。
app.post("/api/projects/:projectId/completion-events", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const event = req.body?.event;
  if (!COMPLETION_EVENTS.includes(event)) {
    res
      .status(400)
      .json({ error: `event 必须是 ${COMPLETION_EVENTS.join("/")} 之一` });
    return;
  }
  recordCompletionEvent(projectId, event, !!req.body?.grounded);
  res.json({ ok: true });
});

app.get("/api/projects/:projectId/stats/completions", (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const sinceMs =
    parseSince(req.query.since) ?? Date.now() - 30 * 24 * 60 * 60 * 1000;
  res.json({ ok: true, stats: getCompletionStats(projectId, sinceMs) });
});

// 用户在审阅层 Accept/Reject 一处提案后回调：Reject 附带的理由会作为长期记忆注入后续对话，
// 让 Agent 下次别再犯同样的问题，而不是每次都要用户重新解释一遍。
app.post("/proposals/:id/decision", (req, res) => {
  const id = req.params.id;
  const status = req.body?.status === "accepted" ? "accepted" : "rejected";
  const reason =
    typeof req.body?.reason === "string"
      ? req.body.reason.trim().slice(0, 300)
      : "";
  decideProposal(id, status, reason || undefined);
  if (status === "rejected" && reason) {
    // 归到提案所属的项目：拒绝理由几乎都是"这份文档要怎样"，串到别的项目上就是干扰
    const owner = getProposal(id);
    const projectId = owner ? getSession(owner.sessionId)?.projectId : undefined;
    addMemory(
      "reject_feedback",
      `用户拒绝过一处修改，理由："${reason}"——下次同类改动请避免同样的问题。`,
      projectId,
    );
  }
  res.json({ ok: true });
});

// 长期记忆的透明化管理：用户应该能看到 Agent 记住了什么、并能删掉记错/过期的条目，
// 而不是一个只增不减的黑盒。
app.get("/memories", (req, res) => {
  // 带 projectId 时只看这个项目的（外加没有归属的全局老数据）；不带则看全部，供总览用
  const projectId = typeof req.query.projectId === "string" ? req.query.projectId : undefined;
  res.json({ ok: true, memories: listAllMemories(projectId) });
});

app.delete("/memories/:id", (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: "id 必须是整数" });
    return;
  }
  deleteMemory(id);
  res.json({ ok: true });
});

/** 配置 SSE 响应头并返回 send 函数 */
function setupSSE(res: express.Response): (payload: unknown) => void {
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders();
  // 客户端断开后，abort 信号要传到 LLM 调用那一层才会真正止血——中途仍可能有几个
  // 已经在途的 token/工具调用结果需要 emit。这里兜底：不写已销毁的连接，且监听
  // 'error'，避免未处理的 write 错误顺着 res 冒泡成进程级异常。
  res.on("error", (err) =>
    logger.error(
      `[sse] 响应流出错: ${err instanceof Error ? err.message : String(err)}`,
    ),
  );
  return (payload: unknown) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };
}

// 流式问答（SSE）：旧 Playground 首页专用，不接入 Project，检索公共库桶（COMMON_PROJECT_ID）
app.post("/ask", async (req, res) => {
  const question = String(req.body?.question ?? "").trim();
  const history = normalizeHistory(req.body?.history);
  if (!question) {
    res.status(400).json({ error: "缺少 question 字段" });
    return;
  }
  // 检索参数由前端逐次传入（Playground 的「检索设置」）。全部可选，缺省沿用 config。
  // docIds 缺省 undefined = 全库；显式传空数组表示用户关掉了所有来源，retrieveChunks 会直接短路返回空。
  const docIds = Array.isArray(req.body?.docIds)
    ? [
        ...new Set(
          (req.body.docIds as unknown[])
            .map((value) => String(value).trim())
            .filter(Boolean),
        ),
      ].slice(0, 200)
    : undefined;
  const rawTopK = Number(req.body?.topK);
  const topK = Number.isFinite(rawTopK)
    ? Math.min(Math.max(Math.trunc(rawTopK), 1), MAX_ASK_TOP_K)
    : undefined;
  const searchMode =
    req.body?.searchMode === "hybrid" || req.body?.searchMode === "vector"
      ? req.body.searchMode
      : undefined;
  const recallMode =
    req.body?.recallMode === "chunk" ||
    req.body?.recallMode === "document" ||
    req.body?.recallMode === "chunk+document"
      ? req.body.recallMode
      : undefined;

  // 客户端关标签页/断网时同步中止上游 LLM 请求——不然整段生成会跑到底，白烧一份 token
  // 却没人接收。挂在 res 而不是 req 上，理由同 /agent：req 在 body 读完后很快自己触发
  // close，跟客户端是否还连着无关。
  const controller = new AbortController();
  res.on("close", () => controller.abort());

  const send = setupSSE(res);

  // 轨迹：会话 id 由前端持有（localStorage），首轮缺省时服务端新建并随 header 事件回传。
  // startSeq 让同一会话的多轮 seq 连续；regenerate 时前端带上被重跑那轮的 turnId 作为血缘父节点。
  const sessionId = /^[A-Za-z0-9_-]{1,64}$/.test(
    String(req.body?.sessionId ?? ""),
  )
    ? String(req.body.sessionId)
    : undefined;
  const parentTurnId = String(req.body?.parentTurnId ?? "").trim() || null;
  const previous = sessionId ? readTrajectory(sessionId) : null;
  const trajectory = new TrajectoryRecorder({
    sessionId,
    workspace: COMMON_PROJECT_ID,
    parentTurnId,
    startSeq: previous?.events.at(-1)?.seq ?? 0,
    onEvent: (event) => send({ type: "trajectory", event }),
  });
  send({
    type: "trajectory_header",
    header: trajectory.header,
    turnId: trajectory.turnId,
  });

  try {
    const { sources } = await answerQuestion(
      question,
      COMMON_PROJECT_ID,
      (token) => send({ type: "delta", content: token }),
      controller.signal,
      history,
      {
        docIds,
        topK,
        searchMode,
        recallMode,
        trajectory,
        onTrace: (trace) => send({ type: "trace", trace }),
      },
    );
    send({ type: "sources", sources });
    send({ type: "done" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 中止也要留痕：轨迹的价值就在于「这轮为什么没答完」事后还查得到
    trajectory.record(
      "error",
      { message, aborted: controller.signal.aborted },
      "log-only",
    );
    if (!controller.signal.aborted) send({ type: "error", message });
  } finally {
    persistTrajectory(trajectory.snapshot());
    res.end();
  }
});

/** 轨迹列表：按最近更新排序，供「轨迹」面板/离线分析挑会话 */
app.get("/trajectories", (_req, res) => {
  res.json({ trajectories: listTrajectories() });
});

/**
 * 读回一条轨迹。默认返回结构化 JSON；?format=jsonl 时原样吐出落盘的 JSONL，
 * 便于直接 `curl -O` 拿去做离线评测或重放。
 */
app.get("/trajectories/:sessionId", (req, res) => {
  const sessionId = String(req.params.sessionId);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) {
    res.status(400).json({ error: "非法的 sessionId" });
    return;
  }
  if (req.query.format === "jsonl") {
    const raw = readTrajectoryRaw(sessionId);
    if (raw === null) {
      res.status(404).json({ error: "轨迹不存在" });
      return;
    }
    res
      .type("application/x-ndjson")
      .set("Content-Disposition", `attachment; filename="${sessionId}.jsonl"`)
      .send(raw);
    return;
  }
  const trajectory = readTrajectory(sessionId);
  if (!trajectory) {
    res.status(404).json({ error: "轨迹不存在" });
    return;
  }
  res.json(trajectory);
});

// Agent Editor 改进（SSE）：选中文本 + 指令 -> 召回 -> LLM 流式改写
/**
 * 行内自动续写：光标在段落末尾停住时由前端触发。
 *
 * 刻意不走知识库检索——它是打字间隙里的一次轻量补全，多一次向量检索就会慢到
 * 用户已经继续敲下去了。要引用资料的场景交给 /agent。
 */
app.post("/complete", async (req, res) => {
  const before = String(req.body?.before ?? "");
  const heading = String(req.body?.heading ?? "").trim() || undefined;
  const projectId = String(req.body?.projectId ?? "").trim() || undefined;
  const useKnowledge = req.body?.useKnowledge !== false;
  if (before.trim().length < 4) {
    res.json({ text: "", sources: [] });
    return;
  }

  // projectId 是前端顺手带上的，不存在也不算错误请求——退化为不接知识库的纯续写即可
  const knowledge =
    useKnowledge && projectId && getProject(projectId)
      ? {
          projectId,
          docIds: listProjectSources(projectId)
            .filter((s) => s.enabled)
            .map((s) => s.docId),
        }
      : undefined;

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
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const { text, sources } = await completeInline({
      before,
      heading,
      signal: controller.signal,
      knowledge,
      projectId,
    });
    if (!res.writableEnded) {
      res.json({
        text,
        sources: sources.map((c) => ({
          docId: c.docId,
          filename: c.filename,
          chunkIndex: c.chunkIndex,
          snippet: c.text.slice(0, 120),
        })),
      });
    }
  } catch (err) {
    if (controller.signal.aborted) return;
    logger.error(
      `[complete] ${err instanceof Error ? err.message : String(err)}`,
    );
    if (!res.writableEnded)
      res
        .status(500)
        .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 后台增量校对：编辑器停手一段时间后对当前段落跑一次，独立于 /complete 的续写链路
app.post("/lint", async (req, res) => {
  const text = String(req.body?.text ?? "");
  const heading = String(req.body?.heading ?? "").trim() || undefined;
  const projectId = String(req.body?.projectId ?? "").trim() || undefined;
  if (text.trim().length < 20) {
    res.json({ issues: [] });
    return;
  }
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  try {
    const issues = await lintParagraph({
      text,
      heading,
      projectId,
      signal: controller.signal,
    });
    if (!res.writableEnded) res.json({ issues });
  } catch (err) {
    if (controller.signal.aborted) return;
    logger.error(`[lint] ${err instanceof Error ? err.message : String(err)}`);
    if (!res.writableEnded)
      res
        .status(500)
        .json({ error: err instanceof Error ? err.message : String(err) });
  }
});

// 一致性巡检：与 /lint 同样的防抖/中断形态，但多了一次知识库检索。
// 刻意是独立端点而不是给 /lint 加个开关——两者的成本差一个数量级（一次 embedding + 一次检索），
// 混在一个端点里会让"我只想查错别字"的用户也付上检索的钱。
app.post("/consistency", async (req, res) => {
  const text = String(req.body?.text ?? "");
  const heading = String(req.body?.heading ?? "").trim() || undefined;
  const projectId = String(req.body?.projectId ?? "").trim();
  const enabledSources = Array.isArray(req.body?.enabledSources)
    ? (req.body.enabledSources as unknown[]).filter((x): x is string => typeof x === "string")
    : undefined;
  if (!projectId || text.trim().length < 20) {
    res.json({ issues: [] });
    return;
  }
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  try {
    const issues = await checkConsistency({
      text,
      heading,
      projectId,
      enabledSources,
      signal: controller.signal,
    });
    if (!res.writableEnded) res.json({ issues });
  } catch (err) {
    if (controller.signal.aborted) return;
    logger.error(`[consistency] ${err instanceof Error ? err.message : String(err)}`);
    if (!res.writableEnded) res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

app.post("/api/projects/:projectId/improve", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const text = String(req.body?.text ?? "").trim();
  const action = String(req.body?.action ?? "improve").trim();
  if (!text) {
    res.status(400).json({ error: "缺少 text 字段（需为编辑器选中的文本）" });
    return;
  }

  const controller = new AbortController();
  res.on("close", () => controller.abort());

  const send = setupSSE(res);
  try {
    const enabledSources = listProjectSources(projectId)
      .filter((source) => source.enabled)
      .map((source) => source.docId);
    const { sources } = await improveText(
      text,
      action,
      projectId,
      (token) => send({ type: "delta", content: token }),
      controller.signal,
      enabledSources,
    );
    send({ type: "sources", sources });
    send({ type: "done" });
  } catch (err) {
    if (!controller.signal.aborted)
      send({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
  } finally {
    res.end();
  }
});

/** 校验并规整前端传来的文档块列表（越界/超长数据在这里被挡掉，Agent 侧就不用再防御） */
function normalizeBlocks(raw: unknown): DocBlock[] {
  if (!Array.isArray(raw)) return [];
  const blocks: DocBlock[] = [];
  for (const item of raw.slice(0, config.agent.maxBlocks)) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    const id = Number(b.id);
    if (!Number.isInteger(id) || id < 0) continue;
    blocks.push({
      id,
      type: String(b.type ?? "paragraph"),
      level: typeof b.level === "number" ? b.level : undefined,
      text: String(b.text ?? ""),
    });
  }
  return blocks;
}

function normalizeHistory(raw: unknown): AgentTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(-12)
    .filter((t): t is Record<string, unknown> => !!t && typeof t === "object")
    .map((t) => ({
      role: t.role === "assistant" ? ("assistant" as const) : ("user" as const),
      content: String(t.content ?? "").slice(0, 4000),
    }))
    .filter((t) => t.content.trim());
}

/**
 * Agent Editor 主入口（SSE）：自然语言指令 -> Agent 自主读文档 / 检索知识库 / 提出编辑提案。
 * 事件类型见 src/agent/types.ts 的 AgentEvent。客户端断开时通过 AbortSignal 及时终止推理。
 */
app.post("/api/projects/:projectId/agent", async (req, res) => {
  const projectId = requireProject(req, res);
  if (!projectId) return;
  const message = String(req.body?.message ?? "").trim();
  if (!message) {
    res.status(400).json({ error: "缺少 message 字段（Agent 指令）" });
    return;
  }

  const mode: AgentMode = req.body?.mode === "ask" ? "ask" : "agent";
  const selectionRaw = req.body?.selection;
  const payload: AgentRequest = {
    projectId,
    message: message.slice(0, 8000),
    mode,
    blocks: normalizeBlocks(req.body?.blocks),
    selection:
      selectionRaw &&
      typeof selectionRaw === "object" &&
      String(selectionRaw.text ?? "").trim()
        ? {
            blockIds: Array.isArray(selectionRaw.blockIds)
              ? selectionRaw.blockIds.map(Number).filter(Number.isInteger)
              : [],
            text: String(selectionRaw.text).slice(0, 8000),
          }
        : null,
    history: normalizeHistory(req.body?.history),
    // 来源选择以服务端持久化状态为准，不能因侧栏卸载、旧客户端漏传字段而退回全库。
    enabledSources: listProjectSources(projectId)
      .filter((source) => source.enabled)
      .map((source) => source.docId),
    presetId:
      typeof req.body?.presetId === "string" && req.body.presetId.trim()
        ? req.body.presetId.trim()
        : undefined,
    sandbox: req.body?.sandbox === true,
  };

  const requestedSessionId =
    typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
  const existing = requestedSessionId
    ? getSession(requestedSessionId)
    : undefined;
  // 请求的 session id 若已存在但属于别的项目（例如前端命名空间失效），绝不能复用它的 id 建新会话，否则会与已有主键冲突
  const session =
    existing && existing.projectId === projectId
      ? existing
      : createSession(
          existing ? randomUUID() : requestedSessionId || randomUUID(),
          projectId,
          undefined,
          payload.sandbox,
        );
  const turnId = randomUUID();
  appendMessage(session.id, "user", payload.message, turnId);
  maybeRenameSession(session.id, payload.message);

  // 注意必须监听 res 而不是 req：body 被 express.json() 读完后 req 立刻触发 close，
  // 挂在 req 上会在推理刚开始时就把自己 abort 掉。
  const controller = new AbortController();
  res.on("close", () => controller.abort());

  const send = setupSSE(res);
  send({ type: "session", sessionId: session.id } satisfies AgentEvent);
  const edits: EditProposal[] = [];
  let presetId: string | undefined;
  let usageModel = "";
  try {
    const result = await runAgent(
      payload,
      (event) => {
        if (event.type === "meta") {
          presetId = event.presetId;
          usageModel = event.model;
        }
        if (event.type === "edit") {
          edits.push(event.edit);
          saveProposal(session.id, turnId, event.edit, presetId);
        }
        // 轨迹里早就有耗时，缺的是花了多少额度。落库而不是只推给前端：
        // 关掉页面这轮的账就没了，而成本恰恰是要跨天累计才看得出问题的东西。
        if (event.type === "usage") {
          recordTokenUsage(projectId, "agent", usageModel, event.promptTokens, event.completionTokens);
        }
        send(event);
      },
      controller.signal,
    );
    if (result.answer.trim() || edits.length > 0) {
      const summary =
        result.answer.trim() || `提出了 ${edits.length} 处修改建议。`;
      appendMessage(session.id, "assistant", summary, turnId, result.sources);
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      send({
        type: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    res.end();
  }
});

// 文件路由的 history fallback：/editor 或未匹配的 GET 均交回 TanStack Router。
// 只兜底"看起来像页面导航"的请求（路径末段不带文件扩展名）——否则像 /favicon.ico、
// 过期缓存引用的旧 hashed chunk 这类请求会因为 Accept 里带 */* 而被误判成"接受 html"，
// 悄悄拿到 200 的 index.html 而不是应有的 404。
app.get("*", (req, res, next) => {
  if (!req.accepts("html") || /\.[^./]+$/.test(req.path)) {
    next();
    return;
  }
  res.sendFile(join(frontendDist, "index.html"), (err) => {
    if (!err) return;
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      // web/dist 未构建（忘了先跑 pnpm build / pnpm build:client）：
      // 明确回 404 并给出提示，而不是掉进下面的通用错误处理把文件系统报错当成 400 抛回去。
      res
        .status(404)
        .send(
          "前端构建产物不存在：请先执行 `pnpm build`（或仅前端 `pnpm build:client`）。",
        );
      return;
    }
    next(err);
  });
});

// 统一错误处理（含 multer 错误）
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (err instanceof multer.MulterError) {
      res.status(400).json({ error: `上传失败: ${err.message}` });
    } else if (err instanceof Error) {
      res.status(400).json({ error: err.message });
    } else {
      res.status(500).json({ error: "服务器内部错误" });
    }
  },
);

async function bootstrap(): Promise<void> {
  initDb();
  // 上次进程退出时正在跑的任务已经断在某次 LLM 往返中间，标明中断而不是假装无事发生
  recoverJobsOnBoot();
  logger.info("等待 Weaviate 就绪...");
  await waitForReady();
  await ensureSchema();

  const port = Number(process.env.PORT ?? 3000);
  // 默认只监听回环地址：本项目没有任何认证/授权，绑定 0.0.0.0 等于把上传、Agent 与知识库全部对外开放
  const host = process.env.HOST?.trim() || "127.0.0.1";
  app.listen(port, host, () => {
    const displayHost = host === "0.0.0.0" || host === "::" ? "localhost" : host;
    logger.info(`RAG Playground 已启动: http://${displayHost}:${port}（监听 ${host}）`);
    if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
      logger.warn(
        `[security] 服务正在监听 ${host}，但本项目没有任何认证与访问控制：请只在可信网络使用，或置于带认证的反向代理之后。`,
      );
    }
    logger.info(`  - Agent Editor: http://${displayHost}:${port}/editor`);
    logger.info("  - 上传入库: POST /upload 或 /ingest (multipart, 字段 file)");
    logger.info("  - 检索来源: GET /sources · DELETE /sources/:docId");
    logger.info(
      `  - 全网检索: ${isWebSearchConfigured() ? "已启用" : "未启用（所有公网搜索 provider 均已关闭）"}`,
    );
    logger.info("  - 流式问答: POST /ask");
    logger.info(
      "  - 问答轨迹: GET /trajectories, GET /trajectories/:sessionId[?format=jsonl]",
    );
    logger.info("  - 行内续写: POST /complete");
    logger.info("  - 编辑器改进: POST /improve (SSE)");
    logger.info("  - Agent 主循环: POST /agent (SSE, 工具调用)");
  });
}

bootstrap().catch((err) => {
  console.error("[错误]", err instanceof Error ? err.message : err);
  process.exit(1);
});
