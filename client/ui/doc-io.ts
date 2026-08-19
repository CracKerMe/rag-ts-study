import type { Editor } from '@tiptap/core';
import { $ } from '../lib/dom.js';
import { promptDialog } from './confirm.js';
import { turndown } from '../lib/markdown.js';
import { toast } from './toast.js';

export interface DocState {
  name: string;
  format: string;
  chunks: number;
}

const SUPPORTED = /\.(pdf|docx|md|markdown|txt)$/i;

export interface DocIoHooks {
  /** 导入前需要先清掉未处理的建议；resolve(false) 表示用户取消 */
  beforeReplaceContent: () => Promise<boolean>;
  onLoaded: (state: DocState) => void;
}

export function setupDocIo(editor: Editor, hooks: DocIoHooks): { upload: (file: File) => Promise<void> } {
  const fileInput = $('#file-input') as HTMLInputElement;
  const imageInput = $('#image-input') as HTMLInputElement;

  async function upload(file: File): Promise<void> {
    if (!SUPPORTED.test(file.name)) {
      toast('仅支持 pdf / docx / md / markdown / txt', 'err');
      return;
    }
    if (!(await hooks.beforeReplaceContent())) return;

    toast(`正在解析并入库「${file.name}」…（含向量化）`);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/upload', { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        html?: string;
        source?: string;
        format?: string;
        chunks?: number;
      };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      editor.commands.setContent(data.html || '<p></p>', false);
      hooks.onLoaded({
        name: data.source ?? file.name,
        format: data.format ?? '—',
        chunks: data.chunks ?? 0,
      });
      toast(`已导入「${data.source}」，入库 ${data.chunks} 个分块`, 'ok');
    } catch (err) {
      toast(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  $('#upload-btn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void upload(file);
  });

  imageInput.addEventListener('change', () => {
    const file = imageInput.files?.[0];
    imageInput.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast('请选择图片文件', 'err');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => editor.chain().focus().setImage({ src: String(reader.result ?? '') }).run();
    reader.onerror = () => toast('图片读取失败', 'err');
    reader.readAsDataURL(file);
  });

  // 拖拽导入
  const mask = $('#drop-mask');
  let depth = 0;
  /**
   * 只有"从系统拖进来的文件"才算导入意图。
   * 在编辑器里拖动选中文字同样会触发 dragenter，如果不区分，
   * 一次普通的文本拖拽就会让整屏弹出「释放以导入文档」——既吓人又挡住落点。
   */
  const isFileDrag = (e: DragEvent): boolean => {
    const types = e.dataTransfer?.types;
    return types ? [...types].includes('Files') : false;
  };

  window.addEventListener('dragenter', (e) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    depth++;
    mask.classList.add('show');
  });
  window.addEventListener('dragleave', (e) => {
    if (depth === 0) return;
    e.preventDefault();
    depth = Math.max(0, depth - 1);
    if (depth === 0) mask.classList.remove('show');
  });
  window.addEventListener('dragover', (e) => {
    if (isFileDrag(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    depth = 0;
    mask.classList.remove('show');
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const file = e.dataTransfer?.files?.[0];
    if (file) void upload(file);
  });

  // 导出
  function download(filename: string, content: string, mime: string): void {
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  $('#export-html').addEventListener('click', () => void (async () => {
    if (!(await hooks.beforeReplaceContent())) return;
    const html =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8" />\n<title>Agent Editor 导出</title>\n' +
      '<style>body{max-width:760px;margin:40px auto;font-family:-apple-system,"PingFang SC",sans-serif;line-height:1.75;color:#1a1d24;padding:0 20px;}</style>\n' +
      '</head>\n<body>\n' +
      editor.getHTML() +
      '\n</body>\n</html>';
    download('document.html', html, 'text/html');
    toast('已导出 HTML', 'ok');
  })());

  $('#export-md').addEventListener('click', () => void (async () => {
    if (!(await hooks.beforeReplaceContent())) return;
    download('document.md', turndown.turndown(editor.getHTML()), 'text/markdown');
    toast('已导出 Markdown', 'ok');
  })());

  return { upload };
}

export async function setLink(editor: Editor): Promise<void> {
  const prev = editor.getAttributes('link').href as string | undefined;
  const href = await promptDialog({
    title: prev ? '编辑链接' : '插入链接',
    body: '留空并确定可以<b>移除</b>当前链接。',
    value: prev ?? 'https://',
    placeholder: 'https://example.com',
    okLabel: prev ? '更新' : '插入',
    allowEmpty: true,
  });
  if (href === null) return;
  if (!href) {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    return;
  }
  editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
}

export async function insertImage(editor: Editor): Promise<void> {
  const url = await promptDialog({
    title: '插入图片',
    body: '填入图片地址；<b>留空并确定</b>则改为从本地选文件。',
    placeholder: 'https://… 或留空从本地上传',
    okLabel: '插入',
    allowEmpty: true,
  });
  if (url === null) return;
  if (!url) {
    ($('#image-input') as HTMLInputElement).click();
    return;
  }
  editor.chain().focus().setImage({ src: url }).run();
}
