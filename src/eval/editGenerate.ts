import { listDecidedProposals } from '../services/db.js';
import type { EditCase, EditDataset } from './editTypes.js';

/**
 * 从「人已经表过态」的提案沉淀出编辑评测集。
 *
 * 不调用 LLM——这里没有出题环节。检索评测要反向出题（从分块生成问题），
 * 编辑评测的题目本来就存在：用户当初说了什么、Agent 提了什么、人点了采纳还是拒绝，
 * 三样都在 proposals / messages 表里躺着，缺的只是把它们捞出来固化成基线。
 */
export interface GenerateEditOptions {
  projectId: string;
  projectName?: string;
  limit?: number;
  /** 只保留填了拒绝理由的反例：没写理由的 reject 常常只是"我改主意了"，噪声大 */
  requireRejectReason?: boolean;
}

export function generateEditDataset(opts: GenerateEditOptions): EditDataset {
  const rows = listDecidedProposals(opts.projectId, opts.limit ?? 500);
  const cases: EditCase[] = [];

  for (const row of rows) {
    // 没有指令就无从回放：这一轮的输入丢了，题目不成立
    if (!row.userMessage.trim()) continue;
    // 原文块为空的提案（凭空生成整篇文档那种）不适合当单块回放的题目
    if (row.edit.kind !== 'insert' && !row.edit.blockText.trim()) continue;
    if (opts.requireRejectReason && row.status === 'rejected' && !row.rejectReason?.trim()) continue;

    cases.push({
      id: row.id,
      instruction: row.userMessage.trim(),
      blockText: row.edit.blockText,
      kind: row.edit.kind,
      find: row.edit.find,
      replacement: row.edit.replacement,
      reason: row.edit.reason,
      verdict: row.status,
      rejectReason: row.rejectReason?.trim() || undefined,
      presetId: row.presetId ?? undefined,
      createdAt: row.createdAt,
    });
  }

  // 按时间正序写盘：数据集是给人看的，时间乱序会让 diff 难读
  cases.sort((a, b) => a.createdAt - b.createdAt);

  return {
    projectId: opts.projectId,
    projectName: opts.projectName,
    generatedAt: new Date().toISOString(),
    cases,
  };
}
