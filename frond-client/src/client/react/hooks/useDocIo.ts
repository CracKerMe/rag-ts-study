import type { Editor } from '@tiptap/core';
import { useEffect, useRef, useState } from 'react';
import { turndown } from '../../lib/markdown.js';
import { promptDialog } from '../ui/ConfirmHost.js';
import { toast } from '../ui/ToastHost.js';

export interface DocState {
  name: string;
  format: string;
  chunks: number;
}

const SUPPORTED = /\.(pdf|docx|md|markdown|txt)$/i;

function download(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 文档导入 / 导出 / 拖拽导入 / 图片插入。 */
export function useDocIo(editor: Editor | null, hooks: { beforeReplaceContent: () => Promise<boolean>; onLoaded: (state: DocState) => void }) {
  const [dragActive, setDragActive] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const editorRef = useRef(editor);
  editorRef.current = editor;

  async function upload(file: File): Promise<void> {
    if (!SUPPORTED.test(file.name)) {
      toast('仅支持 pdf / docx / md / markdown / txt', 'err');
      return;
    }
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    toast(`正在解析并入库「${file.name}」…（含向量化）`);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch('/upload', { method: 'POST', body: form });
      const data = (await res.json().catch(() => ({}))) as { error?: string; html?: string; source?: string; format?: string; chunks?: number };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      editorRef.current?.commands.setContent(data.html || '<p></p>', false);
      hooksRef.current.onLoaded({ name: data.source ?? file.name, format: data.format ?? '—', chunks: data.chunks ?? 0 });
      toast(`已导入「${data.source}」，入库 ${data.chunks} 个分块`, 'ok');
    } catch (err) {
      toast(`导入失败：${err instanceof Error ? err.message : String(err)}`, 'err');
    }
  }

  async function exportHtml(): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    const ed = editorRef.current;
    if (!ed) return;
    const html =
      '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8" />\n<title>Agent Editor 导出</title>\n' +
      '<style>body{max-width:760px;margin:40px auto;font-family:-apple-system,"PingFang SC",sans-serif;line-height:1.75;color:#1a1d24;padding:0 20px;}</style>\n' +
      '</head>\n<body>\n' +
      ed.getHTML() +
      '\n</body>\n</html>';
    download('document.html', html, 'text/html');
    toast('已导出 HTML', 'ok');
  }

  async function exportMd(): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    const ed = editorRef.current;
    if (!ed) return;
    download('document.md', turndown.turndown(ed.getHTML()), 'text/markdown');
    toast('已导出 Markdown', 'ok');
  }

  function handleImageFile(file: File): void {
    if (!file.type.startsWith('image/')) {
      toast('请选择图片文件', 'err');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => editorRef.current?.chain().focus().setImage({ src: String(reader.result ?? '') }).run();
    reader.onerror = () => toast('图片读取失败', 'err');
    reader.readAsDataURL(file);
  }

  async function setLink(ed: Editor): Promise<void> {
    const prev = ed.getAttributes('link').href as string | undefined;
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
      ed.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    ed.chain().focus().extendMarkRange('link').setLink({ href }).run();
  }

  async function insertImage(ed: Editor): Promise<void> {
    const url = await promptDialog({
      title: '插入图片',
      body: '填入图片地址；<b>留空并确定</b>则改为从本地选文件。',
      placeholder: 'https://… 或留空从本地上传',
      okLabel: '插入',
      allowEmpty: true,
    });
    if (url === null) return;
    if (!url) {
      imageInputRef.current?.click();
      return;
    }
    ed.chain().focus().setImage({ src: url }).run();
  }

  // 拖拽导入：只有"从系统拖进来的文件"才算导入意图
  useEffect(() => {
    let depth = 0;
    const isFileDrag = (e: DragEvent): boolean => {
      const types = e.dataTransfer?.types;
      return types ? [...types].includes('Files') : false;
    };
    const onDragEnter = (e: DragEvent): void => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      depth++;
      setDragActive(true);
    };
    const onDragLeave = (e: DragEvent): void => {
      if (depth === 0) return;
      e.preventDefault();
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragActive(false);
    };
    const onDragOver = (e: DragEvent): void => {
      if (isFileDrag(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent): void => {
      depth = 0;
      setDragActive(false);
      if (!isFileDrag(e)) return;
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (file) void upload(file);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { dragActive, upload, exportMd, exportHtml, setLink, insertImage, imageInputRef, handleImageFile };
}
