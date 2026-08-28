import { initDb, getProject, listProjects } from '../services/db.js';

export interface ParsedArgs {
  flags: Record<string, string>;
  bools: Set<string>;
  positional: string[];
}

/** 极简参数解析：`--key value` 收进 flags，`--key`（后面不跟值）收进 bools */
export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string> = {};
  const bools = new Set<string>();
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      positional.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      bools.add(key);
    } else {
      flags[key] = next;
      i++;
    }
  }
  return { flags, bools, positional };
}

export interface ResolvedProject {
  id: string;
  name?: string;
}

/**
 * 解析评测目标项目：可传项目 id，也可传项目名（测试项目A 这种更好记）。
 * 不传时若库里只有一个项目就直接用它，多个则报错并列出候选，避免默认评测跑错语料。
 */
export function resolveProject(input: string | undefined): ResolvedProject {
  initDb();
  // CLI 入库（src/ingest.ts 的 CLI_PROJECT_ID）不建 projects 行，但 Weaviate 里确实有这批数据
  if (input === 'cli') return { id: 'cli', name: 'CLI 入库' };

  const projects = listProjects();
  if (input) {
    const byId = getProject(input);
    if (byId) return { id: byId.id, name: byId.name };
    const byName = projects.filter((p) => p.name === input);
    if (byName.length === 1) return { id: byName[0].id, name: byName[0].name };
    if (byName.length > 1) {
      throw new Error(`[eval] 项目名 "${input}" 对应多个项目，请改用 id：\n${projects.map((p) => `  ${p.id}  ${p.name}`).join('\n')}`);
    }
    // 库里没有但 Weaviate 里可能有（例如手工指定的 projectId），放行并提示
    return { id: input };
  }

  if (projects.length === 1) return { id: projects[0].id, name: projects[0].name };
  if (projects.length === 0) {
    throw new Error('[eval] 本地没有任何项目，请先在前端创建项目并上传文档，或用 --project cli 评测 CLI 入库的数据');
  }
  throw new Error(
    `[eval] 有多个项目，请用 --project 指定其一：\n${projects.map((p) => `  ${p.id}  ${p.name}`).join('\n')}\n  cli${' '.repeat(35)}CLI 入库`,
  );
}
