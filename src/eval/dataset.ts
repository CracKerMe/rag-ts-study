import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EvalCase, EvalDataset } from './types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 数据集按项目分文件存放；基线文件含语料原文摘录，默认被 .gitignore 忽略，仅在确认语料允许再分发时才纳入版本管理 */
export const DATASET_DIR = path.join(ROOT, 'eval', 'datasets');

export function datasetPathFor(projectId: string): string {
  // projectId 可能是 uuid 或 'cli'，都能直接当文件名；仅防御路径分隔符
  return path.join(DATASET_DIR, `${projectId.replace(/[/\\]/g, '_')}.json`);
}

/** 读取数据集；兼容「裸用例数组」的旧格式（此时 projectId 由调用方补齐） */
export async function loadDataset(filePath: string, fallbackProjectId?: string): Promise<EvalDataset> {
  const raw = JSON.parse(await readFile(filePath, 'utf-8')) as EvalDataset | EvalCase[];
  if (Array.isArray(raw)) {
    if (!fallbackProjectId) {
      throw new Error(`[eval] ${filePath} 是旧的裸数组格式，请用 --project 指定评测目标项目`);
    }
    return { projectId: fallbackProjectId, cases: raw };
  }
  if (!raw.projectId && !fallbackProjectId) {
    throw new Error(`[eval] ${filePath} 缺少 projectId 字段，请补上或用 --project 指定`);
  }
  assertNotLegacyGold(filePath, raw);
  return { ...raw, projectId: raw.projectId || fallbackProjectId! };
}

/**
 * gold 从「文件名」换成了 docId（解析后文本的 sha256）。老数据集里全是文件名，
 * 拿去评测只会得到一个 0 命中率的假结论——与其静默跑出误导性的数字，不如直接报错。
 */
function assertNotLegacyGold(filePath: string, dataset: EvalDataset): void {
  const legacy = dataset.cases.some((c) => c.gold && !c.gold.docId && 'source' in (c.gold as object));
  if (legacy) {
    throw new Error(
      `[eval] ${filePath} 是按文件名记 gold 的旧格式（现已改为 docId）。` +
        '知识库重新入库后请跑 npm run eval:gen 重新生成数据集。',
    );
  }
}

export async function saveDataset(filePath: string, dataset: EvalDataset): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(dataset, null, 2)}\n`, 'utf-8');
}
