/**
 * 外部工具自检：pnpm check:tools
 *
 * 脚本不叫 doctor：pnpm 自带同名的内置命令，`pnpm doctor` 不会执行到 package.json 的 scripts。
 *
 * 不导入 src/config.ts——它要求 EMBEDDING_* / LLM_* 必填，而第一次克隆仓库的人往往还没填 .env，
 * 却最需要先确认 Poppler / Tesseract 有没有装好。这里只读 .env 里与外部工具相关的变量，缺省值与
 * config.ts 保持一致。
 */
import 'dotenv/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  EXTERNAL_TOOLS,
  missingBinaryHint,
  platformLabel,
  type ExternalTool,
} from '../services/externalTools.js';

const execFileAsync = promisify(execFile);

const ORDER: ExternalTool[] = ['pdftotext', 'pdfinfo', 'pdftoppm', 'tesseract'];

function configuredBin(tool: ExternalTool): string {
  const meta = EXTERNAL_TOOLS[tool];
  const raw = process.env[meta.envVar];
  return raw === undefined || raw.trim() === '' ? meta.defaultBin : raw.trim();
}

function firstLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean)
      ?.slice(0, 100) ?? ''
  );
}

/** 用 `-v` 探测：Poppler 工具与 Tesseract 都支持；有的版本打印到 stderr 且退出码非 0，所以只要输出了版本信息就算可用 */
async function probe(bin: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, ['-v'], { timeout: 5000, maxBuffer: 1024 * 1024 });
    return { ok: true, detail: firstLine(stderr) || firstLine(stdout) || '已找到（未输出版本号）' };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
    if (e.code === 'ENOENT') return { ok: false, detail: '未找到' };
    const detail = firstLine(e.stderr ?? '') || firstLine(e.stdout ?? '');
    if (detail) return { ok: true, detail };
    return { ok: false, detail: e.message };
  }
}

const ocrEnabled = !['0', 'false'].includes((process.env.OCR_ENABLED ?? 'true').trim().toLowerCase());
const needed = (tool: ExternalTool): boolean => (tool === 'pdftotext' || tool === 'pdfinfo' ? true : ocrEnabled);

console.log(`平台：${platformLabel()} · ${process.platform}/${process.arch}`);
console.log('说明：外部工具的安装步骤当前只在 macOS 实测；Windows / Linux 为兼容方案，见 docs/platform-support.md');
console.log(`OCR：${ocrEnabled ? '已启用（OCR_ENABLED 未关闭）' : '已关闭（OCR_ENABLED=false），不检查 pdftoppm / tesseract'}\n`);

let missingNeeded = 0;
for (const tool of ORDER) {
  const meta = EXTERNAL_TOOLS[tool];
  const bin = configuredBin(tool);
  const required = needed(tool);
  const result = await probe(bin);
  console.log(`${required ? '[需要]' : '[可跳过]'} ${tool}  ${meta.envVar}=${bin}`);
  console.log(`         ${result.ok ? '✓' : '✗'} ${result.detail}  · ${meta.neededWhen}`);
  if (!result.ok) {
    if (required) {
      missingNeeded++;
      console.log(`         → ${missingBinaryHint(tool)}`);
    } else {
      console.log('         → 当前 OCR 已关闭，不会调用它；需要 OCR 时再安装并开启 OCR_ENABLED');
    }
  }
}

console.log('');
if (missingNeeded === 0) {
  console.log('结论：当前启用的功能所需的外部工具都已就绪。');
} else {
  console.log(
    `结论：还有 ${missingNeeded} 个当前启用功能所需的外部工具不可用（见上方 → 提示）。` +
      '只处理 .md / .txt / .docx / .html / .csv / .xml 时不需要任何外部工具。',
  );
  process.exitCode = 1;
}
