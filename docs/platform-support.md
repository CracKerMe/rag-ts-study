# 外部工具与平台支持

项目用到的几类外部命令行工具（Poppler 的 `pdftotext` / `pdfinfo` / `pdftoppm`、Tesseract）本身是跨平台的，
代码也不写死路径：每个工具都可以用 `.env` 里的 `*_BIN` 指定，未配置时按命令名从 `PATH` 查找。
真正的差别在**安装方式、可执行文件名（Windows 是 `.exe`）和默认语言包**。

| 平台 | 状态 | 说明 |
| --- | --- | --- |
| macOS | ✅ **已实测，默认支持** | 本仓库的开发、入库、评测与 `README` 示例都在 macOS 上跑通；安装走 Homebrew |
| Linux | 🟡 兼容方案，未实测 | 走发行版包管理器，命令名与 macOS 相同，一般不需要改 `.env`；**本仓库未在 Linux 上实跑过完整链路** |
| Windows | 🟡 兼容方案，未实测 | 原生安装需要把 `*_BIN` 指向 `.exe` 完整路径；不想折腾可用 WSL2。**本仓库未在 Windows 上实跑过完整链路** |

> 「未实测」是事实陈述，不是不能用：Windows / Linux 上走的仍是同一套 `spawn` + `*_BIN` 配置，CI 也会在
> Ubuntu 上跑类型检查与离线单测；但真实的 Poppler / Tesseract 调用没有在 CI 里验证。遇到问题欢迎反馈。

准备好后运行 `pnpm check:tools`，它会按当前平台列出每个外部工具的路径、版本和安装提示（`OCR_ENABLED=false`
时不再要求 `pdftoppm` / `tesseract`）。找不到可执行文件时，程序报错文案也会按 macOS / Windows / Linux 给出对应指引
（实现见 `src/services/externalTools.ts`）。

## 哪些功能依赖哪些工具

| 你要处理的内容 | 需要的工具 | 备注 |
| --- | --- | --- |
| `.md` `.markdown` `.txt` `.html` `.htm` `.csv` `.xml` `.docx` | **无**，纯 Node 解析 | 不装任何外部工具也能用（mammoth / jsdom / markdown-it） |
| 带文字层的 `.pdf` | `pdftotext` + `pdfinfo` | `pdfinfo` 用来取页数分页，即使 `OCR_ENABLED=false` 也需要 |
| 扫描版 PDF、图文混排里没有文字层的页、图片（`.png/.jpg/...`） | 再加 `pdftoppm` + `tesseract` + 中文语言包 | 逐页判断，只有抽不出文字的页才走 OCR；可用 `OCR_ENABLED=false` 关闭 |
| `.doc` `.ppt` `.pptx`（旧版 Office） | 可选转换器 `antiword` / `catdoc` / `libreoffice` / `soffice` / `ppttotext` | 尽力而为：一个都没有时会退化成按 latin1 直读，中文基本不可用。建议先另存为 `.docx` 或 `.pdf` |

## macOS（已实测，默认支持）

```bash
brew install poppler                    # pdftotext / pdfinfo / pdftoppm
brew install tesseract tesseract-lang   # OCR + 中文简体语言包
```

`.env.example` 的默认值（`PDFTOTEXT_BIN=pdftotext` 等）就是按 Homebrew 装完后在 `PATH` 里的命令名写的，通常无需修改。

## Linux（兼容方案，未实测）

按发行版安装，装完命令即在 `PATH` 中，`.env` 一般不用改：

```bash
# Debian / Ubuntu（含 Linux Mint 等衍生版）
sudo apt update
sudo apt install -y poppler-utils tesseract-ocr tesseract-ocr-chi-sim

# Fedora / RHEL 系
sudo dnf install -y poppler-utils tesseract tesseract-langpack-chi_sim

# Arch / Manjaro
sudo pacman -S poppler tesseract tesseract-data-chi_sim
```

- 只识别英文时把 `OCR_LANG` 改成 `eng`，也就不需要中文语言包。
- 包名在不同发行版/版本里可能略有差异，装不上时用 `apt search tesseract-ocr-chi` 一类命令确认实际名称。
- 服务器精简镜像没有 `tesseract-lang` 时，中文扫描件会识别成空白或乱码，先补齐 `chi_sim` 语言数据。
- 在 Windows 的 WSL2 里同样按本节安装；项目放在 WSL 自己的文件系统里，`.env` 写 Linux 路径即可。

