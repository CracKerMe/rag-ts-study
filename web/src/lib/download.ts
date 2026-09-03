/**
 * 触发浏览器文件下载。
 * 替代传统的 document.createElement('a') + click() 模式。
 */
export function download(
 filename: string,
 content: string,
 mimeType: string,
): void {
 downloadBlob(filename, new Blob([content], { type: mimeType }));
}

/** 已经是 Blob 的产物（.docx 这类二进制）直接走这条，不必先转成字符串 */
export function downloadBlob(filename: string, blob: Blob): void {
 const url = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = url;
 a.download = filename;
 document.body.appendChild(a);
 a.click();
 document.body.removeChild(a);
 URL.revokeObjectURL(url);
}
