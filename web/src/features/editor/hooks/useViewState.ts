import { useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/core';
import { loadViewState, saveViewState } from '@/features/editor/lib/view-state-storage';

/** 滚动是高频事件，节流写入，别每一帧都碰 sessionStorage */
const THROTTLE_MS = 400;

/**
 * 记住并恢复「上次看到哪儿 / 光标停在哪儿」。
 *
 * 恢复时机很讲究：必须等正文真的塞进编辑器（docLoaded）**并且**浏览器完成了一次布局，
 * 否则 scrollTop 会被设到一个还没有高度的容器上，等内容撑开后又弹回顶部。
 */
export function useViewState(
  editor: Editor | null,
  projectId: string,
  scrollRef: React.RefObject<HTMLElement | null>,
  docLoaded: boolean,
): void {
  const restoredRef = useRef<string | null>(null);

  // 恢复：每个项目只做一次，之后用户自己滚到哪就是哪
  useEffect(() => {
    if (!editor || !docLoaded) return;
    const el = scrollRef.current;
    if (!el || restoredRef.current === projectId) return;
    const saved = loadViewState(projectId);
    restoredRef.current = projectId;
    if (!saved) return;

    const frame = requestAnimationFrame(() => {
      const size = editor.state.doc.content.size;
      if (saved.cursor > 0 && saved.cursor < size) {
        // 只落光标，不做 scrollIntoView —— 下一行的 scrollTop 才是用户真正记得的那个位置
        editor.commands.setTextSelection(Math.min(saved.cursor, size - 1));
      }
      el.scrollTop = saved.scrollTop;
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, projectId, scrollRef, docLoaded]);

  // 记录：滚动节流写，光标位置每次写的时候顺带取当前值
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !editor) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const persist = (): void => {
      timer = null;
      saveViewState(projectId, { scrollTop: el.scrollTop, cursor: editor.state.selection.from });
    };
    const onScroll = (): void => {
      if (timer) return;
      timer = setTimeout(persist, THROTTLE_MS);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el.removeEventListener('scroll', onScroll);
      if (timer) clearTimeout(timer);
      // 卸载（切项目 / 路由跳走）时补记一次，否则最后那段滚动没存上
      persist();
    };
  }, [editor, projectId, scrollRef]);
}
