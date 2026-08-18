import type { Editor } from '@tiptap/core';
import { $ } from '../lib/dom.js';
import { turndown } from '../lib/markdown.js';
import { toast } from './toast.js';

export interface DocState {
  name: string;
  format: string;
  chunks: number;
}

const SUPPORTED = /\.(pdf|docx|md|markdown|txt)$/i;

export interface DocIoHooks {
  /** 导入前需要先清掉未处理的建议；返回 false 表示用户取消 */
  beforeReplaceContent: () => boolean;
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
    if (!hooks.beforeReplaceContent()) return;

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
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth++;
    mask.classList.add('show');
  });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    depth = Math.max(0, depth - 1);
    if (depth === 0) mask.classList.remove('show');
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    mask.classList.remove('show');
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

  $('#export-html').addEventListener('click', () => {
    if (!hooks.beforeReplaceContent()) return;
    const html =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8" />\n<title>Agent Editor 导出</title>\n' +
      '<style>body{max-width:760px;margin:40px auto;font-family:-apple-system,"PingFang SC",sans-serif;line-height:1.75;color:#1a1d24;padding:0 20px;}</style>\n' +
      '</head>\n<body>\n' +
      editor.getHTML() +
      '\n</body>\n</html>';
    download('document.html', html, 'text/html');
    toast('已导出 HTML', 'ok');
  });

  $('#export-md').addEventListener('click', () => {
    if (!hooks.beforeReplaceContent()) return;
    download('document.md', turndown.turndown(editor.getHTML()), 'text/markdown');
    toast('已导出 Markdown', 'ok');
  });

  return { upload };
}

export function setLink(editor: Editor): void {
  const prev = editor.getAttributes('link').href as string | undefined;
  const url = window.prompt('请输入链接地址（留空则移除链接）', prev ?? 'https://');
  if (url === null) return;
  const href = url.trim();
  if (!href) {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
    return;
  }
  editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
}

export function insertImage(editor: Editor): void {
  const url = window.prompt('请输入图片 URL（留空并确定则从本地上传）', '');
  if (url === null) return;
  if (url.trim() === '') {
    ($('#image-input') as HTMLInputElement).click();
    return;
  }
  editor.chain().focus().setImage({ src: url.trim() }).run();
}
