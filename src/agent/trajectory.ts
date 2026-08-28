import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { logger } from '../logger.js';

/**
 * 轨迹（Trajectory）——一次问答里「模型到底看到了什么」的追加式事件日志。
 *
 * 形态参照 DeepSeek Harness 的 session log：**只追加、带序号、类型封闭**，每条事件都标注
 * 它与模型上下文的关系（surface），压缩/截断不删除历史而是把旧条目「遮蔽」（shadowed），
 * 于是「这条资料到底进没进 prompt」「被谁替换掉的」事后仍然可查。
 *
 * 与既有的 RetrieveTrace 的分工：RetrieveTrace 只回答「召回这一步的统计指标」，
 * 轨迹回答「整轮的因果链」——改写、召回、哪些块被拼进上下文、发出去的请求长什么样、
 * 模型思考了多少、用了多少 token。前者是一张卡片，后者是可导出、可重放的数据。
 */

/** 落盘格式版本：JSONL 首行 header 带上它，将来改结构时老文件仍可辨识 */
export const TRAJECTORY_FORMAT_VERSION = 1;

/**
 * 事件与模型上下文的关系：
 * - current：本轮真的进了模型上下文
 * - shadowed：曾经属于上下文，但被压缩/截断替换掉了（保留可查，不参与重放）
 * - log-only：从未进入上下文的观测数据（耗时、统计、被阈值丢掉的候选）
 */
export type TrajectorySurface = 'current' | 'shadowed' | 'log-only';

/** 封闭事件表：新增类型必须同步 web/src/types/agent.ts 的镜像定义 */
export type TrajectoryEventType =
  | 'turn_start'
  | 'user_message'
  | 'system_prompt'
  | 'history_injection'
  | 'query_rewrite'
  | 'retrieval'
  | 'context_injection'
  | 'model_request'
  | 'reasoning'
  | 'assistant_message'
  | 'usage'
  | 'compaction'
  | 'turn_end'
  | 'error';

export interface TrajectoryEvent {
  /** 在本会话日志内的位置，从 1 开始，永不复用 */
  seq: number;
  ts: number;
  /** 所属轮次；一个会话的日志里多轮事件按 seq 连续追加 */
  turnId: string;
  type: TrajectoryEventType;
  surface: TrajectorySurface;
  payload: Record<string, unknown>;
}

/** 会话级元信息，与事件流分开存放（存储关注点，不是对话内容） */
export interface TrajectoryHeader {
  version: number;
  sessionId: string;
  /** 工作区：这里是检索所在的项目桶 id */
  workspace: string;
  createdAt: number;
  /**
   * 血缘：本轮从哪儿分叉而来。重新生成（regenerate）等价于 fork——
   * 不标出来的话，分叉出的会话里「继承的历史」和「本轮新产生的」根本分不开。
   */
  lineage: { parentTurnId: string | null; reason: 'root' | 'regenerate' };
  /** seed 边界：seq <= 该值的事件是继承来的历史，之后的才是本轮现场产生的 */
  seedBoundary: number;
}

/** 一条轨迹的完整快照（header + 事件流），也是 /trajectories/:id 的返回体 */
export interface Trajectory {
  header: TrajectoryHeader;
  events: TrajectoryEvent[];
}

/** payload 里正文类字段的截断上限：轨迹是给人看和导出的，不该把整篇资料抄两遍 */
const PREVIEW_CHARS = 400;

export function preview(text: string, max = PREVIEW_CHARS): { preview: string; chars: number; truncated: boolean } {
  const chars = text.length;
  return { preview: text.slice(0, max), chars, truncated: chars > max };
}

/**
 * 单轮的轨迹记录器。只追加，不修改已写入事件的内容——唯一允许的「回改」是
 * shadow()：把区间内事件的 surface 改成 shadowed，语义等同 Harness 的
 * `{ op: 'replace', start, end }` 压缩记录，并且会再补一条 compaction 事件说明缘由。
 */
export class TrajectoryRecorder {
  readonly header: TrajectoryHeader;
  readonly turnId: string;
  private readonly log: TrajectoryEvent[] = [];
  private readonly sink?: (event: TrajectoryEvent) => void;
  private seq: number;

  constructor(options: {
    sessionId?: string;
    workspace: string;
    turnId?: string;
    parentTurnId?: string | null;
    /** 续写已有会话时传入上一轮的末尾 seq，保证同一会话内 seq 单调递增 */
    startSeq?: number;
    /** 每条事件产生时的旁路（用于 SSE 实时推送给前端） */
    onEvent?: (event: TrajectoryEvent) => void;
  }) {
    const parentTurnId = options.parentTurnId ?? null;
    this.turnId = options.turnId || randomUUID();
    this.seq = Math.max(0, options.startSeq ?? 0);
    this.sink = options.onEvent;
    this.header = {
      version: TRAJECTORY_FORMAT_VERSION,
      sessionId: options.sessionId || randomUUID(),
      workspace: options.workspace,
      createdAt: Date.now(),
      lineage: { parentTurnId, reason: parentTurnId ? 'regenerate' : 'root' },
      seedBoundary: this.seq,
    };
  }

