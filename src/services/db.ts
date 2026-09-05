import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { config } from '../config.js';
import type { EditProposal } from '../agent/types.js';
import type { RetrievedChunk } from '../types.js';

let db: Database.Database | null = null;

/** 幂等打开/建库；服务启动时调用一次 */
export function initDb(): Database.Database {
  if (db) return db;
  mkdirSync(dirname(config.sqlite.path), { recursive: true });
  db = new Database(config.sqlite.path);
  db.pragma('journal_mode = WAL');
  dropLegacyDocumentsTable();
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id, updated_at);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      turn_id TEXT,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      sources_json TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
    CREATE TABLE IF NOT EXISTS proposals (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      turn_id TEXT,
      edit_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      reject_reason TEXT,
      created_at INTEGER NOT NULL,
      decided_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS documents (
      doc_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      filename TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (doc_id, project_id)
    );
    CREATE INDEX IF NOT EXISTS idx_documents_filename ON documents(project_id, filename);
    CREATE TABLE IF NOT EXISTS project_sources (
      project_id TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      source_project_id TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      added_at INTEGER NOT NULL,
      PRIMARY KEY (project_id, doc_id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_sources_owner ON project_sources(source_project_id, doc_id);
    CREATE TABLE IF NOT EXISTS rag_index_config (
      class_name TEXT PRIMARY KEY,
      embedding_provider TEXT NOT NULL,
      embedding_model TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS document_content (
      project_id TEXT PRIMARY KEY,
      source TEXT,
      format TEXT,
      html TEXT NOT NULL,
      chunks INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_presets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      name TEXT NOT NULL,
      system_prompt TEXT,
      tools_json TEXT,
      model TEXT,
      temperature REAL,
      max_tokens INTEGER,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_presets_project ON agent_presets(project_id);
  `);
  addColumnIfMissing('proposals', 'preset_id', 'TEXT');
  addColumnIfMissing('sessions', 'is_sandbox', 'INTEGER NOT NULL DEFAULT 0');
  // 记忆此前是全库共享的：一个项目里学到的偏好会串到所有项目上。
  // 老数据留 NULL 表示「全局」，行为不变；新写入一律带上项目。
  addColumnIfMissing('memories', 'project_id', 'TEXT');
  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_quick_actions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      label TEXT NOT NULL,
      prompt TEXT NOT NULL,
      needs_selection INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_custom_actions_project ON custom_quick_actions(project_id);
    CREATE TABLE IF NOT EXISTS completion_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      event TEXT NOT NULL,
      grounded INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_completion_events_project ON completion_events(project_id, created_at);
    CREATE TABLE IF NOT EXISTS document_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      html TEXT NOT NULL,
      source TEXT,
      format TEXT,
      chunks INTEGER NOT NULL DEFAULT 0,
      label TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_document_snapshots_project ON document_snapshots(project_id, created_at);
    CREATE TABLE IF NOT EXISTS project_style_guide (
      project_id TEXT PRIMARY KEY,
      content TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS glossary_terms (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      term TEXT NOT NULL,
      definition TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_glossary_terms_project ON glossary_terms(project_id);
    CREATE TABLE IF NOT EXISTS agent_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      instruction TEXT NOT NULL,
      status TEXT NOT NULL,
      blocks_json TEXT NOT NULL,
      preset_id TEXT,
      error TEXT,
      steps INTEGER NOT NULL DEFAULT 0,
      edits INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      started_at INTEGER,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_agent_jobs_project ON agent_jobs(project_id, created_at);
    CREATE TABLE IF NOT EXISTS token_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL,
      completion_tokens INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_token_usage_project ON token_usage(project_id, created_at);
  `);
  return db;
}

/**
 * documents 表从「以文件名为主键」迁到「以 docId(解析后文本的 sha256) 为主键」。
 * 老表里存的是文件名 + content_hash，而 Weaviate 侧的老对象根本没有 docId 属性、
 * 已经检索不到，留着这些行只会让查重命中一份取不出分块的幽灵文档。直接丢弃重建，
 * 让用户重新入库一次（老 class 里的残留对象可整体删除 class 后重建）。
 */
function dropLegacyDocumentsTable(): void {
  if (!db) return;
  const cols = db.prepare("PRAGMA table_info(documents)").all() as Array<{ name: string }>;
  if (cols.length === 0 || !cols.some((c) => c.name === 'source')) return;
  db.exec('DROP TABLE documents');
  console.warn('[db] documents 表已从「文件名主键」迁移到「docId 主键」，旧记录已清空，请重新入库文档');
}

/** SQLite 的 `ALTER TABLE ADD COLUMN` 没有 `IF NOT EXISTS`，这里先查 `PRAGMA table_info` 再决定是否加列，保证幂等 */
function addColumnIfMissing(table: string, column: string, ddl: string): void {
  if (!db) return;
  const exists = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}

function d(): Database.Database {
  if (!db) throw new Error('[db] 尚未初始化，请先调用 initDb()');
  return db;
}

// ---------- projects ----------

export interface ProjectRow {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

export function createProject(id: string, name: string): ProjectRow {
  const now = Date.now();
  d().prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, name, now, now);
  return { id, name, createdAt: now, updatedAt: now };
}

export function listProjects(): ProjectRow[] {
  return d()
    .prepare('SELECT id, name, created_at as createdAt, updated_at as updatedAt FROM projects ORDER BY updated_at DESC')
    .all() as ProjectRow[];
}

export function getProject(id: string): ProjectRow | undefined {
  return d().prepare('SELECT id, name, created_at as createdAt, updated_at as updatedAt FROM projects WHERE id = ?').get(id) as
    | ProjectRow
    | undefined;
}

/** 级联删除该项目下的会话/消息/提案/文档版本记录（不含 Weaviate 里的向量数据，调用方需另行清理） */
export function deleteProject(id: string): void {
  const database = d();
  const tx = database.transaction((projectId: string) => {
    const sessionIds = database.prepare('SELECT id FROM sessions WHERE project_id = ?').all(projectId) as Array<{ id: string }>;
    for (const { id: sessionId } of sessionIds) {
      database.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
      database.prepare('DELETE FROM proposals WHERE session_id = ?').run(sessionId);
    }
    database.prepare('DELETE FROM sessions WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM documents WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM project_sources WHERE project_id = ? OR source_project_id = ?').run(projectId, projectId);
    database.prepare('DELETE FROM document_content WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM agent_presets WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM custom_quick_actions WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM completion_events WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM document_snapshots WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM project_style_guide WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM glossary_terms WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM agent_jobs WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM token_usage WHERE project_id = ?').run(projectId);
    // 只删属于这个项目的；project_id 为 NULL 的全局记忆留着
    database.prepare('DELETE FROM memories WHERE project_id = ?').run(projectId);
    database.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
  });
  tx(id);
}

// ---------- sessions ----------

export interface SessionRow {
  id: string;
  projectId: string;
  title: string;
  isSandbox: boolean;
  createdAt: number;
  updatedAt: number;
}

type SessionRawRow = Omit<SessionRow, 'isSandbox'> & { isSandbox: number };

function mapSessionRow(row: SessionRawRow): SessionRow {
  return { ...row, isSandbox: row.isSandbox === 1 };
}

export function createSession(id: string, projectId: string, title = '未命名会话', isSandbox = false): SessionRow {
  const now = Date.now();
  d()
    .prepare('INSERT INTO sessions (id, project_id, title, is_sandbox, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, projectId, title, isSandbox ? 1 : 0, now, now);
  return { id, projectId, title, isSandbox, createdAt: now, updatedAt: now };
}

export function touchSession(id: string): void {
  d().prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(Date.now(), id);
}

const SESSION_COLUMNS =
  'id, project_id as projectId, title, is_sandbox as isSandbox, created_at as createdAt, updated_at as updatedAt';

export function getSession(id: string): SessionRow | undefined {
  const row = d().prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id = ?`).get(id) as SessionRawRow | undefined;
  return row ? mapSessionRow(row) : undefined;
}

/** 会话切换器/历史列表：默认排除沙盒会话（预览模式产生的临时会话不应出现在正式会话列表里） */
export function listSessions(projectId: string, limit = 50): SessionRow[] {
  return (
    d()
      .prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE project_id = ? AND is_sandbox = 0 ORDER BY updated_at DESC LIMIT ?`)
      .all(projectId, limit) as SessionRawRow[]
  ).map(mapSessionRow);
}

export function deleteSession(id: string): void {
  const database = d();
  const tx = database.transaction((sessionId: string) => {
    database.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
    database.prepare('DELETE FROM proposals WHERE session_id = ?').run(sessionId);
    database.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  });
  tx(id);
}

/** 用首条用户消息的前 24 字给会话起个可辨识的标题（仅在仍是默认标题时才改） */
export function maybeRenameSession(id: string, firstMessage: string): void {
  const session = getSession(id);
  if (!session || session.title !== '未命名会话') return;
  const title = firstMessage.trim().slice(0, 24) || '未命名会话';
  d().prepare('UPDATE sessions SET title = ? WHERE id = ?').run(title, id);
}

// ---------- messages ----------

export interface MessageRow {
  id: number;
  sessionId: string;
  turnId: string | null;
  role: 'user' | 'assistant';
  content: string;
  sources: RetrievedChunk[];
  createdAt: number;
}

export function appendMessage(sessionId: string, role: 'user' | 'assistant', content: string, turnId?: string, sources?: RetrievedChunk[]): void {
  d()
    .prepare('INSERT INTO messages (session_id, turn_id, role, content, sources_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sessionId, turnId ?? null, role, content, sources && sources.length > 0 ? JSON.stringify(sources) : null, Date.now());
  touchSession(sessionId);
}

/**
 * 引用是否已过期：来源文档被删掉，或自引用成立以来又重新入库过（version 变了）。
 *
 * 会话里的来源快照与正文里的引用角标共用这一条判定——两处是同一个问题的两种粒度，
 * 各写一遍迟早会在"删掉的文档算不算过期"这种边角上分叉。
 */
export function isSourceStale(sourceProjectId: string, docId: string, version: number): boolean {
  const current = getDocument(sourceProjectId, docId);
  return !current || current.version !== version;
}

export function listMessages(sessionId: string, limit = 200): MessageRow[] {
  const rows = d()
    .prepare(
      'SELECT id, session_id as sessionId, turn_id as turnId, role, content, sources_json as sourcesJson, created_at as createdAt FROM messages WHERE session_id = ? ORDER BY id ASC LIMIT ?',
    )
    .all(sessionId, limit) as Array<Omit<MessageRow, 'sources'> & { sourcesJson: string | null }>;
  return rows.map((r) => {
    const sources = r.sourcesJson ? (JSON.parse(r.sourcesJson) as RetrievedChunk[]) : [];
    return {
      ...r,
      sources: sources.map((source) => {
        if (!source.sourceProjectId || source.sourceVersion === undefined) return source;
        return { ...source, stale: isSourceStale(source.sourceProjectId, source.docId, source.sourceVersion) };
      }),
    };
  });
}

// ---------- token_usage（额度可见：轨迹里已经有耗时，缺的是花了多少） ----------

export type TokenUsageKind = 'agent' | 'job';

/**
 * 记一次 LLM 往返的 token 消耗。
 *
 * 只记 Agent 与后台作业这两条主链路：续写/校对/巡检那些高频短任务已经分流到快模型，
 * 逐条记账的写入量反而会盖过它们本身的成本，得不偿失。
 * 上游网关不返回 usage 时（需要 stream_options.include_usage 支持）这里根本不会被调用，
 * 统计面板会显示成"暂无数据"而不是一个偏低的假数字。
 */
export function recordTokenUsage(
  projectId: string,
  kind: TokenUsageKind,
  model: string,
  promptTokens: number,
  completionTokens: number,
): void {
  if (promptTokens <= 0 && completionTokens <= 0) return;
  d()
    .prepare(
      'INSERT INTO token_usage (project_id, kind, model, prompt_tokens, completion_tokens, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(projectId, kind, model, promptTokens, completionTokens, Date.now());
}

export interface TokenUsageStats {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface TokenUsageByModel extends TokenUsageStats {
  model: string;
}

export interface TokenUsageByDay extends TokenUsageStats {
  day: string;
}

const USAGE_AGG =
  'COUNT(*) as calls, SUM(prompt_tokens) as promptTokens, SUM(completion_tokens) as completionTokens, ' +
  'SUM(prompt_tokens + completion_tokens) as totalTokens';

function emptyUsage(): TokenUsageStats {
  return { calls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function getTokenUsage(projectId: string, sinceMs = 0): TokenUsageStats {
  const row = d()
    .prepare(`SELECT ${USAGE_AGG} FROM token_usage WHERE project_id = ? AND created_at >= ?`)
    .get(projectId, sinceMs) as TokenUsageStats | undefined;
  // COUNT 恒有行，但没有记录时 SUM 全是 null——直接返回会让前端拿到 null 去做算术
  return row && row.calls > 0 ? row : emptyUsage();
}

export function getTokenUsageByModel(projectId: string, sinceMs = 0): TokenUsageByModel[] {
  return d()
    .prepare(
      `SELECT model, ${USAGE_AGG} FROM token_usage WHERE project_id = ? AND created_at >= ? GROUP BY model ORDER BY totalTokens DESC`,
    )
    .all(projectId, sinceMs) as TokenUsageByModel[];
}

export function getTokenUsageByDay(projectId: string, sinceMs = 0): TokenUsageByDay[] {
  return d()
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') as day, ${USAGE_AGG}
       FROM token_usage WHERE project_id = ? AND created_at >= ? GROUP BY day ORDER BY day ASC`,
    )
    .all(projectId, sinceMs) as TokenUsageByDay[];
}

// ---------- agent_jobs（后台作业：Agent 不再绑在一个 HTTP 连接上） ----------

export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

export interface AgentJobRow {
  id: string;
  projectId: string;
  sessionId: string;
  instruction: string;
  status: JobStatus;
  /** 建任务时的正文块快照：跑完之后正文可能已经被改过，提案要靠它回落 */
  blocks: Array<{ id: number; type: string; level?: number; text: string }>;
  presetId: string | null;
  error: string | null;
  steps: number;
  edits: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

const JOB_COLUMNS =
  'id, project_id as projectId, session_id as sessionId, instruction, status, blocks_json as blocksJson, ' +
  'preset_id as presetId, error, steps, edits, created_at as createdAt, started_at as startedAt, finished_at as finishedAt';

type JobRaw = Omit<AgentJobRow, 'blocks'> & { blocksJson: string };

function toJob(raw: JobRaw): AgentJobRow {
  const { blocksJson, ...rest } = raw;
  return { ...rest, blocks: JSON.parse(blocksJson) as AgentJobRow['blocks'] };
}

export function createJob(
  id: string,
  projectId: string,
  sessionId: string,
  instruction: string,
  blocks: AgentJobRow['blocks'],
  presetId?: string,
): AgentJobRow {
  const now = Date.now();
  d()
    .prepare(
      'INSERT INTO agent_jobs (id, project_id, session_id, instruction, status, blocks_json, preset_id, created_at) ' +
        "VALUES (?, ?, ?, ?, 'queued', ?, ?, ?)",
    )
    .run(id, projectId, sessionId, instruction, JSON.stringify(blocks), presetId ?? null, now);
  return {
    id,
    projectId,
    sessionId,
    instruction,
    status: 'queued',
    blocks,
    presetId: presetId ?? null,
    error: null,
    steps: 0,
    edits: 0,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
  };
}

export function getJob(id: string): AgentJobRow | null {
  const row = d().prepare(`SELECT ${JOB_COLUMNS} FROM agent_jobs WHERE id = ?`).get(id) as JobRaw | undefined;
  return row ? toJob(row) : null;
}

export function listJobs(projectId: string, limit = 50): AgentJobRow[] {
  const rows = d()
    .prepare(`SELECT ${JOB_COLUMNS} FROM agent_jobs WHERE project_id = ? ORDER BY created_at DESC LIMIT ?`)
    .all(projectId, limit) as JobRaw[];
  return rows.map(toJob);
}

export function markJobRunning(id: string): void {
  d().prepare("UPDATE agent_jobs SET status = 'running', started_at = ? WHERE id = ?").run(Date.now(), id);
}

export function finishJob(id: string, status: Exclude<JobStatus, 'queued' | 'running'>, patch: { steps?: number; edits?: number; error?: string } = {}): void {
  d()
    .prepare('UPDATE agent_jobs SET status = ?, error = ?, steps = ?, edits = ?, finished_at = ? WHERE id = ?')
    .run(status, patch.error ?? null, patch.steps ?? 0, patch.edits ?? 0, Date.now(), id);
}

/** 取消一个还没开跑的任务；已经在跑的由运行器自己处理（这里只负责队列里的） */
export function cancelQueuedJob(id: string): boolean {
  const info = d()
    .prepare("UPDATE agent_jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'")
    .run(Date.now(), id);
  return info.changes > 0;
}

/**
 * 进程启动时把上次残留的 running / queued 任务标成 interrupted。
 *
 * 不做「自动续跑」：任务中断在一次 LLM 往返中间，上游那次调用的结果已经丢了，
 * 硬接着跑只会得到一个上下文残缺的续篇。标明中断、让用户决定要不要重开一遍，
 * 比假装无事发生更诚实——这与「提案定位不到就标失败，绝不猜位置」是同一条原则。
 */
export function markInterruptedJobs(): number {
  const info = d()
    .prepare("UPDATE agent_jobs SET status = 'interrupted', finished_at = ? WHERE status IN ('running', 'queued')")
    .run(Date.now());
  return info.changes;
}

// ---------- proposals (审阅决策，用于 reject 理由回灌) ----------

export function saveProposal(sessionId: string, turnId: string, edit: EditProposal, presetId?: string): void {
  d()
    .prepare('INSERT OR REPLACE INTO proposals (id, session_id, turn_id, edit_json, status, preset_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(edit.id, sessionId, turnId, JSON.stringify(edit), 'pending', presetId ?? null, Date.now());
}

export function decideProposal(proposalId: string, status: 'accepted' | 'rejected', rejectReason?: string): void {
  d()
    .prepare('UPDATE proposals SET status = ?, reject_reason = ?, decided_at = ? WHERE id = ?')
    .run(status, rejectReason ?? null, Date.now(), proposalId);
}

export function getProposal(proposalId: string): { sessionId: string; edit: EditProposal } | undefined {
  const row = d().prepare('SELECT session_id as sessionId, edit_json as editJson FROM proposals WHERE id = ?').get(proposalId) as
    | { sessionId: string; editJson: string }
    | undefined;
  if (!row) return undefined;
  return { sessionId: row.sessionId, edit: JSON.parse(row.editJson) as EditProposal };
}

export interface ProposalHistoryRow {
  id: string;
  sessionId: string;
  turnId: string | null;
  edit: EditProposal;
  status: 'pending' | 'accepted' | 'rejected';
  rejectReason: string | null;
  presetId: string | null;
  createdAt: number;
  decidedAt: number | null;
}

/** 「编辑历史」列表：按项目取最近提案（含 pending），正式会话，不含沙盒 */
export function listProposals(projectId: string, limit = 50): ProposalHistoryRow[] {
  const rows = d()
    .prepare(
      `SELECT p.id, p.session_id as sessionId, p.turn_id as turnId, p.edit_json as editJson, p.status, p.reject_reason as rejectReason,
              p.preset_id as presetId, p.created_at as createdAt, p.decided_at as decidedAt
       FROM proposals p JOIN sessions s ON p.session_id = s.id
       WHERE s.project_id = ? AND s.is_sandbox = 0
       ORDER BY p.created_at DESC LIMIT ?`,
    )
    .all(projectId, limit) as Array<Omit<ProposalHistoryRow, 'edit'> & { editJson: string }>;
  return rows.map((r) => ({ ...r, edit: JSON.parse(r.editJson) as EditProposal }));
}

/** 评测用的一条已决策提案：提案本体 + 当初那轮的用户指令 + 人的决定 */
export interface DecidedProposalRow {
  id: string;
  turnId: string | null;
  edit: EditProposal;
  status: 'accepted' | 'rejected';
  rejectReason: string | null;
  presetId: string | null;
  createdAt: number;
  /** 产出这条提案的那一轮用户说了什么；缺失（历史数据）时为空串 */
  userMessage: string;
}

/**
 * 导出「人已经表过态」的提案，作为编辑质量评测集的原料。
 *
 * 只取 accepted / rejected：pending 的没有人的判断，进了数据集只是噪声。
 * 同样只取正式会话——沙盒里的提案本来就是拿来试的，不代表用户的真实取舍。
 */
export function listDecidedProposals(projectId: string, limit = 500): DecidedProposalRow[] {
  const rows = d()
    .prepare(
      `SELECT p.id, p.turn_id as turnId, p.edit_json as editJson, p.status, p.reject_reason as rejectReason,
              p.preset_id as presetId, p.created_at as createdAt,
              COALESCE((SELECT m.content FROM messages m
                        WHERE m.session_id = p.session_id AND m.turn_id = p.turn_id AND m.role = 'user'
                        ORDER BY m.id ASC LIMIT 1), '') as userMessage
       FROM proposals p JOIN sessions s ON p.session_id = s.id
       WHERE s.project_id = ? AND s.is_sandbox = 0 AND p.status IN ('accepted', 'rejected')
       ORDER BY p.created_at DESC LIMIT ?`,
    )
    .all(projectId, limit) as Array<Omit<DecidedProposalRow, 'edit'> & { editJson: string }>;
  return rows.map((r) => ({ ...r, edit: JSON.parse(r.editJson) as EditProposal }));
}

export interface ProposalStats {
  total: number;
  accepted: number;
  rejected: number;
  pending: number;
  acceptanceRate: number;
}

function toStats(row: { total: number; accepted: number; rejected: number; pending: number }): ProposalStats {
  const decided = row.accepted + row.rejected;
  return { ...row, acceptanceRate: decided > 0 ? row.accepted / decided : 0 };
}

/** Accept/Reject 统计：只统计正式会话（沙盒预览不计入，避免污染真实采纳率） */
export function getProposalStats(projectId: string, sinceMs?: number): ProposalStats {
  const row = d()
    .prepare(
      `SELECT
         COUNT(*) as total,
         SUM(CASE WHEN p.status = 'accepted' THEN 1 ELSE 0 END) as accepted,
         SUM(CASE WHEN p.status = 'rejected' THEN 1 ELSE 0 END) as rejected,
         SUM(CASE WHEN p.status = 'pending' THEN 1 ELSE 0 END) as pending
       FROM proposals p JOIN sessions s ON p.session_id = s.id
       WHERE s.project_id = ? AND s.is_sandbox = 0 AND p.created_at >= ?`,
    )
    .get(projectId, sinceMs ?? 0) as { total: number; accepted: number; rejected: number; pending: number };
  return toStats(row);
}

export interface PresetStatsRow extends ProposalStats {
  presetId: string | null;
  presetName: string;
}

export function getProposalStatsByPreset(projectId: string, sinceMs?: number): PresetStatsRow[] {
  const rows = d()
    .prepare(
      `SELECT
         p.preset_id as presetId,
         COALESCE(ap.name, CASE WHEN p.preset_id IS NULL THEN '（未记录预设）' ELSE '已删除的预设' END) as presetName,
         COUNT(*) as total,
         SUM(CASE WHEN p.status = 'accepted' THEN 1 ELSE 0 END) as accepted,
         SUM(CASE WHEN p.status = 'rejected' THEN 1 ELSE 0 END) as rejected,
         SUM(CASE WHEN p.status = 'pending' THEN 1 ELSE 0 END) as pending
       FROM proposals p
       JOIN sessions s ON p.session_id = s.id
       LEFT JOIN agent_presets ap ON ap.id = p.preset_id
       WHERE s.project_id = ? AND s.is_sandbox = 0 AND p.created_at >= ?
       GROUP BY p.preset_id
       ORDER BY total DESC`,
    )
    .all(projectId, sinceMs ?? 0) as Array<{ presetId: string | null; presetName: string; total: number; accepted: number; rejected: number; pending: number }>;
  return rows.map((r) => ({ ...toStats(r), presetId: r.presetId, presetName: r.presetName }));
}

export interface DayStatsRow extends ProposalStats {
  day: string;
}

export function getProposalStatsByDay(projectId: string, sinceMs?: number): DayStatsRow[] {
  const rows = d()
    .prepare(
      `SELECT
         date(p.created_at / 1000, 'unixepoch') as day,
         COUNT(*) as total,
         SUM(CASE WHEN p.status = 'accepted' THEN 1 ELSE 0 END) as accepted,
         SUM(CASE WHEN p.status = 'rejected' THEN 1 ELSE 0 END) as rejected,
         SUM(CASE WHEN p.status = 'pending' THEN 1 ELSE 0 END) as pending
       FROM proposals p JOIN sessions s ON p.session_id = s.id
       WHERE s.project_id = ? AND s.is_sandbox = 0 AND p.created_at >= ?
       GROUP BY day
       ORDER BY day ASC`,
    )
    .all(projectId, sinceMs ?? 0) as Array<{ day: string; total: number; accepted: number; rejected: number; pending: number }>;
  return rows.map((r) => ({ ...toStats(r), day: r.day }));
}

export interface RejectReasonRow {
  reason: string;
  createdAt: number;
}

export function listRejectReasons(projectId: string, limit = 30): RejectReasonRow[] {
  return d()
    .prepare(
      `SELECT p.reject_reason as reason, p.created_at as createdAt
       FROM proposals p JOIN sessions s ON p.session_id = s.id
       WHERE s.project_id = ? AND s.is_sandbox = 0 AND p.status = 'rejected' AND p.reject_reason IS NOT NULL
       ORDER BY p.created_at DESC LIMIT ?`,
    )
    .all(projectId, limit) as RejectReasonRow[];
}

// ---------- documents（docId <-> 原始文件名的映射；版本号用于给引用来源打「已更新」标记） ----------

/**
 * 向量库里只存 docId（解析后文本的 sha256），文件名这类业务属性一律落在这张表里，
 * 由接口层按 docId 关联查出来给前端展示。这样同一份内容换个文件名重复上传不会在索引里
 * 分叉，重名文件也不会互相覆盖。
 */
export interface DocumentRow {
  /** 解析后文本的 sha256 */
  docId: string;
  projectId: string;
  /** 原始文件名，仅供展示 */
  filename: string;
  version: number;
  updatedAt: number;
}

const DOCUMENT_COLUMNS = 'doc_id as docId, project_id as projectId, filename, version, updated_at as updatedAt';

export function getDocument(projectId: string, docId: string): DocumentRow | null {
  const row = d()
    .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE project_id = ? AND doc_id = ?`)
    .get(projectId, docId) as DocumentRow | undefined;
  return row ?? null;
}

/**
 * 按文件名找同一项目下的既有文档。docId 是内容寻址的，改一个字就是另一个 docId，
 * 所以「同一份文件的新版本」只能靠业务侧的文件名来认——入库时用它决定是新增还是换版本。
 */
export function findDocumentByFilename(projectId: string, filename: string): DocumentRow | null {
  const row = d()
    .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE project_id = ? AND filename = ? ORDER BY updated_at DESC LIMIT 1`)
    .get(projectId, filename) as DocumentRow | undefined;
  return row ?? null;
}

/**
 * 记录一次成功入库：新文档 version 从 1 开始；version 由调用方传入，用于把被替换掉的
 * 旧版本文档的版本号延续下来（见 ingest 的「同名文件换新内容」分支）。
 */
export function upsertDocument(docId: string, projectId: string, filename: string, version = 1): DocumentRow {
  const now = Date.now();
  d()
    .prepare(
      `INSERT INTO documents (doc_id, project_id, filename, version, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(doc_id, project_id) DO UPDATE SET filename = excluded.filename, version = excluded.version, updated_at = excluded.updated_at`,
    )
    .run(docId, projectId, filename, version, now);
  return { docId, projectId, filename, version, updatedAt: now };
}

/**
 * 提交一次文档版本切换，并把所有项目对旧公共来源的挂载迁移到新 docId。
 * 这样公共资料更新后不会从各项目的来源面板中凭空消失。
 */
export function commitDocumentVersion(
  docId: string,
  projectId: string,
  filename: string,
  version: number,
  previousDocId?: string,
): DocumentRow {
  const database = d();
  const now = Date.now();
  const tx = database.transaction(() => {
    const previousRefs = previousDocId && previousDocId !== docId
      ? (database
          .prepare(
            `SELECT project_id as projectId, enabled, added_at as addedAt
             FROM project_sources WHERE source_project_id = ? AND doc_id = ?`,
          )
          .all(projectId, previousDocId) as Array<{ projectId: string; enabled: number; addedAt: number }>)
      : [];
    if (previousDocId && previousDocId !== docId) {
      database.prepare('DELETE FROM documents WHERE doc_id = ? AND project_id = ?').run(previousDocId, projectId);
      database.prepare('DELETE FROM project_sources WHERE source_project_id = ? AND doc_id = ?').run(projectId, previousDocId);
    }
    database
      .prepare(
        `INSERT INTO documents (doc_id, project_id, filename, version, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(doc_id, project_id) DO UPDATE SET filename = excluded.filename, version = excluded.version, updated_at = excluded.updated_at`,
      )
      .run(docId, projectId, filename, version, now);
    database
      .prepare(
        `INSERT OR IGNORE INTO project_sources (project_id, doc_id, source_project_id, enabled, added_at)
         VALUES (?, ?, ?, 1, ?)`,
      )
      .run(projectId, docId, projectId, now);
    const attach = database.prepare(
      `INSERT INTO project_sources (project_id, doc_id, source_project_id, enabled, added_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id, doc_id) DO UPDATE SET source_project_id = excluded.source_project_id, enabled = excluded.enabled`,
    );
    for (const ref of previousRefs) attach.run(ref.projectId, docId, projectId, ref.enabled, ref.addedAt);
  });
  tx();
  return { docId, projectId, filename, version, updatedAt: now };
}

/** 只改文件名（同一份内容换个文件名重新上传时，不动索引，只更新展示名） */
export function renameDocument(docId: string, projectId: string, filename: string): void {
  d()
    .prepare('UPDATE documents SET filename = ?, updated_at = ? WHERE doc_id = ? AND project_id = ?')
    .run(filename, Date.now(), docId, projectId);
}

export function listDocuments(projectId: string): DocumentRow[] {
  return d()
    .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE project_id = ?`)
    .all(projectId) as DocumentRow[];
}

/**
 * 按 docId 批量取文档元数据（跨项目桶），供召回结果回填文件名/版本用。
 *
 * 与 listDocumentsIn 的区别是「只取用得上的那几条」：召回一次最多带回 topK 个 docId，
 * 却把整个项目的文档行拉进内存再在 JS 里过滤，代价随项目规模线性上涨——5 万份文档的
 * 项目实测每次检索要多花 ~31ms 且全落在事件循环上（同样的活儿走本函数是 0.01ms）。
 */
export function resolveDocumentsIn(projectIds: string[], docIds: string[]): DocumentRow[] {
  if (projectIds.length === 0 || docIds.length === 0) return [];
  const unique = [...new Set(docIds)];
  return d()
    .prepare(
      `SELECT ${DOCUMENT_COLUMNS} FROM documents
       WHERE project_id IN (${projectIds.map(() => '?').join(', ')})
         AND doc_id IN (${unique.map(() => '?').join(', ')})`,
    )
    .all(...projectIds, ...unique) as DocumentRow[];
}

/** 跨多个项目桶列文档（传检索的读取范围，见 weaviate.readScope），供文件名匹配用 */
export function listDocumentsIn(projectIds: string[]): DocumentRow[] {
  if (projectIds.length === 0) return [];
  return d()
    .prepare(`SELECT ${DOCUMENT_COLUMNS} FROM documents WHERE project_id IN (${projectIds.map(() => '?').join(', ')})`)
    .all(...projectIds) as DocumentRow[];
}

/**
 * 检索结果回填文件名用的批量关联查询。projectIds 传的是读取范围（见 weaviate.readScope）：
 * 召回可能来自公共库桶，只查当前项目会让这部分结果显示不出文件名。
 */
export function resolveFilenames(projectIds: string[], docIds: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (docIds.length === 0 || projectIds.length === 0) return out;
  const unique = [...new Set(docIds)];
  const rows = d()
    .prepare(
      `SELECT doc_id as docId, filename FROM documents
       WHERE project_id IN (${projectIds.map(() => '?').join(', ')})
         AND doc_id IN (${unique.map(() => '?').join(', ')})`,
    )
    .all(...projectIds, ...unique) as Array<{ docId: string; filename: string }>;
  for (const row of rows) if (!out.has(row.docId)) out.set(row.docId, row.filename);
  return out;
}

export function getDocumentVersion(docId: string, projectId: string): number {
  const row = d().prepare('SELECT version FROM documents WHERE doc_id = ? AND project_id = ?').get(docId, projectId) as
    | { version: number }
    | undefined;
  return row?.version ?? 1;
}

export function deleteDocument(docId: string, projectId: string): void {
  const database = d();
  const tx = database.transaction(() => {
    database.prepare('DELETE FROM documents WHERE doc_id = ? AND project_id = ?').run(docId, projectId);
    database.prepare('DELETE FROM project_sources WHERE doc_id = ? AND source_project_id = ?').run(docId, projectId);
  });
  tx();
}

// ---------- project_sources（项目实际启用的检索来源，包含挂载的公共库文档） ----------

export interface ProjectSourceRow {
  projectId: string;
  docId: string;
  sourceProjectId: string;
  enabled: boolean;
  addedAt: number;
}

type ProjectSourceRawRow = Omit<ProjectSourceRow, 'enabled'> & { enabled: number };

function mapProjectSource(row: ProjectSourceRawRow): ProjectSourceRow {
  return { ...row, enabled: row.enabled === 1 };
}

/** 已有项目内文档自动成为本项目来源；INSERT OR IGNORE 会保留用户之前的启停选择。 */
export function syncLocalProjectSources(projectId: string): void {
  d().prepare(
    `INSERT OR IGNORE INTO project_sources (project_id, doc_id, source_project_id, enabled, added_at)
     SELECT project_id, doc_id, project_id, 1, updated_at FROM documents WHERE project_id = ?`,
  ).run(projectId);
}

export function addProjectSource(projectId: string, docId: string, sourceProjectId: string): void {
  d().prepare(
    `INSERT INTO project_sources (project_id, doc_id, source_project_id, enabled, added_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(project_id, doc_id) DO UPDATE SET source_project_id = excluded.source_project_id, enabled = 1`,
  ).run(projectId, docId, sourceProjectId, Date.now());
}

export function listProjectSources(projectId: string): ProjectSourceRow[] {
  syncLocalProjectSources(projectId);
  const rows = d()
    .prepare(
      `SELECT project_id as projectId, doc_id as docId, source_project_id as sourceProjectId,
              enabled, added_at as addedAt
       FROM project_sources WHERE project_id = ? ORDER BY added_at DESC`,
    )
    .all(projectId) as ProjectSourceRawRow[];
  return rows.map(mapProjectSource);
}

export function setProjectSourceEnabled(projectId: string, docId: string, enabled: boolean): boolean {
  return d()
    .prepare('UPDATE project_sources SET enabled = ? WHERE project_id = ? AND doc_id = ?')
    .run(enabled ? 1 : 0, projectId, docId).changes > 0;
}

/** 只解除项目与来源的关系；来源属于本项目时由调用方决定是否同时物理删除。 */
export function removeProjectSource(projectId: string, docId: string): void {
  d().prepare('DELETE FROM project_sources WHERE project_id = ? AND doc_id = ?').run(projectId, docId);
}

/** 防止切换 embedding 模型/维度后把不兼容向量悄悄混进同一个 Weaviate class。 */
export function assertEmbeddingIndexConfig(provider: string, model: string, dimensions: number): void {
  const database = d();
  const className = config.weaviate.className;
  const row = database
    .prepare('SELECT embedding_provider as provider, embedding_model as model, dimensions FROM rag_index_config WHERE class_name = ?')
    .get(className) as { provider: string; model: string; dimensions: number } | undefined;
  if (!row) {
    database
      .prepare('INSERT INTO rag_index_config (class_name, embedding_provider, embedding_model, dimensions, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(className, provider, model, dimensions, Date.now());
    return;
  }
  if (row.provider !== provider || row.model !== model || row.dimensions !== dimensions) {
    throw new Error(
      `[embedding] 当前配置 ${provider}/${model}/${dimensions}d 与索引 ${className} 的 ` +
      `${row.provider}/${row.model}/${row.dimensions}d 不兼容；请使用新 WEAVIATE_CLASS 或清空并完整重建索引`,
    );
  }
}

// ---------- document_content（编辑器正文：项目当前打开的主文档，独立于 Weaviate 里的检索分块） ----------

export interface DocumentContentRow {
  projectId: string;
  source: string | null;
  format: string | null;
  html: string;
  chunks: number;
  updatedAt: number;
}

export function saveDocumentContent(
  projectId: string,
  input: { html: string; source?: string | null; format?: string | null; chunks?: number },
): DocumentContentRow {
  const now = Date.now();
  const existing = getDocumentContent(projectId);
  const row: DocumentContentRow = {
    projectId,
    source: input.source !== undefined ? input.source : (existing?.source ?? null),
    format: input.format !== undefined ? input.format : (existing?.format ?? null),
    html: input.html,
    chunks: input.chunks !== undefined ? input.chunks : (existing?.chunks ?? 0),
    updatedAt: now,
  };
  d()
    .prepare(
      `INSERT INTO document_content (project_id, source, format, html, chunks, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET source = excluded.source, format = excluded.format, html = excluded.html, chunks = excluded.chunks, updated_at = excluded.updated_at`,
    )
    .run(row.projectId, row.source, row.format, row.html, row.chunks, row.updatedAt);
  return row;
}

/**
 * 并发写检测：客户端手上那份正文的 updatedAt 是否已经过时。
 *
 * `baseUpdatedAt` 为 null 表示客户端没提供版本号（老客户端、或首次写入），
 * 此时不做检查，保持原来的「后写覆盖先写」行为。
 */
export function isStaleDocumentWrite(projectId: string, baseUpdatedAt: number | null): boolean {
  if (baseUpdatedAt === null) return false;
  const current = getDocumentContent(projectId);
  return !!current && current.updatedAt > baseUpdatedAt;
}

export function getDocumentContent(projectId: string): DocumentContentRow | undefined {
  return d()
    .prepare('SELECT project_id as projectId, source, format, html, chunks, updated_at as updatedAt FROM document_content WHERE project_id = ?')
    .get(projectId) as DocumentContentRow | undefined;
}

/** 只更新索引分块数，避免异步重索引完成时用旧 HTML 覆盖用户刚刚保存的新正文。 */
export function updateDocumentContentChunks(projectId: string, chunks: number): void {
  d().prepare('UPDATE document_content SET chunks = ?, updated_at = ? WHERE project_id = ?').run(chunks, Date.now(), projectId);
}

// ---------- memories（跨会话的长期记忆：用户偏好 / reject 理由） ----------

export interface MemoryRow {
  id: number;
  kind: string;
  content: string;
  createdAt: number;
  /** 记忆所属项目；null 表示全局（引入项目隔离之前写下的老数据） */
  projectId?: string | null;
}

export function addMemory(kind: string, content: string, projectId?: string): void {
  const trimmed = content.trim();
  if (!trimmed) return;
  d()
    .prepare('INSERT INTO memories (kind, content, project_id, created_at) VALUES (?, ?, ?, ?)')
    .run(kind, trimmed.slice(0, 500), projectId ?? null, Date.now());
}

const MEMORY_COLUMNS = 'id, kind, content, project_id as projectId, created_at as createdAt';

/**
 * 按时间倒序取最近的记忆条目，直接注入系统提示词
 * （无向量检索——条目量小，全量近因即可覆盖大多数场景）。
 *
 * 按项目收窄：一个项目里学到的"这份文档要口语"，串到另一个项目上就是纯粹的干扰。
 * project_id 为 NULL 的老数据仍然全局可见——它们是项目隔离上线之前写下的，
 * 无从判断该归给谁，静默丢弃等于凭空抹掉用户教过的东西。
 */
export function recentMemories(projectId?: string, limit = config.sqlite.maxMemories): MemoryRow[] {
  if (!projectId) {
    return d().prepare(`SELECT ${MEMORY_COLUMNS} FROM memories ORDER BY id DESC LIMIT ?`).all(limit) as MemoryRow[];
  }
  return d()
    .prepare(`SELECT ${MEMORY_COLUMNS} FROM memories WHERE project_id IS NULL OR project_id = ? ORDER BY id DESC LIMIT ?`)
    .all(projectId, limit) as MemoryRow[];
}

export function listAllMemories(projectId?: string): MemoryRow[] {
  if (!projectId) {
    return d().prepare(`SELECT ${MEMORY_COLUMNS} FROM memories ORDER BY id DESC`).all() as MemoryRow[];
  }
  return d()
    .prepare(`SELECT ${MEMORY_COLUMNS} FROM memories WHERE project_id IS NULL OR project_id = ? ORDER BY id DESC`)
    .all(projectId) as MemoryRow[];
}

export function deleteMemory(id: number): void {
  d().prepare('DELETE FROM memories WHERE id = ?').run(id);
}

// ---------- agent_presets（按项目配置的 Agent 预设：提示词 / 工具开关 / 模型参数） ----------

export interface AgentPresetRow {
  id: string;
  projectId: string;
  name: string;
  systemPrompt: string | null;
  /** null = 不限制（受 mode 门槛约束的全部工具） */
  tools: string[] | null;
  model: string | null;
  temperature: number | null;
  maxTokens: number | null;
  isDefault: boolean;
  createdAt: number;
  updatedAt: number;
}

type AgentPresetRawRow = Omit<AgentPresetRow, 'tools' | 'isDefault'> & { toolsJson: string | null; isDefault: number };

function mapPresetRow(row: AgentPresetRawRow): AgentPresetRow {
  const { toolsJson, isDefault, ...rest } = row;
  return { ...rest, tools: toolsJson ? (JSON.parse(toolsJson) as string[]) : null, isDefault: isDefault === 1 };
}

const PRESET_COLUMNS =
  'id, project_id as projectId, name, system_prompt as systemPrompt, tools_json as toolsJson, model, temperature, ' +
  'max_tokens as maxTokens, is_default as isDefault, created_at as createdAt, updated_at as updatedAt';

export interface AgentPresetInput {
  name: string;
  systemPrompt?: string | null;
  tools?: string[] | null;
  model?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
}

export function createAgentPreset(id: string, projectId: string, input: AgentPresetInput, isDefault = false): AgentPresetRow {
  const now = Date.now();
  d()
    .prepare(
      `INSERT INTO agent_presets (id, project_id, name, system_prompt, tools_json, model, temperature, max_tokens, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      projectId,
      input.name.trim().slice(0, 100) || '未命名预设',
      input.systemPrompt?.trim() || null,
      input.tools ? JSON.stringify(input.tools) : null,
      input.model?.trim() || null,
      input.temperature ?? null,
      input.maxTokens ?? null,
      isDefault ? 1 : 0,
      now,
      now,
    );
  return {
    id,
    projectId,
    name: input.name.trim().slice(0, 100) || '未命名预设',
    systemPrompt: input.systemPrompt?.trim() || null,
    tools: input.tools ?? null,
    model: input.model?.trim() || null,
    temperature: input.temperature ?? null,
    maxTokens: input.maxTokens ?? null,
    isDefault,
    createdAt: now,
    updatedAt: now,
  };
}

/** 某项目首次使用预设功能时惰性创建一条全字段为 NULL 的默认预设——语义上等价于改造前的硬编码行为，存量项目无需迁移 */
export function listAgentPresets(projectId: string): AgentPresetRow[] {
  const rows = d().prepare(`SELECT ${PRESET_COLUMNS} FROM agent_presets WHERE project_id = ? ORDER BY created_at ASC`).all(projectId) as AgentPresetRawRow[];
  if (rows.length === 0) {
    const seeded = createAgentPreset(randomUUID(), projectId, { name: '默认' }, true);
    return [seeded];
  }
  return rows.map(mapPresetRow);
}

export function getAgentPreset(id: string): AgentPresetRow | undefined {
  const row = d().prepare(`SELECT ${PRESET_COLUMNS} FROM agent_presets WHERE id = ?`).get(id) as AgentPresetRawRow | undefined;
  return row ? mapPresetRow(row) : undefined;
}

export function getDefaultAgentPreset(projectId: string): AgentPresetRow {
  const presets = listAgentPresets(projectId);
  return presets.find((p) => p.isDefault) ?? presets[0];
}

export function updateAgentPreset(id: string, patch: Partial<AgentPresetInput>): AgentPresetRow | undefined {
  const existing = getAgentPreset(id);
  if (!existing) return undefined;
  const merged: AgentPresetRow = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim().slice(0, 100) || existing.name : existing.name,
    systemPrompt: patch.systemPrompt !== undefined ? (patch.systemPrompt?.trim() || null) : existing.systemPrompt,
    tools: patch.tools !== undefined ? patch.tools : existing.tools,
    model: patch.model !== undefined ? (patch.model?.trim() || null) : existing.model,
    temperature: patch.temperature !== undefined ? patch.temperature : existing.temperature,
    maxTokens: patch.maxTokens !== undefined ? patch.maxTokens : existing.maxTokens,
    updatedAt: Date.now(),
  };
  d()
    .prepare(
      `UPDATE agent_presets SET name = ?, system_prompt = ?, tools_json = ?, model = ?, temperature = ?, max_tokens = ?, updated_at = ? WHERE id = ?`,
    )
    .run(
      merged.name,
      merged.systemPrompt,
      merged.tools ? JSON.stringify(merged.tools) : null,
      merged.model,
      merged.temperature,
      merged.maxTokens,
      merged.updatedAt,
      id,
    );
  return merged;
}

/** 禁止删除项目仅剩的一个预设，保证任何项目至少有一条可用配置 */
export function deleteAgentPreset(id: string): { ok: true } | { ok: false; error: string } {
  const preset = getAgentPreset(id);
  if (!preset) return { ok: false, error: '预设不存在' };
  const siblings = d().prepare('SELECT COUNT(*) as n FROM agent_presets WHERE project_id = ?').get(preset.projectId) as { n: number };
  if (siblings.n <= 1) return { ok: false, error: '不能删除项目仅剩的最后一个预设' };
  const database = d();
  const tx = database.transaction((presetId: string, projectId: string, wasDefault: boolean) => {
    database.prepare('DELETE FROM agent_presets WHERE id = ?').run(presetId);
    database.prepare('UPDATE proposals SET preset_id = NULL WHERE preset_id = ?').run(presetId);
    if (wasDefault) {
      const next = database.prepare('SELECT id FROM agent_presets WHERE project_id = ? ORDER BY created_at ASC LIMIT 1').get(projectId) as
        | { id: string }
        | undefined;
      if (next) database.prepare('UPDATE agent_presets SET is_default = 1 WHERE id = ?').run(next.id);
    }
  });
  tx(id, preset.projectId, preset.isDefault);
  return { ok: true };
}

// ---------- custom_quick_actions（项目级自定义选区快捷指令） ----------

export interface CustomActionRow {
  id: string;
  projectId: string;
  label: string;
  prompt: string;
  needsSelection: boolean;
  sortOrder: number;
  createdAt: number;
}

type CustomActionRawRow = Omit<CustomActionRow, 'needsSelection'> & { needsSelection: number };

function mapCustomActionRow(row: CustomActionRawRow): CustomActionRow {
  return { ...row, needsSelection: row.needsSelection === 1 };
}

const CUSTOM_ACTION_COLUMNS =
  'id, project_id as projectId, label, prompt, needs_selection as needsSelection, sort_order as sortOrder, created_at as createdAt';

export function listCustomActions(projectId: string): CustomActionRow[] {
  return (
    d()
      .prepare(`SELECT ${CUSTOM_ACTION_COLUMNS} FROM custom_quick_actions WHERE project_id = ? ORDER BY sort_order ASC, created_at ASC`)
      .all(projectId) as CustomActionRawRow[]
  ).map(mapCustomActionRow);
}

export function createCustomAction(
  id: string,
  projectId: string,
  input: { label: string; prompt: string; needsSelection?: boolean; sortOrder?: number },
): CustomActionRow {
  const now = Date.now();
  const needsSelection = input.needsSelection ?? true;
  const sortOrder = input.sortOrder ?? 0;
  d()
    .prepare('INSERT INTO custom_quick_actions (id, project_id, label, prompt, needs_selection, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, projectId, input.label.trim().slice(0, 40), input.prompt.trim().slice(0, 2000), needsSelection ? 1 : 0, sortOrder, now);
  return { id, projectId, label: input.label.trim().slice(0, 40), prompt: input.prompt.trim().slice(0, 2000), needsSelection, sortOrder, createdAt: now };
}

export function updateCustomAction(
  id: string,
  patch: Partial<{ label: string; prompt: string; needsSelection: boolean; sortOrder: number }>,
): void {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (patch.label !== undefined) { fields.push('label = ?'); values.push(patch.label.trim().slice(0, 40)); }
  if (patch.prompt !== undefined) { fields.push('prompt = ?'); values.push(patch.prompt.trim().slice(0, 2000)); }
  if (patch.needsSelection !== undefined) { fields.push('needs_selection = ?'); values.push(patch.needsSelection ? 1 : 0); }
  if (patch.sortOrder !== undefined) { fields.push('sort_order = ?'); values.push(patch.sortOrder); }
  if (fields.length === 0) return;
  values.push(id);
  d().prepare(`UPDATE custom_quick_actions SET ${fields.join(', ')} WHERE id = ?`).run(...(values as []));
}

export function deleteCustomAction(id: string): void {
  d().prepare('DELETE FROM custom_quick_actions WHERE id = ?').run(id);
}

// ---------- completion_events（行内自动续写的曝光/采纳/放弃埋点，用于自适应与效果观测） ----------

export type CompletionEvent = 'shown' | 'accepted' | 'dismissed';

export function recordCompletionEvent(projectId: string, event: CompletionEvent, grounded: boolean): void {
  d()
    .prepare('INSERT INTO completion_events (project_id, event, grounded, created_at) VALUES (?, ?, ?, ?)')
    .run(projectId, event, grounded ? 1 : 0, Date.now());
}

export interface CompletionStats {
  shown: number;
  accepted: number;
  dismissed: number;
  acceptanceRate: number;
}

/** 只统计最近 sinceMs 内的曝光，太老的样本对「当前该不该更保守」没有参考价值 */
export function getCompletionStats(projectId: string, sinceMs: number): CompletionStats {
  const row = d()
    .prepare(
      `SELECT
         SUM(CASE WHEN event = 'shown' THEN 1 ELSE 0 END) as shown,
         SUM(CASE WHEN event = 'accepted' THEN 1 ELSE 0 END) as accepted,
         SUM(CASE WHEN event = 'dismissed' THEN 1 ELSE 0 END) as dismissed
       FROM completion_events WHERE project_id = ? AND created_at >= ?`,
    )
    .get(projectId, sinceMs) as { shown: number | null; accepted: number | null; dismissed: number | null };
  const shown = row.shown ?? 0;
  const accepted = row.accepted ?? 0;
  const dismissed = row.dismissed ?? 0;
  return { shown, accepted, dismissed, acceptanceRate: shown > 0 ? accepted / shown : 0 };
}

// ---------- document_snapshots（正文版本历史：自动快照 + 手动命名快照） ----------

/** 自动快照最多保留这么多条，命名（手动）快照不受此上限约束 */
const AUTO_SNAPSHOT_CAP = 50;

export interface DocumentSnapshotListRow {
  id: number;
  source: string | null;
  format: string | null;
  chunks: number;
  label: string | null;
  createdAt: number;
}

export interface DocumentSnapshotRow extends DocumentSnapshotListRow {
  html: string;
}

export function createDocumentSnapshot(
  projectId: string,
  input: { html: string; source?: string | null; format?: string | null; chunks?: number },
  label?: string,
): DocumentSnapshotRow {
  const now = Date.now();
  const row = {
    projectId,
    html: input.html,
    source: input.source ?? null,
    format: input.format ?? null,
    chunks: input.chunks ?? 0,
    label: label?.trim() || null,
    createdAt: now,
  };
  const info = d()
    .prepare(
      'INSERT INTO document_snapshots (project_id, html, source, format, chunks, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(row.projectId, row.html, row.source, row.format, row.chunks, row.label, row.createdAt);
  // 只裁剪没打标签的自动快照，手动保存的版本用户自己管理，永不被自动清理
  d()
    .prepare(
      `DELETE FROM document_snapshots WHERE project_id = ? AND label IS NULL AND id NOT IN (
         SELECT id FROM document_snapshots WHERE project_id = ? AND label IS NULL ORDER BY created_at DESC LIMIT ?
       )`,
    )
    .run(projectId, projectId, AUTO_SNAPSHOT_CAP);
  return { id: Number(info.lastInsertRowid), ...row };
}

/** 最近一条快照的 html，供自动快照前判断"内容有没有变"，避免每次自动保存都白存一份重复的 */
export function latestDocumentSnapshotHtml(projectId: string): { html: string; createdAt: number } | undefined {
  return d()
    .prepare('SELECT html, created_at as createdAt FROM document_snapshots WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
    .get(projectId) as { html: string; createdAt: number } | undefined;
}

export function listDocumentSnapshots(projectId: string): DocumentSnapshotListRow[] {
  return d()
    .prepare(
      'SELECT id, source, format, chunks, label, created_at as createdAt FROM document_snapshots WHERE project_id = ? ORDER BY created_at DESC',
    )
    .all(projectId) as DocumentSnapshotListRow[];
}

export function getDocumentSnapshot(projectId: string, id: number): DocumentSnapshotRow | undefined {
  return d()
    .prepare(
      'SELECT id, html, source, format, chunks, label, created_at as createdAt FROM document_snapshots WHERE project_id = ? AND id = ?',
    )
    .get(projectId, id) as DocumentSnapshotRow | undefined;
}

export function deleteDocumentSnapshot(projectId: string, id: number): void {
  d().prepare('DELETE FROM document_snapshots WHERE project_id = ? AND id = ?').run(projectId, id);
}

// ---------- project_style_guide + glossary_terms（项目级写作风格与术语表，注入续写/Agent 的系统提示） ----------

export function getStyleGuide(projectId: string): string {
  const row = d().prepare('SELECT content FROM project_style_guide WHERE project_id = ?').get(projectId) as
    | { content: string }
    | undefined;
  return row?.content ?? '';
}

export function setStyleGuide(projectId: string, content: string): void {
  d()
    .prepare(
      `INSERT INTO project_style_guide (project_id, content, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    )
    .run(projectId, content, Date.now());
}

export interface GlossaryTermRow {
  id: string;
  term: string;
  definition: string;
  createdAt: number;
}

export function listGlossaryTerms(projectId: string): GlossaryTermRow[] {
  return d()
    .prepare('SELECT id, term, definition, created_at as createdAt FROM glossary_terms WHERE project_id = ? ORDER BY term ASC')
    .all(projectId) as GlossaryTermRow[];
}

export function addGlossaryTerm(id: string, projectId: string, term: string, definition: string): GlossaryTermRow {
  const createdAt = Date.now();
  d()
    .prepare('INSERT INTO glossary_terms (id, project_id, term, definition, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, projectId, term, definition, createdAt);
  return { id, term, definition, createdAt };
}

export function updateGlossaryTerm(id: string, projectId: string, patch: { term?: string; definition?: string }): void {
  if (patch.term !== undefined) d().prepare('UPDATE glossary_terms SET term = ? WHERE id = ? AND project_id = ?').run(patch.term, id, projectId);
  if (patch.definition !== undefined)
    d().prepare('UPDATE glossary_terms SET definition = ? WHERE id = ? AND project_id = ?').run(patch.definition, id, projectId);
}

export function deleteGlossaryTerm(id: string, projectId: string): void {
  d().prepare('DELETE FROM glossary_terms WHERE id = ? AND project_id = ?').run(id, projectId);
}

/**
 * 拼出注入续写 / Agent 系统提示的项目上下文块；风格与术语表都为空时返回空串，
 * 调用方按空串跳过注入，不给提示词平添一段没用的空标题。
 */
export function buildProjectContextPrompt(projectId: string): string {
  const style = getStyleGuide(projectId).trim();
  const terms = listGlossaryTerms(projectId);
  const parts: string[] = [];
  if (style) parts.push(`写作风格要求：\n${style}`);
  if (terms.length > 0) {
    parts.push(`项目术语表（术语的写法与含义须与此保持一致）：\n${terms.map((t) => `- ${t.term}：${t.definition}`).join('\n')}`);
  }
  return parts.join('\n\n');
}
