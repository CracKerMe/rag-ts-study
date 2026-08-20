/**
 * 触发浏览器文件下载。
 * 替代传统的 document.createElement('a') + click() 模式。
 */
export function download(
 filename: string,
 content: string,
 mimeType: string,
): void {
 const blob = new Blob([content], { type: mimeType });
 const url = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = url;
 a.download = filename;
 document.body.appendChild(a);
 a.click();
 document.body.removeChild(a);
 URL.revokeObjectURL(url);
}