## Windows（兼容方案，未实测）

### 方案 A：原生安装（把 `*_BIN` 指向 `.exe`）

1. **Poppler for Windows**：从社区维护的 Windows 构建（如 GitHub 上 `oschwartz10612/poppler-windows` 的 Release）
   下载压缩包，解压到无中文、无空格的目录，例如 `C:/tools/poppler`。`pdftotext.exe`、`pdfinfo.exe`、`pdftoppm.exe`
   通常在解压后的 `Library/bin` 目录里（以实际压缩包结构为准）。
   也可以用 conda-forge：`conda install -c conda-forge poppler`。
2. **Tesseract**：使用 UB Mannheim 维护的 Windows 安装包（安装向导里勾选 **Chinese (Simplified)** 语言数据），
   默认装在 `C:/Program Files/Tesseract-OCR`，可执行文件是 `tesseract.exe`。
3. 在 `.env` 里写出完整路径（**用正斜杠 `/`，或双反斜杠 `\\`**；路径含空格时加英文双引号）：

```dotenv
PDFTOTEXT_BIN=C:/tools/poppler/Library/bin/pdftotext.exe
OCR_PDFINFO_BIN=C:/tools/poppler/Library/bin/pdfinfo.exe
OCR_PDFTOPPM_BIN=C:/tools/poppler/Library/bin/pdftoppm.exe
TESSERACT_BIN="C:/Program Files/Tesseract-OCR/tesseract.exe"
OCR_LANG=chi_sim+eng
```

4. 重启服务或重新执行命令，然后验证：

```powershell
pnpm check:tools
```

> 为什么强调指向真正的 `.exe`：程序用 `spawn` 直接启动进程、不经过 shell，部分包管理器生成的 `.cmd` / `.bat`
> 包装脚本不能直接启动；`.exe` 完整路径最稳。`bin` 目录也可以加进系统 `PATH`，这时保留 `PDFTOTEXT_BIN=pdftotext`
> 之类的默认值即可。

### 方案 B：WSL2

在 WSL2 的 Linux 发行版里按上面 Linux 一节安装，使用 Linux 路径；Docker（Weaviate）也放在 WSL / Docker Desktop 里。
适合不想在 Windows 上逐个配 `.exe` 路径的开发者。

### 方案 C：少装或不装

- **关闭 OCR**：`OCR_ENABLED=false`。此时只需要 `pdftotext` + `pdfinfo`，可以处理带文字层的 PDF；
  扫描件与图片会返回「没有可提取文本」。
- **不处理 PDF / 图片 / 旧版 Office**：只入库 `.md` `.txt` `.docx` `.html` `.csv` `.xml`，完全不需要外部工具，
  `pnpm check:tools` 的退出码可以忽略（它默认以 PDF 链路为基线）。
- **统一环境管理**：conda-forge（Windows / Linux / macOS 通用）或 MSYS2 也能提供 Poppler 与 Tesseract，
  只要把对应目录加入 `PATH`，或用 `*_BIN` 指向其可执行文件。

## 报错对照

| 现象 | 处理 |
| --- | --- |
| `[pdf] 找不到可执行文件 "pdftotext"，…` | 按提示安装；或运行 `pnpm check:tools` 看缺哪个；或把 `PDFTOTEXT_BIN` 写成完整路径 |
| 改了 `.env` 仍报找不到 | `.env` 在进程启动时读取：重启服务/重新执行命令；确认没有多余引号、路径分隔符正确、指向的是文件而不是目录 |
| 扫描 PDF 或图片返回「没有可提取文本」 | 检查 `OCR_ENABLED` 是否为 `true`；`pnpm check:tools` 看 `pdftoppm` / `tesseract` 是否可用 |
| OCR 中文漏字、乱码或整页空白 | 缺 `chi_sim` 语言数据：macOS 装 `tesseract-lang`；Linux 装 `tesseract-ocr-chi-sim` 等；Windows 重跑安装包勾选简体中文 |
| `.doc/.ppt/.pptx` 解析出来是乱码 | 系统没有可用的转换器：另存为 `.docx` / `.pdf` 再上传，或安装 LibreOffice 并把其可执行文件目录加入 `PATH` |
| `pnpm check:tools` 退出码为 1，但我只用 Markdown | 正常：它默认以 PDF 链路为基线。只处理纯文本格式时无需理会 |
