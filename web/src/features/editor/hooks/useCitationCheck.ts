import { useCallback, useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/core';

import { checkStaleCitations, type CitationRef } from '@/features/editor/api/citations';
import { scanCitations } from '@/features/editor/extensions/citation';

/**
 * 正文引用角标的过期检查。
 *
 * 触发时机刻意稀疏：挂载时一次，之后只在外部显式调用 `recheck()` 时跑（来源面板增删、
 * 重新入库完成）。**不跟着文档编辑走**——打字不会改变来源文档的版本，跟着 transaction
 * 跑只是在按键频率上打接口。
 *
 * 与后台校对相反，这个默认就开：它不调用 LLM、只查一次 SQLite 版本号，代价接近零，
 * 而"你正在依据的资料已经变了"属于不告诉用户就是失职的那类信息。
 */
export function useCitationCheck(editor: Editor | null, projectId: string): { recheck: () => void } {
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const runningRef = useRef(false);

  const recheck = useCallback((): void => {
    if (!editor || editor.isDestroyed || runningRef.current) return;
    const anchors = scanCitations(editor.state.doc);
    if (anchors.length === 0) {
      editor.commands.clearStaleCitations();
      return;
    }
    // 同一份来源在全文里可能被引用很多次，按 docId 去重后再问服务端
    const seen = new Map<string, CitationRef>();
    for (const anchor of anchors) {
      for (const s of anchor.sources) {
        if (s.version === undefined || seen.has(s.docId)) continue;
        seen.set(s.docId, { docId: s.docId, sourceProjectId: s.sourceProjectId, version: s.version });
      }
    }
    if (seen.size === 0) return;

    runningRef.current = true;
    void checkStaleCitations(projectIdRef.current, [...seen.values()])
      .then((stale) => {
        if (editor.isDestroyed) return;
        editor.commands.markStaleCitations(stale);
      })
      .finally(() => {
        runningRef.current = false;
      });
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    recheck();
  }, [editor, recheck]);

  return { recheck };
}
