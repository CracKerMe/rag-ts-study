import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentEvent, AgentMode, EditProposal } from "../agent/protocol.js";
import { streamAgent } from "../agent/client.js";
import { currentCompletion } from "../editor/ai-completion.js";
import { listSuggestions } from "../editor/ai-suggestion.js";
import {
  InlineCompletion,
  type CompletionPhase,
} from "../editor/inline-completion.js";
import {
  resolveProposal,
  scanBlocks,
  selectionInfo,
  toDocBlocks,
} from "../editor/blocks.js";
import { MOD, isModKey } from "../lib/dom.js";
import { renderBlock, renderInline } from "../lib/markdown.js";
import { useAgentSession } from "./hooks/useAgentSession.js";
import { useDocIo } from "./hooks/useDocIo.js";
import { useEditorInstance } from "./hooks/useEditorInstance.js";
import { useRailWidth } from "./hooks/useRailWidth.js";
import { useTheme } from "./hooks/useTheme.js";
import { AddSourceModal } from "./ui/AddSourceModal.js";
import { AgentRail, type ContextChip } from "./ui/AgentRail.js";
import { confirmDialog, confirmOpen, ConfirmHost } from "./ui/ConfirmHost.js";
import { HelpModal } from "./ui/HelpModal.js";
import { Palette } from "./ui/Palette.js";
import { ReviewLayer, type ReviewLayerHandle } from "./ui/ReviewLayer.js";
import {
  SelectionBubble,
  type SelectionBubbleHandle,
} from "./ui/SelectionBubble.js";
import { SourcePreviewModal } from "./ui/SourcePreviewModal.js";
import type { SourcesPanelHandle } from "./ui/SourcesPanel.js";
import { StatusBar } from "./ui/StatusBar.js";
import { toast, ToastHost } from "./ui/ToastHost.js";
import { Toolbar } from "./ui/Toolbar.js";
import { TopBar } from "./ui/TopBar.js";
import "./editor.css";

const COMPLETE_PREF = "agent-editor:autocomplete";
const SESSION_ID_KEY = "agent-editor:session-id";
const SCAN_PROMPT =
  "请通读全文，主动找出可能的事实错误、术语口径不一致、引用缺失或表述矛盾之处，最多列出 5 条，逐条给出所在位置与简要说明；没有问题就直说没发现明显问题。";

function loadSessionId(): string | null {
  try {
    return localStorage.getItem(SESSION_ID_KEY);
  } catch {
    return null;
  }
}

