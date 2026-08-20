import { useCallback, useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/core';
import type { EditProposal } from '@/types/agent';
import type { AgentSession } from '@/features/agent/hooks/useAgentSession';
import { postDecision } from '@/features/agent/api/decisions';
import { applyProposal } from '@/features/editor/lib/apply-proposal';
import { toast } from '@/components/overlays/ToastHost';

export interface ProposalBridge {
  /** 落地一条提案；返回是否成功定位。失败的那条调用方应标成「无法定位」 */
  apply: (edit: EditProposal) => boolean;
  /** 编辑器内 Accept/Reject（含审阅层快捷键）之后回调，同步卡片状态并上报决定 */
  onDecision: (suggestionId: string, state: 'accepted' | 'rejected', reason?: string) => void;
  /** 卡片上的「定位 / 采纳 / 拒绝」按钮 */
  onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
  /** 批量采纳/拒绝一批提案，单事务落地（对齐 acceptAllSuggestions 的单步撤销粒度） */
  onEditActionMany: (proposalIds: string[], action: 'accept' | 'reject') => void;
  /** 鼠标划过卡片时点亮正文里对应的 diff 片段 */
  onEditHover: (proposalId: string, hovering: boolean) => void;
  /** 换文档时清空映射：旧提案在新正文里没有意义 */
  reset: () => void;
}

/**
 * 把「Agent 提案」和「编辑器建议」两套 id 接起来，并维护两侧的双向高亮。
 *
 * 两边是不同的东西：提案（EditProposal）是 Agent 的产出、活在会话卡片里；
 * 建议（suggestion）是落到 ProseMirror 上的 diff 装饰。一条提案可能定位失败而
 * 没有对应的建议，所以映射是双向且可能缺边的，必须显式维护。
 *
 * 正文侧的高亮用事件委托做——Decoration 随事务整片重渲染，没法直接挂监听器；
 * 而且一条建议在正文里会拆成「划掉的原文」和「新增的替换」多个片段（跨节点时更多），
 * 所以点亮时要按 suggestion id 把所有片段一起点亮，不是只点第一段。
 */
export function useProposalBridge(
  editor: Editor | null,
  editorRef: React.RefObject<HTMLDivElement | null>,
  session: AgentSession,
  /** 把审阅层的游标挪到某条建议上；由 ReviewLayer 的 handle 提供 */
  focusSuggestion: (suggestionId: string) => void,
): ProposalBridge {
  const proposalToSuggestion = useRef(new Map<string, string | null>());
  const suggestionToProposal = useRef(new Map<string, string>());
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const focusRef = useRef(focusSuggestion);
  focusRef.current = focusSuggestion;

  const setDocHighlight = useCallback(
    (suggestionId: string, on: boolean): void => {
      editorRef.current
        ?.querySelectorAll<HTMLElement>(`[data-suggestion-id="${CSS.escape(suggestionId)}"]`)
        .forEach((node) => node.classList.toggle('linked', on));
    },
    [editorRef],
  );

  const apply = useCallback(
    (edit: EditProposal): boolean => {
      if (!editor) return false;
      const suggestionId = applyProposal(editor, edit);
      proposalToSuggestion.current.set(edit.id, suggestionId);
      if (suggestionId) suggestionToProposal.current.set(suggestionId, edit.id);
      return suggestionId !== null;
    },
    [editor],
  );

  // 正文 -> 卡片：鼠标划过 diff 片段时点亮对应卡片
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    let hovered: string | null = null;

    function unhighlight(): void {
      if (!hovered) return;
      setDocHighlight(hovered, false);
      const proposalId = suggestionToProposal.current.get(hovered);
      if (proposalId) sessionRef.current.setEditHighlight(proposalId, false);
      hovered = null;
    }

    const onOver = (e: MouseEvent): void => {
      const target = (e.target as HTMLElement).closest?.('[data-suggestion-id]') as HTMLElement | null;
      const id = target?.dataset.suggestionId ?? null;
      if (id === hovered) return;
      unhighlight();
      hovered = id;
      if (!id) return;
      setDocHighlight(id, true);
      const proposalId = suggestionToProposal.current.get(id);
      if (proposalId) sessionRef.current.setEditHighlight(proposalId, true);
    };

    el.addEventListener('mouseover', onOver);
    el.addEventListener('mouseleave', unhighlight);
    return () => {
      el.removeEventListener('mouseover', onOver);
      el.removeEventListener('mouseleave', unhighlight);
    };
  }, [editor, editorRef, setDocHighlight]);

  const onDecision = useCallback(
    (suggestionId: string, state: 'accepted' | 'rejected', reason?: string): void => {
      const proposalId = suggestionToProposal.current.get(suggestionId);
      if (!proposalId) return;
      sessionRef.current.setEditState(proposalId, state);
      postDecision(proposalId, state, reason);
    },
    [],
  );

  const onEditAction = useCallback(
    (proposalId: string, action: 'focus' | 'accept' | 'reject'): void => {
      const suggestionId = proposalToSuggestion.current.get(proposalId);
      if (!suggestionId) {
        toast('这处改动已不在文档中', 'err');
        return;
      }
      if (action === 'focus') {
        focusRef.current(suggestionId);
        return;
      }
      if (action === 'accept') editor?.commands.acceptSuggestion(suggestionId);
      else editor?.commands.rejectSuggestion(suggestionId);
      const state = action === 'accept' ? 'accepted' : 'rejected';
      sessionRef.current.setEditState(proposalId, state);
      postDecision(proposalId, state);
    },
    [editor],
  );

  const onEditActionMany = useCallback(
    (proposalIds: string[], action: 'accept' | 'reject'): void => {
      const suggestionIds = proposalIds
        .map((id) => proposalToSuggestion.current.get(id))
        .filter((id): id is string => !!id);
      if (suggestionIds.length === 0) {
        toast('这些改动已不在文档中', 'err');
        return;
      }
      const ok = action === 'accept' ? editor?.commands.acceptSuggestions(suggestionIds) : editor?.commands.rejectSuggestions(suggestionIds);
      if (!ok) return;
      const state = action === 'accept' ? 'accepted' : 'rejected';
      for (const proposalId of proposalIds) {
        if (!proposalToSuggestion.current.get(proposalId)) continue;
        sessionRef.current.setEditState(proposalId, state);
        postDecision(proposalId, state);
      }
    },
    [editor],
  );

  const onEditHover = useCallback(
    (proposalId: string, hovering: boolean): void => {
      const suggestionId = proposalToSuggestion.current.get(proposalId);
      if (suggestionId) setDocHighlight(suggestionId, hovering);
    },
    [setDocHighlight],
  );

  const reset = useCallback((): void => {
    proposalToSuggestion.current.clear();
    suggestionToProposal.current.clear();
  }, []);

  return { apply, onDecision, onEditAction, onEditActionMany, onEditHover, reset };
}