  record(type: TrajectoryEventType, payload: Record<string, unknown>, surface: TrajectorySurface = 'current'): TrajectoryEvent {
    const event: TrajectoryEvent = { seq: ++this.seq, ts: Date.now(), turnId: this.turnId, type, surface, payload };
    this.log.push(event);
    this.sink?.(event);
    return event;
  }

  /** 标记 seed 边界：调用点之前记录的都算继承历史，之后才是本轮现场 */
  markSeedBoundary(): void {
    this.header.seedBoundary = this.seq;
  }

  /**
   * 压缩：把 [start, end] 区间内的事件遮蔽掉，而不是删除。
   * 前端渲染时它们仍在时间线上，只是灰掉并标注「已被替换」。
   */
  shadow(start: number, end: number, reason: string): void {
    let shadowed = 0;
    for (const event of this.log) {
      if (event.seq >= start && event.seq <= end && event.surface === 'current') {
        event.surface = 'shadowed';
        shadowed += 1;
      }
    }
    if (shadowed > 0) this.record('compaction', { op: 'replace', start, end, shadowed, reason }, 'log-only');
  }

  get lastSeq(): number {
    return this.seq;
  }

  events(): TrajectoryEvent[] {
    return this.log;
  }

  snapshot(): Trajectory {
    return { header: this.header, events: this.log };
  }
}

/* ---------------------------------------------------------------- 落盘 ---- */

/** 一个会话一个 JSONL 文件：首行是 header，其后每行一条事件，可直接 tail / grep / 手工修 */
const TRAJECTORY_DIR = resolve(process.cwd(), 'data', 'trajectories');

function fileOf(sessionId: string): string {
  // sessionId 会拼进路径，只允许 uuid 类字符，避免 ../ 穿越
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) throw new Error('非法的 sessionId');
  return join(TRAJECTORY_DIR, `${sessionId}.jsonl`);
}

/**
 * 追加落盘。整条链路都不该因为写日志失败而中断问答，因此这里吞掉异常只记 warn。
 * 同一会话的多轮共享一个文件：header 只在文件首次创建时写一次。
 */
export function persistTrajectory(trajectory: Trajectory): void {
  try {
    const file = fileOf(trajectory.header.sessionId);
    mkdirSync(dirname(file), { recursive: true });
    const lines: string[] = [];
    if (!existsSync(file)) lines.push(JSON.stringify({ record: 'header', ...trajectory.header }));
    for (const event of trajectory.events) lines.push(JSON.stringify(event));
    appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
  } catch (err) {
    logger.warn(`[trajectory] 写入失败：${err instanceof Error ? err.message : String(err)}`);
  }
}

export interface TrajectorySummary {
  sessionId: string;
  createdAt: number;
  updatedAt: number;
  events: number;
  bytes: number;
}

export function listTrajectories(limit = 50): TrajectorySummary[] {
  if (!existsSync(TRAJECTORY_DIR)) return [];
  const files = readdirSync(TRAJECTORY_DIR).filter((name) => name.endsWith('.jsonl'));
  const summaries = files.map((name) => {
    const file = join(TRAJECTORY_DIR, name);
    const stat = statSync(file);
    const parsed = readTrajectory(name.replace(/\.jsonl$/, ''));
    return {
      sessionId: name.replace(/\.jsonl$/, ''),
      createdAt: parsed?.header.createdAt ?? stat.birthtimeMs,
      updatedAt: stat.mtimeMs,
      events: parsed?.events.length ?? 0,
      bytes: stat.size,
    };
  });
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
}

/** 读回一条完整轨迹；坏行（半截写入、手工改坏）跳过而不是整份作废 */
export function readTrajectory(sessionId: string): Trajectory | null {
  const file = fileOf(sessionId);
  if (!existsSync(file)) return null;
  let header: TrajectoryHeader | null = null;
  const events: TrajectoryEvent[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as (TrajectoryHeader & { record?: string }) | TrajectoryEvent;
      if ((parsed as { record?: string }).record === 'header') header = parsed as TrajectoryHeader;
      else events.push(parsed as TrajectoryEvent);
    } catch {
      continue;
    }
  }
  if (!header) return null;
  return { header, events };
}

export function readTrajectoryRaw(sessionId: string): string | null {
  const file = fileOf(sessionId);
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}
