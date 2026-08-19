import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import editorDocument from "../editor-shell.html?raw";

const editorCss = editorDocument.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? "";
const editorMarkup =
  editorDocument
    .match(/<body>([\s\S]*?)<\/body>/)?.[1]
    ?.replace(/<script[\s\S]*?<\/script>/g, "") ?? "";

export const Route = createFileRoute("/editor")({ component: EditorPage });

function EditorPage() {
  const [error, setError] = useState("");
  const markup = useMemo(() => ({ __html: editorMarkup }), []);

  useEffect(() => {
    document.title = "Agent Editor · AI Native 文档工作台";
    void import("../client/main").catch((reason: unknown) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    );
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
