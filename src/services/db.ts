import Database from 'better-sqlite3';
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
      source TEXT NOT NULL,
      project_id TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (source, project_id)
    );
    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  return db;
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
    database.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
  });
  tx(id);
}

// ---------- sessions ----------

export interface SessionRow {
  id: string;
  projectId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

export function createSession(id: string, projectId: string, title = '未命名会话'): SessionRow {
  const now = Date.now();
  d()
    .prepare('INSERT INTO sessions (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, projectId, title, now, now);
  return { id, projectId, title, createdAt: now, updatedAt: now };
}

export function touchSession(id: string): void {
  d().prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(Date.now(), id);
}

export function getSession(id: string): SessionRow | undefined {
  const row = d()
    .prepare('SELECT id, project_id as projectId, title, created_at as createdAt, updated_at as updatedAt FROM sessions WHERE id = ?')
    .get(id) as SessionRow | undefined;
  return row;
}

export function listSessions(projectId: string, limit = 50): SessionRow[] {
  return d()
    .prepare(
      'SELECT id, project_id as projectId, title, created_at as createdAt, updated_at as updatedAt FROM sessions WHERE project_id = ? ORDER BY updated_at DESC LIMIT ?',
    )
    .all(projectId, limit) as SessionRow[];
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

export function listMessages(sessionId: string, limit = 200): MessageRow[] {
  const rows = d()
    .prepare(
      'SELECT id, session_id as sessionId, turn_id as turnId, role, content, sources_json as sourcesJson, created_at as createdAt FROM messages WHERE session_id = ? ORDER BY id ASC LIMIT ?',
    )
    .all(sessionId, limit) as Array<Omit<MessageRow, 'sources'> & { sourcesJson: string | null }>;
  return rows.map((r) => ({
    ...r,
    sources: r.sourcesJson ? (JSON.parse(r.sourcesJson) as RetrievedChunk[]) : [],
  }));
}

// ---------- proposals (审阅决策，用于 reject 理由回灌) ----------

export function saveProposal(sessionId: string, turnId: string, edit: EditProposal): void {
  d()
    .prepare('INSERT OR REPLACE INTO proposals (id, session_id, turn_id, edit_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(edit.id, sessionId, turnId, JSON.stringify(edit), 'pending', Date.now());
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

// ---------- documents（版本号用于给引用来源打「已更新」标记） ----------

export interface DocumentRow {
  source: string;
  projectId: string;
  version: number;
  updatedAt: number;
}

/** 每次成功入库（新建或重新入库同名来源）调用一次，版本号 +1 */
export function touchDocument(source: string, projectId: string): DocumentRow {
  const database = d();
  const existing = database
    .prepare('SELECT source, project_id as projectId, version, updated_at as updatedAt FROM documents WHERE source = ? AND project_id = ?')
    .get(source, projectId) as DocumentRow | undefined;
  const now = Date.now();
  if (existing) {
    const version = existing.version + 1;
    database.prepare('UPDATE documents SET version = ?, updated_at = ? WHERE source = ? AND project_id = ?').run(version, now, source, projectId);
    return { source, projectId, version, updatedAt: now };
  }
  database.prepare('INSERT INTO documents (source, project_id, version, updated_at) VALUES (?, ?, 1, ?)').run(source, projectId, now);
  return { source, projectId, version: 1, updatedAt: now };
}

export function listDocuments(projectId: string): DocumentRow[] {
  return d()
    .prepare('SELECT source, project_id as projectId, version, updated_at as updatedAt FROM documents WHERE project_id = ?')
    .all(projectId) as DocumentRow[];
}

export function getDocumentVersion(source: string, projectId: string): number {
  const row = d().prepare('SELECT version FROM documents WHERE source = ? AND project_id = ?').get(source, projectId) as
    | { version: number }
    | undefined;
  return row?.version ?? 1;
}

export function deleteDocument(source: string, projectId: string): void {
  d().prepare('DELETE FROM documents WHERE source = ? AND project_id = ?').run(source, projectId);
}

// ---------- memories（跨会话的长期记忆：用户偏好 / reject 理由） ----------

export interface MemoryRow {
  id: number;
  kind: string;
  content: string;
  createdAt: number;
}

export function addMemory(kind: string, content: string): void {
  const trimmed = content.trim();
  if (!trimmed) return;
  d().prepare('INSERT INTO memories (kind, content, created_at) VALUES (?, ?, ?)').run(kind, trimmed.slice(0, 500), Date.now());
}

/** 按时间倒序取最近的记忆条目，直接注入系统提示词（无向量检索——条目量小，全量近因即可覆盖大多数场景） */
export function recentMemories(limit = config.sqlite.maxMemories): MemoryRow[] {
  return d().prepare('SELECT id, kind, content, created_at as createdAt FROM memories ORDER BY id DESC LIMIT ?').all(limit) as MemoryRow[];
}

export function listAllMemories(): MemoryRow[] {
  return d().prepare('SELECT id, kind, content, created_at as createdAt FROM memories ORDER BY id DESC').all() as MemoryRow[];
}

export function deleteMemory(id: number): void {
  d().prepare('DELETE FROM memories WHERE id = ?').run(id);
}
