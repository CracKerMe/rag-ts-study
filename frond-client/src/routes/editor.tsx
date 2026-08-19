import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import editorDocument from "../editor-shell.html?raw";

// 支持多个 <style> 块（非全局单次匹配只会拿到第一个，未来加第二块会被静默丢弃）
const editorCss = [...editorDocument.matchAll(/<style>([\s\S]*?)<\/style>/g)]
  .map((m) => m[1])
  .join("\n");

// <body> 允许带属性；解析不出内容时返回 null 而不是静默 fallback 成空字符串，
// 好让下面的组件把它当成一次真实的加载失败展示出来，而不是渲染一个空白页面。
const bodyMatch = editorDocument.match(/<body[^>]*>([\s\S]*?)<\/body>/);
const editorMarkup = bodyMatch?.[1]?.replace(/<script[\s\S]*?<\/script>/g, "") ?? null;

export const Route = createFileRoute("/editor")({ component: EditorPage });

// client/main.ts 在模块顶层完成 DOM 查询与事件绑定，且没有导出的 init/teardown——
// ES 模块的 import() 结果会被缓存，第二次 import 不会重新执行这些副作用。
// 目前唯一进入 /editor 的入口（playground 首页的 <Link reloadDocument>）总是触发整页刷新，
// 所以这个模块级标记在正常使用中不会被第二次置位；一旦真的发生（比如 reloadDocument 被误删），
// 用整页刷新兜底，把"编辑器悄悄失效"变成"看得见的重新加载"。
let editorModuleLoaded = false;

function EditorPage() {
  const [error, setError] = useState(
    editorMarkup === null ? "编辑器模板加载失败：未能从 editor-shell.html 解析出 <body> 内容" : "",
  );
  const markup = useMemo(() => ({ __html: editorMarkup ?? "" }), []);

  useEffect(() => {
    if (editorMarkup === null) return;
    document.title = "Agent Editor · AI Native 文档工作台";
    if (editorModuleLoaded) {
      window.location.reload();
      return;
    }
    void import("../client/main")
      .then(() => {
        editorModuleLoaded = true;
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  }, []);

  if (error)
    return (
      <main className="route-error">
        <div>
          <h1>编辑器加载失败</h1>
          <p>{error}</p>
          <a href="/">返回 RAG Playground</a>
        </div>
      </main>
    );
  return (
    <>
      <style>{editorCss}</style>
      <div style={{ display: "contents" }} dangerouslySetInnerHTML={markup} />
    </>
  );
}
