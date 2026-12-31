/**
 * 外部命令行工具（Poppler / Tesseract）的平台差异集中在这里。
 *
 * 现状：只有 macOS 经过实际运行验证（默认支持）；Windows / Linux 是兼容路径——
 * 代码本身不写死路径，一律通过 .env 的 *_BIN 或 PATH 解析，但安装方式与可执行文件名不同，
 * 所以「找不到可执行文件」时的提示必须按平台给出。完整方案见 docs/platform-support.md。
 */

export type ExternalTool = 'pdftotext' | 'pdfinfo' | 'pdftoppm' | 'tesseract';
export type PlatformKind = 'macos' | 'windows' | 'linux' | 'other';

export interface ExternalToolMeta {
  tool: ExternalTool;
  /** 覆盖可执行文件路径的环境变量 */
  envVar: string;
  /** 未配置时直接交给 PATH 解析的命令名 */
  defaultBin: string;
  group: 'poppler' | 'tesseract';
  /** 什么时候会用到它（给 doctor / 文档展示） */
  neededWhen: string;
  /** macOS（Homebrew）安装命令 */
  brew: string;
  /** Linux 各发行版安装命令 */
  apt: string;
  dnf: string;
  pacman: string;
  /** Windows 兼容方案：装什么、环境变量指向哪个 .exe */
  windowsHint: string;
}

const POPPLER_WINDOWS_PREFIX = 'Windows 兼容方案：安装 Poppler for Windows（或经 conda-forge / MSYS2 安装），再把';

export const EXTERNAL_TOOLS: Record<ExternalTool, ExternalToolMeta> = {
  pdftotext: {
    tool: 'pdftotext',
    envVar: 'PDFTOTEXT_BIN',
    defaultBin: 'pdftotext',
    group: 'poppler',
    neededWhen: '处理 PDF（抽取文字层）时需要',
    brew: 'brew install poppler',
    apt: 'sudo apt install poppler-utils',
    dnf: 'sudo dnf install poppler-utils',
    pacman: 'sudo pacman -S poppler',
    windowsHint: `${POPPLER_WINDOWS_PREFIX} PDFTOTEXT_BIN 指向它的 bin 目录下的 pdftotext.exe（路径用正斜杠，如 C:/tools/poppler/Library/bin/pdftotext.exe）`,
  },
  pdfinfo: {
    tool: 'pdfinfo',
    envVar: 'OCR_PDFINFO_BIN',
    defaultBin: 'pdfinfo',
    group: 'poppler',
    neededWhen: '处理 PDF（读取页数）时需要，与 OCR_ENABLED 无关',
    brew: 'brew install poppler',
    apt: 'sudo apt install poppler-utils',
    dnf: 'sudo dnf install poppler-utils',
    pacman: 'sudo pacman -S poppler',
    windowsHint: `${POPPLER_WINDOWS_PREFIX} OCR_PDFINFO_BIN 指向它的 bin 目录下的 pdfinfo.exe`,
  },
  pdftoppm: {
    tool: 'pdftoppm',
    envVar: 'OCR_PDFTOPPM_BIN',
    defaultBin: 'pdftoppm',
    group: 'poppler',
    neededWhen: 'OCR_ENABLED=true 且 PDF 中有页面需要渲染成图片做 OCR 时需要',
    brew: 'brew install poppler',
    apt: 'sudo apt install poppler-utils',
    dnf: 'sudo dnf install poppler-utils',
    pacman: 'sudo pacman -S poppler',
    windowsHint: `${POPPLER_WINDOWS_PREFIX} OCR_PDFTOPPM_BIN 指向它的 bin 目录下的 pdftoppm.exe`,
  },
  tesseract: {
    tool: 'tesseract',
    envVar: 'TESSERACT_BIN',
    defaultBin: 'tesseract',
    group: 'tesseract',
    neededWhen: 'OCR_ENABLED=true 且处理扫描版 PDF / 图片时需要',
    brew: 'brew install tesseract tesseract-lang',
    apt: 'sudo apt install tesseract-ocr tesseract-ocr-chi-sim',
    dnf: 'sudo dnf install tesseract tesseract-langpack-chi_sim',
    pacman: 'sudo pacman -S tesseract tesseract-data-chi_sim',
    windowsHint:
      'Windows 兼容方案：安装 Tesseract（推荐 UB Mannheim 构建，安装时勾选中文语言包 chi_sim），' +
      '再用 TESSERACT_BIN 指向 tesseract.exe（如 C:/Program Files/Tesseract-OCR/tesseract.exe）',
  },
};

export function platformKind(platform: string = process.platform): PlatformKind {
  if (platform === 'darwin') return 'macos';
  if (platform === 'win32') return 'windows';
  if (platform === 'linux') return 'linux';
  return 'other';
}

/** 给文档 / doctor 用的平台标签：明确区分「已实测」与「兼容方案」 */
export function platformLabel(platform: string = process.platform): string {
  switch (platformKind(platform)) {
    case 'macos':
      return 'macOS（已实测，默认支持）';
    case 'windows':
      return 'Windows（兼容方案，未实测）';
    case 'linux':
      return 'Linux（兼容方案，未实测）';
    default:
      return `${platform}（未验证平台）`;
  }
}

/**
 * 拼在「找不到可执行文件 "<bin>"，」后面的平台相关提示。
 * 注意：macOS 仍是唯一实测路径，所以非 macOS 的文案会明确标注为「兼容方案」并指到文档。
 */
export function missingBinaryHint(tool: ExternalTool, platform: string = process.platform): string {
  const meta = EXTERNAL_TOOLS[tool];
  switch (platformKind(platform)) {
    case 'macos':
      return `macOS 请执行 ${meta.brew}，或通过 ${meta.envVar} 指定完整路径`;
    case 'windows':
      return `${meta.windowsHint}；详见 docs/platform-support.md`;
    case 'linux':
      return (
        `Linux 请用发行版包管理器安装：Debian/Ubuntu 执行 ${meta.apt}；` +
        `Fedora 执行 ${meta.dnf}；Arch 执行 ${meta.pacman}；也可通过 ${meta.envVar} 指定路径`
      );
    default:
      return `请安装 ${meta.group === 'poppler' ? 'Poppler（提供 ' + meta.tool + '）' : 'Tesseract（提供 tesseract）'} 并加入 PATH，或用 ${meta.envVar} 指定完整路径`;
  }
}
