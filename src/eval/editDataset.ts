import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { EditDataset } from './editTypes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 与检索基线并列存放，作为本地「编辑口味」的版本化记录；含使用记录摘录，默认被 .gitignore 忽略，不随仓库分发 */
export const EDIT_DATASET_DIR = path.join(ROOT, 'eval', 'edits');

export function editDatasetPathFor(projectId: string): string {
  return path.join(EDIT_DATASET_DIR, `${projectId.replace(/[/\\]/g, '_')}.json`);
}

export async function loadEditDataset(filePath: string): Promise<EditDataset> {
  const raw = JSON.parse(await readFile(filePath, 'utf-8')) as EditDataset;
  if (!Array.isArray(raw?.cases)) throw new Error(`[eval:edit] ${filePath} 不是合法的编辑评测集`);
  return raw;
}

export async function saveEditDataset(filePath: string, dataset: EditDataset): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(dataset, null, 2)}\n`, 'utf-8');
}