function saveSessionId(id: string): void {
  try {
    localStorage.setItem(SESSION_ID_KEY, id);
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}

export function EditorApp() {
  useEffect(() => {
    document.title = "Agent Editor · AI Native 文档工作台";
  }, []);

  // ---------- 编辑器 ----------
  const editorPaneRef = useRef<HTMLElement>(null);
  const bounds = useCallback(
    (): DOMRect => editorPaneRef.current!.getBoundingClientRect(),
    [],
  );
  const bubbleRef = useRef<SelectionBubbleHandle>(null);
  const reviewRef = useRef<ReviewLayerHandle>(null);
  const sourcesPanelRef = useRef<SourcesPanelHandle>(null);
  const agentInputRef = useRef<HTMLTextAreaElement>(null);
  const completionRef = useRef<InlineCompletion | null>(null);
  const agentRunningRef = useRef(false);
  const abortCurrentRef = useRef<(() => void) | null>(null);
  const paletteOpenRef = useRef(false);

  const { editorRef, editor, revision } = useEditorInstance({
    onSelectionUpdate: () => {
      bubbleRef.current?.refresh(agentRunningRef.current);
      syncContextChips();
      completionRef.current?.schedule();
    },
    onTransaction: () => {},
    onUpdate: () => {
      syncContextChips();
      completionRef.current?.schedule();
    },
    onBlur: (event) => {
      completionRef.current?.cancel();
      editor?.commands.clearCompletion();
      const active = event.relatedTarget as HTMLElement | null;
      if (
        active &&
        (bubbleRef.current?.contains(active) ||
          reviewRef.current?.contains(active))
      )
        return;
      bubbleRef.current?.hide();
      reviewRef.current?.hide();
    },
  });

  // ---------- 顶部状态 ----------
  const [docName, setDocName] = useState("未导入文档");
  const [docLoaded, setDocLoaded] = useState(false);
  const [docFormat, setDocFormat] = useState("");
  const [docChunks, setDocChunks] = useState(0);
  const [statusText, setStatusText] = useState("");
  const [statusRunning, setStatusRunning] = useState(false);
  const [words, setWords] = useState(0);
  const [blocks, setBlocks] = useState(0);

  function setStatus(state: "idle" | "running", text: string): void {
    setStatusRunning(state === "running");
    setStatusText(text);
  }

  const updateStats = useCallback(() => {
    if (!editor) return;
    setWords(editor.getText().trim().length);
    setBlocks(editor.state.doc.childCount);
  }, [editor]);

  useEffect(() => {
    updateStats();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  // ---------- 自动续写 ----------
  const [completionEnabled, setCompletionEnabled] = useState(true);
  const [completionPhase, setCompletionPhase] =
    useState<CompletionPhase>("idle");

  useEffect(() => {
    if (!editor) return;
    const inst = new InlineCompletion(editor, {
      canTrigger: () =>
        editor.isFocused &&
        !agentRunningRef.current &&
        !paletteOpenRef.current &&
        !confirmOpen() &&
        !addSourceOpenState &&
        listSuggestions(editor).length === 0,
      onPhase: (phase) => setCompletionPhase(phase),
    });
    completionRef.current = inst;
    let pref = true;
    try {
      pref = localStorage.getItem(COMPLETE_PREF) !== "0";
    } catch {
      /* 读不到就用默认值 */
    }
    inst.setEnabled(pref);
    setCompletionEnabled(pref);
    return () => {
      inst.destroy();
      completionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  function setAutocomplete(on: boolean): void {
    completionRef.current?.setEnabled(on);
    setCompletionEnabled(on);
    try {
      localStorage.setItem(COMPLETE_PREF, on ? "1" : "0");
    } catch {
      /* 隐私模式下写不了 localStorage，不影响本次会话 */
    }
  }

  // ---------- Agent 会话 ----------
  const session = useAgentSession();
  const sessionIdRef = useRef<string | null>(null);

  // 刷新页面后接回上一次的对话历史：本地只存了会话 id，正文历史落在服务端 sqlite 里。
  useEffect(() => {
    const stored = loadSessionId();
    if (!stored) return;
    sessionIdRef.current = stored;
    fetch(`/sessions/${encodeURIComponent(stored)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            messages?: Array<{
              role: "user" | "assistant";
              content: string;
              turnId: string | null;
            }>;
          } | null,
        ) => {
          if (data?.messages && data.messages.length > 0)
            session.restore(data.messages);
        },
      )
      .catch(() => {
        /* 恢复失败就当作新会话，不打断使用 */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [mode, setMode] = useState<AgentMode>("agent");
  const [agentBusy, setAgentBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!agentBusy) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [agentBusy]);

  const proposalToSuggestion = useRef(new Map<string, string | null>());
  const suggestionToProposal = useRef(new Map<string, string>());

  function setDocHighlight(suggestionId: string, on: boolean): void {
    editorRef.current
      ?.querySelectorAll<HTMLElement>(
        `[data-suggestion-id="${CSS.escape(suggestionId)}"]`,
      )
      .forEach((node) => {
        node.classList.toggle("linked", on);
      });
  }

  // 正文 -> 卡片：鼠标划过 diff 片段时点亮对应卡片
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    let hovered: string | null = null;
    const onOver = (e: MouseEvent): void => {
      const target = (e.target as HTMLElement).closest?.(
        "[data-suggestion-id]",
      ) as HTMLElement | null;
      const id = target?.dataset.suggestionId ?? null;
      if (id === hovered) return;
      if (hovered) {
        setDocHighlight(hovered, false);
        const prev = suggestionToProposal.current.get(hovered);
        if (prev) session.setEditHighlight(prev, false);
      }
      hovered = id;
      if (id) {
        setDocHighlight(id, true);
        const proposalId = suggestionToProposal.current.get(id);
        if (proposalId) session.setEditHighlight(proposalId, true);
      }
    };
    const onLeave = (): void => {
      if (!hovered) return;
      setDocHighlight(hovered, false);
      const prev = suggestionToProposal.current.get(hovered);
      if (prev) session.setEditHighlight(prev, false);
      hovered = null;
    };
    el.addEventListener("mouseover", onOver);
    el.addEventListener("mouseleave", onLeave);
    return () => {
      el.removeEventListener("mouseover", onOver);
      el.removeEventListener("mouseleave", onLeave);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  function syncContextChips(): void {
    if (!editor) return;
    const sel = selectionInfo(editor);
    const pending = listSuggestions(editor).length;
    const chips: ContextChip[] = [
      {
        label: sel
          ? `选区 ${sel.text.trim().length} 字`
          : `整篇文档 ${editor.state.doc.childCount} 块`,
      },
    ];
    if (pending > 0) chips.push({ label: `${pending} 处待审阅` });
    const sources = sourcesPanelRef.current?.summary();
    if (!sources) chips.push({ label: "⚠ 知识库为空", warn: true });
    else if (sources.enabled === 0)
      chips.push({ label: "⚠ 无已启用来源", warn: true });
    else if (sources.enabled < sources.total)
      chips.push({ label: `${sources.enabled}/${sources.total} 来源已启用` });
    setContextChips(chips);
  }
  const [contextChips, setContextChips] = useState<ContextChip[]>([]);
  useEffect(() => {
    syncContextChips();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision]);

  function applyProposal(edit: EditProposal): boolean {
    if (!editor) return false;
    const target = resolveProposal(editor, edit);
    if (!target) {
      proposalToSuggestion.current.set(edit.id, null);
      return false;
    }
    const id = `sug-${edit.id}`;
    const isBlock = target.block_level;
    const html =
      edit.kind === "delete"
        ? ""
        : isBlock
          ? renderBlock(edit.replacement)
          : renderInline(edit.replacement);
    const extraVariantsHtml =
      edit.kind === "replace" && edit.variants && edit.variants.length > 0
        ? edit.variants.map((v) => (isBlock ? renderBlock(v) : renderInline(v)))
        : undefined;
    const ok = editor.commands.proposeEdit({
      id,
      kind: edit.kind,
      from: target.from,
      to: target.to,
      html,
      block: isBlock,
      reason: edit.reason,
      origin: "agent",
      extraVariantsHtml,
    });
    proposalToSuggestion.current.set(edit.id, ok ? id : null);
    if (ok) suggestionToProposal.current.set(id, edit.id);
    return ok;
  }

  function handleEvent(
    event: AgentEvent,
    turnId: string,
    onApplied: () => void,
  ): void {
    switch (event.type) {
      case "session":
        if (sessionIdRef.current !== event.sessionId) {
          sessionIdRef.current = event.sessionId;
          saveSessionId(event.sessionId);
        }
        break;
      case "plan":
        session.dispatchPlan(turnId, event.items);
        break;
      case "step":
        session.dispatchStep(turnId, event.index);
        break;
      case "thinking":
        session.dispatchThinking(turnId, event.content);
        break;
      case "tool_call":
        session.dispatchToolCall(turnId, event.id, event.name, event.args);
        break;
      case "tool_result":
        session.dispatchToolResult(
          turnId,
          event.id,
          event.name,
          event.ok,
          event.summary,
        );
        break;
      case "delta":
        session.dispatchAnswerDelta(turnId, event.content);
        break;
      case "edit": {
        const applied = applyProposal(event.edit);
        session.addEdit(turnId, event.edit, applied ? "pending" : "unresolved");
        if (applied) onApplied();
        break;
      }
      case "sources":
        session.dispatchSources(turnId, event.sources);
        break;
      case "error":
        session.dispatchError(turnId, event.message);
        toast(event.message, "err");
        break;
      case "done":
        break;
    }
  }

  function runAgent(message: string, runMode: AgentMode): void {
    if (!editor) return;
    if (agentRunningRef.current) {
      toast("Agent 正在执行，请先等待或点击停止", "err");
      return;
    }
    const ranges = scanBlocks(editor);
    const blockList = toDocBlocks(editor, ranges);
    const selection = selectionInfo(editor, ranges);

    bubbleRef.current?.hide();
    completionRef.current?.cancel();
    editor.commands.clearCompletion();
    session.addUserMessage(
      message,
      selection
        ? `选区 · ${selection.text.trim().length} 字`
        : `整篇文档 · ${blockList.length} 块`,
    );
    const turnId = session.startTurn();

    agentRunningRef.current = true;
    setAgentBusy(true);
    setStatus(
      "running",
      runMode === "ask" ? "Agent 正在阅读文档" : "Agent 正在处理",
    );

    let appliedEdits = 0;
    const { done, abort } = streamAgent(
      {
        message,
        mode: runMode,
        blocks: blockList,
        selection,
        history: session.history.slice(-6),
        enabledSources: sourcesPanelRef.current?.getEnabledSources(),
        sessionId: sessionIdRef.current ?? undefined,
      },
      {
        onEvent: (event) =>
          handleEvent(event, turnId, () => (appliedEdits += 1)),
      },
    );
    abortCurrentRef.current = abort;

    void done
      .then(({ aborted }) => {
        const tail = appliedEdits > 0 ? ` · ${appliedEdits} 处改动待审阅` : "";
        if (aborted) session.finishTurn(turnId, `已停止${tail}`, "stopped");
        else session.finishTurn(turnId, `完成${tail || ""}`);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        session.dispatchError(turnId, `执行失败：${msg}`);
        toast(`Agent 执行失败：${msg}`, "err");
      })
      .finally(() => {
        agentRunningRef.current = false;
        abortCurrentRef.current = null;
        setAgentBusy(false);
        setStatus("idle", "");
        syncContextChips();
      });
  }

  function stopAgent(): void {
    if (!abortCurrentRef.current) return;
    abortCurrentRef.current();
    abortCurrentRef.current = null;
    toast("已中断本轮推理，已产出的改动仍可审阅", "ok");
  }

  // ---------- 审阅层回调 ----------
  // 把 Accept/Reject 决定回灌给服务端：Reject 附带的理由会被记成长期偏好，
  // 下一轮对话会自动提醒 Agent，不用用户重复说明同一个问题。
  function postDecision(
    proposalId: string,
    status: "accepted" | "rejected",
    reason?: string,
  ): void {
    void fetch(`/proposals/${encodeURIComponent(proposalId)}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, reason }),
    }).catch(() => {
      /* 决策已经在本地生效，通知失败不影响使用，只是这条不会被记成长期记忆 */
    });
  }

  const onDecision = useCallback(
    (suggestionId: string, state: "accepted" | "rejected", reason?: string) => {
      const proposalId = suggestionToProposal.current.get(suggestionId);
      if (proposalId) {
        session.setEditState(proposalId, state);
        postDecision(proposalId, state, reason);
      }
    },
    [session],
  );

  function onEditAction(
    proposalId: string,
    action: "focus" | "accept" | "reject",
  ): void {
    const suggestionId = proposalToSuggestion.current.get(proposalId);
    if (!suggestionId) {
      toast("这处改动已不在文档中", "err");
      return;
    }
    if (action === "focus") {
      reviewRef.current?.focusSuggestion(suggestionId);
      return;
    }
    if (action === "accept") editor?.commands.acceptSuggestion(suggestionId);
    else editor?.commands.rejectSuggestion(suggestionId);
    const state = action === "accept" ? "accepted" : "rejected";
    session.setEditState(proposalId, state);
    postDecision(proposalId, state);
  }

  function onEditHover(proposalId: string, hovering: boolean): void {
    const suggestionId = proposalToSuggestion.current.get(proposalId);
    if (suggestionId) setDocHighlight(suggestionId, hovering);
  }

  async function beforeClearSession(): Promise<boolean> {
    const pending = editor ? listSuggestions(editor).length : 0;
    return confirmDialog({
      title: "清空这轮会话？",
      body: `执行轨迹、回答与提案卡片都会被清掉，且无法恢复。${pending > 0 ? `<br />文档里的 <b>${pending}</b> 处 diff 会<b>保留</b>，但你将看不到 Agent 当初给出的理由。` : ""}`,
      okLabel: "清空",
      danger: true,
    });
  }

  // ---------- ⌘K 面板 ----------
  const [paletteOpen, setPaletteOpen] = useState(false);
  paletteOpenRef.current = paletteOpen;
  const [paletteSelectionText, setPaletteSelectionText] = useState("");

  function openPalette(): void {
    if (!editor) return;
    const sel = selectionInfo(editor);
    setPaletteSelectionText(sel?.text ?? "");
    setPaletteOpen(true);
  }
  function closePalette(): void {
    setPaletteOpen(false);
    editor?.commands.focus();
  }

  // ---------- 来源面板 / 添加来源 / 预览 ----------
  const [addSourceOpenState, setAddSourceOpen] = useState(false);
  const [previewSource, setPreviewSource] = useState<string | null>(null);

  // ---------- 帮助弹窗 ----------
  const [helpOpen, setHelpOpen] = useState(false);

  // ---------- 外观（浅色 / 深色 / 跟随系统） ----------
  const { theme, cycle: cycleTheme } = useTheme();

  // ---------- Agent 侧栏开合 / 宽度 ----------
  const [agentRailOpen, setAgentRailOpen] = useState(
    () => window.matchMedia("(max-width: 900px)").matches === false,
  );
  function toggleAgentRail(): void {
    setAgentRailOpen((v) => !v);
  }
  const { handleRef: railHandleRef } = useRailWidth(() => {
    bubbleRef.current?.hide();
  });

  // ---------- 文档导入导出 ----------
  async function confirmDiscardSuggestions(): Promise<boolean> {
    if (!editor) return true;
    const pending = listSuggestions(editor).length;
    if (pending === 0) return true;
    const ok = await confirmDialog({
      title: "还有改动没审阅",
      body: `文档里还有 <b>${pending}</b> 处 AI 改动等着你点头。继续会先把它们<b>全部拒绝</b>（恢复原文）再执行。`,
      okLabel: "拒绝并继续",
      danger: true,
    });
    if (!ok) return false;
    await reviewRef.current?.rejectAll(true);
    return true;
  }

  const docIo = useDocIo(editor, {
    beforeReplaceContent: confirmDiscardSuggestions,
    onLoaded: (state) => {
      proposalToSuggestion.current.clear();
      suggestionToProposal.current.clear();
      setDocName(state.name);
      setDocLoaded(true);
      setDocFormat(state.format);
      setDocChunks(state.chunks);
      updateStats();
      syncContextChips();
    },
  });

  // ---------- 全局键盘 / 鼠标 ----------
  useEffect(() => {
    if (!editor) return;
    const ed = editor;

    function onKeyDown(e: KeyboardEvent): void {
      if (confirmOpen() || addSourceOpenState || helpOpen) return;

      if (isModKey(e) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (paletteOpenRef.current) closePalette();
        else openPalette();
        return;
      }
      if (isModKey(e) && e.key === "\\") {
        e.preventDefault();
        toggleAgentRail();
        return;
      }
      if (
        e.altKey &&
        e.shiftKey &&
        (e.key === "ArrowUp" || e.key === "ArrowDown")
      ) {
        if ((reviewRef.current?.count ?? 0) > 0) {
          e.preventDefault();
          reviewRef.current?.stepBy(e.key === "ArrowDown" ? 1 : -1);
        }
        return;
      }
      if (isModKey(e) && e.key === "Enter") {
        if ((reviewRef.current?.count ?? 0) > 0) {
          e.preventDefault();
          reviewRef.current?.acceptFocusedOrJump();
        }
        return;
      }
      if (isModKey(e) && (e.key === "Backspace" || e.key === "Delete")) {
        if ((reviewRef.current?.count ?? 0) > 0) {
          e.preventDefault();
          reviewRef.current?.rejectFocusedOrJump();
        }
        return;
      }
      if (isModKey(e) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        agentInputRef.current?.focus();
        return;
      }
      if (e.key === "Escape") {
        if (paletteOpenRef.current) {
          closePalette();
          return;
        }
        if (currentCompletion(ed)) {
          completionRef.current?.cancel();
          ed.commands.clearCompletion();
          return;
        }
        if (!bubbleRef.current?.hidden || reviewRef.current?.popoverOpen) {
          bubbleRef.current?.hide();
          reviewRef.current?.hide();
          return;
        }
        if (agentRunningRef.current) stopAgent();
      }
    }

    function onMouseDown(e: MouseEvent): void {
      const target = e.target as Node;
      if (
        bubbleRef.current?.contains(target) ||
        reviewRef.current?.contains(target)
      )
        return;
      if (editorRef.current?.contains(target)) return;
      bubbleRef.current?.hide();
      reviewRef.current?.hide();
    }

    function onSlashKey(e: KeyboardEvent): void {
      if (e.key !== "/") return;
      const { $from, empty } = ed.state.selection;
      if (!empty) return;
      if (
        $from.parent.type.name !== "paragraph" ||
        $from.parent.textContent.length > 0
      )
        return;
      e.preventDefault();
      openPalette();
    }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    editorRef.current?.addEventListener("keydown", onSlashKey);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
      editorRef.current?.removeEventListener("keydown", onSlashKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, addSourceOpenState, helpOpen]);

  return (
    <div className="ed-app app flex h-screen flex-col overflow-hidden bg-ed-bg text-ed-text antialiased [font-feature-settings:normal]">
      <TopBar
        doc={{
          name: docName,
          loaded: docLoaded,
          running: statusRunning,
          statusText,
        }}
        agentRailOpen={agentRailOpen}
        onToggleAgentRail={toggleAgentRail}
        onOpenHelp={() => setHelpOpen(true)}
        onUploadDoc={(file) => void docIo.upload(file)}
        onAddSource={() => setAddSourceOpen(true)}
        onExportMd={() => void docIo.exportMd()}
        onExportHtml={() => void docIo.exportHtml()}
        onScanDocument={() => runAgent(SCAN_PROMPT, "ask")}
        theme={theme}
        onCycleTheme={cycleTheme}
      />

      <div className="main flex min-h-0 flex-1 p-4 md:p-6">
        <section
          ref={editorPaneRef as React.RefObject<HTMLElement>}
          className="editor-pane relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-ed-border bg-ed-panel shadow-ed"
        >
          {editor && (
            <Toolbar
              editor={editor}
              onSetLink={() => void docIo.setLink(editor)}
              onInsertImage={() => void docIo.insertImage(editor)}
              onAskAI={openPalette}
            />
          )}

          <div className="editor-scroll ed-scroll flex-1 overflow-y-auto px-6 pb-28 pt-10 sm:px-10 lg:px-14 lg:pt-12">
            <div ref={editorRef} id="editor" />
          </div>

          {editor && (
            <ReviewLayer
              ref={reviewRef}
              editor={editor}
              revision={revision}
              bounds={bounds}
              onItemsChange={() => syncContextChips()}
              onDecision={onDecision}
            />
          )}
          {editor && (
            <SelectionBubble
              ref={bubbleRef}
              editor={editor}
              revision={revision}
              bounds={bounds}
              onAsk={openPalette}
              onQuickAction={(prompt) => runAgent(prompt, "agent")}
            />
          )}

          <StatusBar
            blocks={blocks}
            words={words}
            format={docFormat}
            chunks={docChunks}
            completion={{ enabled: completionEnabled, phase: completionPhase }}
            onToggleCompletion={() => setAutocomplete(!completionEnabled)}
          />
        </section>

        {agentRailOpen && (
          <div
            ref={railHandleRef}
            role="separator"
            aria-orientation="vertical"
            aria-controls="agent-rail"
            tabIndex={0}
            title="拖拽调整面板宽度（双击恢复默认，方向键微调）"
            aria-label="调整 Agent 面板宽度"
            className="rail-resizer group relative w-3.5 flex-none cursor-col-resize self-stretch touch-none"
          >
            <span className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ed-border-strong opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          </div>
        )}

        {agentRailOpen && (
          <AgentRail
            ref={sourcesPanelRef}
            session={session}
            now={now}
            busy={agentBusy}
            mode={mode}
            onModeChange={setMode}
            contextChips={contextChips}
            onSubmit={(message) => runAgent(message, mode)}
            onStop={stopAgent}
            onBeforeClear={beforeClearSession}
            onEditAction={onEditAction}
            onEditHover={onEditHover}
            onSourcesChange={syncContextChips}
            onPreviewSource={setPreviewSource}
            inputRef={agentInputRef}
          />
        )}
      </div>

      <Palette
        open={paletteOpen}
        selectionText={paletteSelectionText}
        onSubmit={({ prompt, mode: m }) => {
          setPaletteOpen(false);
          runAgent(prompt, m);
          editor?.commands.focus();
        }}
        onClose={closePalette}
      />
      <HelpModal open={helpOpen} onClose={() => setHelpOpen(false)} />
      <AddSourceModal
        open={addSourceOpenState}
        enabledSourceNames={() =>
          sourcesPanelRef.current?.enabledSourceNames() ?? []
        }
        onClose={() => setAddSourceOpen(false)}
        onAdd={(sources) => sourcesPanelRef.current?.addSources(sources)}
      />
      <SourcePreviewModal
        source={previewSource}
        onClose={() => setPreviewSource(null)}
      />
      <ConfirmHost />
      <ToastHost />

      {docIo.dragActive && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-[200] grid place-items-center border-[3px] border-dashed border-ed-primary bg-[rgba(91,91,214,0.08)] text-lg font-bold text-ed-primary"
        >
          释放以导入文档
        </div>
      )}
      <input
        ref={docIo.imageInputRef}
        type="file"
        hidden
        accept="image/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) docIo.handleImageFile(file);
        }}
      />
      <span className="hidden" data-mod-hint={MOD} />
    </div>
  );
}
