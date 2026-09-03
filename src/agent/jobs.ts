import { randomUUID } from 'node:crypto';

import { logger } from '../logger.js';
import {
  appendMessage,
  cancelQueuedJob,
  createJob,
  createSession,
  finishJob,
  getJob,
  listJobs,
  markInterruptedJobs,
  markJobRunning,
  recordTokenUsage,
  saveProposal,
  touchSession,
  type AgentJobRow,
} from '../services/db.js';
import { runAgent } from './loop.js';
import type { AgentEvent, DocBlock } from './types.js';

/**
 * 后台作业：把 Agent 从「绑在一个 HTTP 连接上」解耦成「绑在一条 job 记录上」。
 *
 * 现有的 /agent 是同步 SSE——关掉页面这轮就没了，所以它只能承接"改这一段"这类小任务。
 * 而知识库工作台最有价值的活恰恰是重活：「按新版术语表把这份 80 页报告全文对齐」。
 * 这里让任务活在 SQLite 里：用户可以关页面、可以稍后回来，跑完的结果是一批待审提案，
 * 落在与前台会话完全相同的 proposals 表里，因此审阅流、改动地图、提案落位打分全部原样复用。
 *
 * 刻意**不做**分布式队列：单进程串行足够，且与仓库既有的"同项目任务串行"（正文重索引）
 * 是同一套心智。跨进程调度要引入的运维复杂度，远超过它在这个场景里能换来的东西。
 */

/** 每个项目一条串行链：同一份文档上并发跑两个改写任务，提案会互相打架 */
const chains = new Map<string, Promise<void>>();
/** 正在跑的任务 -> 它的中断句柄 */
const running = new Map<string, AbortController>();

export interface CreateJobInput {
  projectId: string;
  instruction: string;
  blocks: DocBlock[];
  presetId?: string;
}

/**
 * 建任务并排进该项目的队列。立即返回，不等它跑完。
 *
 * 任务自带一个正式会话：跑出来的提案、轨迹、最终回答都落在会话里，
 * 用户回来时能像打开任何一段对话那样打开它，而不是面对一堆没有上下文的孤立提案。
 */
export function enqueueJob(input: CreateJobInput): AgentJobRow {
  const jobId = randomUUID();
  const sessionId = randomUUID();
  const title = input.instruction.slice(0, 40) || '后台任务';
  createSession(sessionId, input.projectId, title);
  // turnId 用 jobId：提案与用户消息靠它关联，编辑评测集正是按 (turn_id, role='user') 找回
  // "当初那句指令"的。不带 turnId 的话，后台任务产出的提案永远进不了基线。
  appendMessage(sessionId, 'user', input.instruction, jobId);

  const job = createJob(jobId, input.projectId, sessionId, input.instruction, input.blocks, input.presetId);

  const prev = chains.get(input.projectId) ?? Promise.resolve();
  const next = prev.then(() => runJob(jobId)).catch((err) => {
    // runJob 内部已经把失败写进了 job 记录；这里只是不让一条失败链拖垮后续任务
    logger.error(`[jobs] 任务链异常：${err instanceof Error ? err.message : String(err)}`);
  });
  chains.set(input.projectId, next);
  return job;
}

async function runJob(jobId: string): Promise<void> {
  const job = getJob(jobId);
  // 排队期间被取消了：队列不做删除，跑到它的时候直接跳过
  if (!job || job.status !== 'queued') return;

  const controller = new AbortController();
  running.set(jobId, controller);
  markJobRunning(jobId);

  let edits = 0;
  let usageModel = '';
  const emit = (event: AgentEvent): void => {
    if (event.type === 'meta') usageModel = event.model;
    if (event.type === 'edit') {
      edits++;
      // 与前台 /agent 走同一条持久化路径，编辑器那边不需要为"后台产出的提案"写第二套加载逻辑
      saveProposal(job.sessionId, jobId, event.edit, job.presetId ?? undefined);
    }
    // 后台任务恰恰是最该记账的：它跑得久、用户看不见，不落库就永远不知道它花了多少
    if (event.type === 'usage') {
      recordTokenUsage(job.projectId, 'job', usageModel, event.promptTokens, event.completionTokens);
    }
  };

  try {
    const result = await runAgent(
      {
        projectId: job.projectId,
        message: job.instruction,
        mode: 'agent',
        blocks: job.blocks,
        presetId: job.presetId ?? undefined,
        sessionId: job.sessionId,
      },
      emit,
      controller.signal,
    );
    appendMessage(job.sessionId, 'assistant', result.answer, jobId, result.sources);
    touchSession(job.sessionId);
    finishJob(jobId, controller.signal.aborted ? 'cancelled' : 'done', { steps: result.steps, edits });
    logger.info(`[jobs] ${jobId} 完成：${result.steps} 步 / ${edits} 处提案`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // 用户主动取消不算失败——把它记成 failed 会让任务列表看起来全是错误
    finishJob(jobId, controller.signal.aborted ? 'cancelled' : 'failed', { edits, error: message });
    logger.error(`[jobs] ${jobId} 失败：${message}`);
  } finally {
    running.delete(jobId);
  }
}

/** 取消：已在跑的中断上游 LLM 请求，还在排队的直接标记掉 */
export function cancelJob(jobId: string): boolean {
  const controller = running.get(jobId);
  if (controller) {
    controller.abort();
    return true;
  }
  return cancelQueuedJob(jobId);
}

export function listProjectJobs(projectId: string, limit?: number): AgentJobRow[] {
  return listJobs(projectId, limit);
}

export function getJobById(jobId: string): AgentJobRow | null {
  return getJob(jobId);
}

/**
 * 进程启动时调用：把上次残留的 running / queued 标成 interrupted。
 * 见 markInterruptedJobs 的说明——这里刻意不自动续跑。
 */
export function recoverJobsOnBoot(): void {
  const n = markInterruptedJobs();
  if (n > 0) logger.warn(`[jobs] ${n} 个任务在上次进程退出时被打断，已标记为「已中断」，需要时请重新发起`);
}
