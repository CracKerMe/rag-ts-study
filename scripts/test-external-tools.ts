import assert from 'node:assert/strict';
import {
  EXTERNAL_TOOLS,
  missingBinaryHint,
  platformKind,
  platformLabel,
  type ExternalTool,
} from '../src/services/externalTools.js';

const tools: ExternalTool[] = ['pdftotext', 'pdfinfo', 'pdftoppm', 'tesseract'];
const platforms = ['darwin', 'win32', 'linux', 'freebsd'] as const;

// 平台归类与标签：macOS 标为已实测，其他系统明确标为兼容 / 未验证
assert.equal(platformKind('darwin'), 'macos');
assert.equal(platformKind('win32'), 'windows');
assert.equal(platformKind('linux'), 'linux');
assert.equal(platformKind('freebsd'), 'other');
assert.match(platformLabel('darwin'), /已实测/);
assert.match(platformLabel('win32'), /兼容方案/);
assert.match(platformLabel('win32'), /未实测/);
assert.match(platformLabel('linux'), /兼容方案/);
assert.match(platformLabel('freebsd'), /未验证/);

// 每个工具每个平台都能给出非空提示，并且一定带上对应的环境变量名
for (const tool of tools) {
  const meta = EXTERNAL_TOOLS[tool];
  for (const platform of platforms) {
    const hint = missingBinaryHint(tool, platform);
    assert.ok(hint.length > 10, `${tool}@${platform} 的提示不应为空`);
    assert.ok(hint.includes(meta.envVar), `${tool}@${platform} 的提示应包含 ${meta.envVar}`);
  }
}

// macOS：保留 Homebrew 指令，且不混入其他系统的方式
const macPdf = missingBinaryHint('pdftotext', 'darwin');
assert.match(macPdf, /brew install poppler/);
assert.doesNotMatch(macPdf, /apt|winget|\.exe/);
assert.match(missingBinaryHint('tesseract', 'darwin'), /brew install tesseract tesseract-lang/);

// Windows：明确指向 .exe 与对应环境变量
const winPdf = missingBinaryHint('pdftotext', 'win32');
assert.match(winPdf, /pdftotext\.exe/);
assert.match(winPdf, /PDFTOTEXT_BIN/);
assert.match(winPdf, /兼容方案/);
assert.match(missingBinaryHint('tesseract', 'win32'), /tesseract\.exe/);
assert.match(missingBinaryHint('pdftoppm', 'win32'), /pdftoppm\.exe/);

// Linux：给出主流发行版的包管理器命令
const linuxTess = missingBinaryHint('tesseract', 'linux');
assert.match(linuxTess, /apt install tesseract-ocr tesseract-ocr-chi-sim/);
assert.match(linuxTess, /dnf install tesseract/);
assert.match(linuxTess, /pacman -S tesseract/);
assert.match(missingBinaryHint('pdfinfo', 'linux'), /apt install poppler-utils/);

// 环境变量名与 config.ts 的约定保持一致（改了这里要同步改 config）
assert.deepEqual(
  tools.map((t) => EXTERNAL_TOOLS[t].envVar),
  ['PDFTOTEXT_BIN', 'OCR_PDFINFO_BIN', 'OCR_PDFTOPPM_BIN', 'TESSERACT_BIN'],
);

console.log('✓ external tool platform hints (macOS / Windows / Linux / other)');
