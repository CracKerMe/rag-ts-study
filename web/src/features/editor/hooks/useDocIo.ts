import type { Editor } from "@tiptap/core";
import { useRef, useState } from "react";
import { uploadDocument } from "@/features/editor/api/document";
import type { PageSetup } from "@/features/editor/lib/page-setup";
import type { RunningContext } from "@/features/editor/lib/running-head";
import { buildExportHtml } from "@/features/editor/lib/export-html";
import { buildDocxBlob } from "@/features/editor/lib/export-docx";
import { turndown } from "@/lib/markdown";
import { promptDialog } from "@/components/overlays/ConfirmHost";
import { toast } from "@/components/overlays/ToastHost";
import { download, downloadBlob } from "@/lib/download";
import { useEventListener } from "@/hooks/useEventListener";
import { SUPPORTED_LABEL, isSupportedFile } from "@/lib/supportedFiles";

/** 导出格式：pdf 走浏览器打印（另存为 PDF），其余都是直接下载文件 */
export type ExportFormat = "docx" | "pdf" | "html" | "md" | "txt";

export interface DocState {
  name: string;
  format: string;
  chunks: number;
}

/** 文档导入 / 导出 / 拖拽导入 / 图片插入。 */
export function useDocIo(
  editor: Editor | null,
  projectId: string,
  /**
   * 拖拽落区：只在正文面板上监听。挂 window 上的话，拖到侧栏/工具栏松手也会触发导入，
   * 而导入是「整篇替换」——用户根本没打算把稿子换掉。
   */
  dropZoneRef: { readonly current: HTMLElement | null },
  hooks: {
    beforeReplaceContent: () => Promise<boolean>;
    onLoaded: (state: DocState) => void;
    /** 当前页面设置：导出 HTML 与打印都要带上它，否则纸张/排版会退回浏览器默认 */
    pageSetup: () => PageSetup;
    /** 页眉页脚字段（{title} / {project} / {pages} …）的求值上下文 */
    runningContext: () => RunningContext;
  },
) {
  const [dragActive, setDragActive] = useState(false);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const hooksRef = useRef(hooks);
  hooksRef.current = hooks;
  const editorRef = useRef(editor);
  editorRef.current = editor;

  async function upload(file: File): Promise<void> {
    if (!isSupportedFile(file.name)) {
      toast(`仅支持 ${SUPPORTED_LABEL}`, "err");
      return;
    }
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    toast(`正在解析并入库「${file.name}」…（含向量化）`);
    try {
      const doc = await uploadDocument(projectId, file);
      editorRef.current?.commands.setContent(doc.html, false);
      hooksRef.current.onLoaded({ name: doc.source, format: doc.format, chunks: doc.chunks });
      toast(`已导入「${doc.source}」，入库 ${doc.chunks} 个分块`, "ok");
    } catch (err) {
      toast(
        `导入失败：${err instanceof Error ? err.message : String(err)}`,
        "err",
      );
    }
  }

  /** 导出文件名跟着文档名走（或弹窗里改过的名字）；Windows 不允许的字符换成下划线 */
  function exportName(title: string, ext: string): string {
    const base = title.replace(/\.[a-z0-9]+$/i, "").replace(/[\\/:*?"<>|]+/g, "_").trim();
    return `${base || "document"}.${ext}`;
  }

  /**
   * 导出 .docx —— 需要「每页都有页眉页脚 + 真实页码」时用这条。
   *
   * 浏览器打印出的 PDF 做不到逐页页眉页脚（HTML 没有这个机制），
   * 而 Word / WPS 打开这份 docx 就是真正的分页文档，页码是域代码算出来的实数。
   */
  async function exportDocx(name?: string): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    const ed = editorRef.current;
    if (!ed) return;
    const ctx = hooksRef.current.runningContext();
    toast("正在生成 Word 文档…");
    try {
      const blob = await buildDocxBlob(hooksRef.current.pageSetup(), ed.getHTML(), { context: ctx });
      downloadBlob(exportName(name ?? ctx.title, "docx"), blob);
      toast("已导出 Word 文档（页眉页脚每页重复，页码为真实页码）", "ok");
    } catch (err) {
      toast(`导出 Word 失败：${err instanceof Error ? err.message : String(err)}`, "err");
    }
  }

  /** 导出的 HTML 自带整套页面设置：屏幕上是一张纸，浏览器打印出来就是设定的纸张与页边距 */
  async function exportHtml(name?: string): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    const ed = editorRef.current;
    if (!ed) return;
    const ctx = hooksRef.current.runningContext();
    download(exportName(name ?? ctx.title, "html"), buildExportHtml(hooksRef.current.pageSetup(), ed.getHTML(), { context: ctx }), "text/html");
    toast("已导出 HTML（含页面设置与字体）", "ok");
  }

  /** 打印：@page 规则已经随页面设置注入，交给浏览器即可，另存为 PDF 也走这条路 */
  async function printDoc(): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    window.print();
  }

  async function exportMd(name?: string): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    const ed = editorRef.current;
    if (!ed) return;
    download(exportName(name ?? hooksRef.current.runningContext().title, "md"), turndown.turndown(ed.getHTML()), "text/markdown");
    toast("已导出 Markdown", "ok");
  }

  /** 纯文本：只保留文字与段落换行，排版、样式、图片一概不带 */
  async function exportTxt(name?: string): Promise<void> {
    if (!(await hooksRef.current.beforeReplaceContent())) return;
    const ed = editorRef.current;
    if (!ed) return;
    const text = ed.getText({ blockSeparator: "\n\n" });
    download(exportName(name ?? hooksRef.current.runningContext().title, "txt"), text, "text/plain;charset=utf-8");
    toast("已导出纯文本", "ok");
  }

  /**
   * 弹窗里选好格式再走这一条：格式与文件名都是入参，
   * 各格式自己的落地细节仍留在上面几个函数里，弹窗不需要知道。
   */
  async function exportAs(format: ExportFormat, name?: string): Promise<void> {
    switch (format) {
      case "docx":
        return exportDocx(name);
      case "html":
        return exportHtml(name);
      case "md":
        return exportMd(name);
      case "txt":
        return exportTxt(name);
      case "pdf":
        return printDoc();
    }
  }

  /**
   * 把图片读成 data URL 后插进正文。`at` 给了就插在那个屏幕坐标对应的位置
   * （拖拽落点），没给就插在当前光标处。
   */
  function insertImageFile(file: File, at?: { clientX: number; clientY: number }): void {
    if (!file.type.startsWith("image/")) {
      toast("请选择图片文件", "err");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const ed = editorRef.current;
      const src = String(reader.result ?? "");
      if (!ed || !src) return;
      const chain = ed.chain().focus();
      if (at) {
        const coords = ed.view.posAtCoords({ left: at.clientX, top: at.clientY });
        if (coords) chain.setTextSelection(coords.pos);
      }
      chain.setImage({ src }).run();
    };
    reader.onerror = () => toast("图片读取失败", "err");
    reader.readAsDataURL(file);
  }

  function handleImageFile(file: File): void {
    insertImageFile(file);
  }

  async function setLink(ed: Editor): Promise<void> {
    const prev = ed.getAttributes("link").href as string | undefined;
    const href = await promptDialog({
      title: prev ? "编辑链接" : "插入链接",
      body: "留空并确定可以<b>移除</b>当前链接。",
      value: prev ?? "https://",
      placeholder: "https://example.com",
      okLabel: prev ? "更新" : "插入",
      allowEmpty: true,
    });
    if (href === null) return;
    if (!href) {
      ed.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    ed.chain().focus().extendMarkRange("link").setLink({ href }).run();
  }

  async function insertImage(ed: Editor): Promise<void> {
    const url = await promptDialog({
      title: "插入图片",
      body: "填入图片地址；<b>留空并确定</b>则改为从本地选文件。",
      placeholder: "https://… 或留空从本地上传",
      okLabel: "插入",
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
  // 用 ref 追踪 depth，避免闭包陷阱
  const depthRef = useRef(0);

  const isFileDrag = (e: DragEvent): boolean => {
    const types = e.dataTransfer?.types;
    return types ? [...types].includes("Files") : false;
  };

  const onDragEnter = (e: DragEvent): void => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    depthRef.current++;
    setDragActive(true);
  };
  const onDragLeave = (e: DragEvent): void => {
    if (depthRef.current === 0) return;
    e.preventDefault();
    depthRef.current = Math.max(0, depthRef.current - 1);
    if (depthRef.current === 0) setDragActive(false);
  };
  const onDragOver = (e: DragEvent): void => {
    if (isFileDrag(e)) e.preventDefault();
  };
  /**
   * 图片和文档是两种完全不同的意图：
   * 拖图片 = 「在这儿插一张图」，拖 PDF/DOCX = 「用这份文件替换正文并入库」。
   * 以前两者都走 upload() 整篇替换，误拖一张截图就把稿子冲掉了。
   */
  const onDrop = (e: DragEvent): void => {
    depthRef.current = 0;
    setDragActive(false);
    if (!isFileDrag(e)) return;
    e.preventDefault();
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;

    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === files.length) {
      for (const file of images) insertImageFile(file, { clientX: e.clientX, clientY: e.clientY });
      return;
    }
    const doc = files.find((f) => !f.type.startsWith("image/"));
    if (doc) void upload(doc);
  };

  useEventListener(dropZoneRef, "dragenter", onDragEnter);
  useEventListener(dropZoneRef, "dragleave", onDragLeave);
  useEventListener(dropZoneRef, "dragover", onDragOver);
  useEventListener(dropZoneRef, "drop", onDrop);

  return {
    dragActive,
    upload,
    exportMd,
    exportHtml,
    exportDocx,
    exportTxt,
    exportAs,
    printDoc,
    setLink,
    insertImage,
    imageInputRef,
    handleImageFile,
    insertImageFile,
  };
}
