import { useEffect, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";

import type { AgentMode, AgentPreset } from "@/types/agent";

import { fetchPresets } from "@/features/agent-presets/api/presets";
import { PresetSettingsDialog } from "@/features/agent-presets/components/PresetSettingsDialog";
import { loadPresetId, savePresetId } from "@/features/agent-presets/lib/preset-storage";
import { SandboxPanel } from "@/features/agent-sandbox/components/SandboxPanel";
import { AgentRail } from "@/features/agent/components/AgentRail";
import { fetchCustomActions } from "@/features/custom-actions/api/custom-actions";
import { CustomActionsDialog } from "@/features/custom-actions/components/CustomActionsDialog";
import { toSelectionAction } from "@/features/custom-actions/lib/to-selection-action";
import type { CustomQuickAction } from "@/types/agent";
import { fetchDocument, reindexDocument, saveDocument, type SavedDocument } from "@/features/editor/api/document";
import { getCleanHTML } from "@/features/editor/lib/clean-html";
import { useAgentRail } from "@/features/agent/hooks/useAgentRail";
import { useAgentRunner } from "@/features/agent/hooks/useAgentRunner";
import { useAgentSession } from "@/features/agent/hooks/useAgentSession";
import { useContextChips } from "@/features/agent/hooks/useContextChips";
import { useProposalBridge } from "@/features/agent/hooks/useProposalBridge";
import { AgentRailResizer } from "@/features/editor/components/AgentRailResizer";
import { EditorOverlays } from "@/features/editor/components/EditorOverlays";
import { EditorPane } from "@/features/editor/components/EditorPane";
import type { ReviewLayerHandle } from "@/features/editor/components/ReviewLayer";
import type { SelectionBubbleHandle } from "@/features/editor/components/SelectionBubble";
import { listSuggestions } from "@/features/editor/extensions/ai-suggestion";
import { useCommandPalette } from "@/features/editor/hooks/useCommandPalette";
import { useDocIo } from "@/features/editor/hooks/useDocIo";
import { useDocStats } from "@/features/editor/hooks/useDocStats";
import { useEditorInstance } from "@/features/editor/hooks/useEditorInstance";
import { useEditorShortcuts } from "@/features/editor/hooks/useEditorShortcuts";
import { usePageSetup } from "@/features/editor/hooks/usePageSetup";
import { PageSetupDialog } from "@/features/editor/components/PageSetupDialog";
import { useInlineCompletion } from "@/features/editor/hooks/useInlineCompletion";
import { useBackgroundLint } from "@/features/editor/hooks/useBackgroundLint";
import { useProject } from "@/features/projects/hooks/useProject";
import type { SourcesPanelHandle } from "@/features/sources/components/SourcesPanel";
import { TopBar } from "@/components/layout/TopBar";
import { confirmDialog, confirmOpen } from "@/components/overlays/ConfirmHost";
import { toast } from "@/components/overlays/ToastHost";
import { MOD } from "@/lib/dom";
import { turndown } from "@/lib/markdown";
import { useTheme } from "@/hooks/useTheme";

import "@/app/styles/editor.css";

const SCAN_PROMPT =
  "请通读全文，主动找出可能的事实错误、术语口径不一致、引用缺失或表述矛盾之处，最多列出 5 条，逐条给出所在位置与简要说明；没有问题就直说没发现明显问题。";

/**
 * Agent Editor 的编排层。
 *
 * 这里只做三件事：把各领域的 hook 拼起来、把它们之间的回调接上、渲染三段主干布局
 * （顶栏 / 正文区 / Agent 侧栏）。任何一段具体逻辑都不该长在这个文件里——
 * 状态机在 hooks/，纯计算在 lib/，网络在 api/，浮层在 EditorOverlays。
 */
export function EditorPage() {
  const { projectId } = useParams({ from: "/editor/$projectId" });
  const projectName = useProject(projectId);

  useEffect(() => {
    document.title = "Agent Editor · AI Native 文档工作台";
  }, []);

  const editorPaneRef = useRef<HTMLElement>(null);
  const bubbleRef = useRef<SelectionBubbleHandle>(null);
  const reviewRef = useRef<ReviewLayerHandle>(null);
  const sourcesPanelRef = useRef<SourcesPanelHandle>(null);
  const agentInputRef = useRef<HTMLTextAreaElement>(null);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reindexTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [docMeta, setDocMeta] = useState({ name: "未导入文档", loaded: false, format: "", chunks: 0 });
  const [status, setStatus] = useState({ running: false, text: "" });
  const [helpOpen, setHelpOpen] = useState(false);
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [previewSource, setPreviewSource] = useState<{ docId: string; filename: string } | null>(null);
  const [mode, setMode] = useState<AgentMode>("agent");
  const [presets, setPresets] = useState<AgentPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [presetSettingsOpen, setPresetSettingsOpen] = useState(false);
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [customActions, setCustomActions] = useState<CustomQuickAction[]>([]);
  const [customActionsOpen, setCustomActionsOpen] = useState(false);

  function reloadCustomActions(): void {
    void fetchCustomActions(projectId).then(setCustomActions);
  }

  useEffect(() => {
    reloadCustomActions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  function reloadPresets(): void {
    void fetchPresets(projectId).then((list) => {
      setPresets(list);
      setActivePresetId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        const stored = loadPresetId(projectId);
        if (stored && list.some((p) => p.id === stored)) return stored;
        return list.find((p) => p.isDefault)?.id ?? list[0]?.id ?? null;
      });
    });
  }

  useEffect(() => {
    reloadPresets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  function selectPreset(id: string): void {
    setActivePresetId(id);
    savePresetId(projectId, id);
  }

  const { editorRef, editor, revision } = useEditorInstance({
    onSelectionUpdate: () => {
      bubbleRef.current?.refresh(agent.runningRef.current);
      chips.sync();
      completion.schedule();
      lint.schedule(false);
    },
    onTransaction: () => {},
    onUpdate: () => {
      chips.sync();
      completion.schedule();
      lint.schedule(true);
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      saveTimerRef.current = setTimeout(() => {
        if (!editor) return;
        // 用 getCleanHTML 而不是 editor.getHTML()：正文里可能有未审阅的 Agent 提案，
        // 直接存原始 HTML 会把「新旧两份文本」一起固化进服务端，刷新后就再也分不开了。
        void saveDocument(projectId, {
          html: getCleanHTML(editor),
          ...(docMeta.loaded ? { source: docMeta.name, format: docMeta.format, chunks: docMeta.chunks } : {}),
        }).catch(() => {});
      }, 1000);
      if (reindexTimerRef.current) clearTimeout(reindexTimerRef.current);
      reindexTimerRef.current = setTimeout(() => {
        if (!editor || !docMeta.loaded || listSuggestions(editor).length > 0) return;
        const markdown = turndown.turndown(getCleanHTML(editor)).trim();
        if (!markdown) return;
        void reindexDocument(projectId, markdown)
          .then(async (chunks) => {
            if (activeProjectRef.current !== projectId) return;
            setDocMeta((current) => ({ ...current, chunks }));
            await sourcesPanelRef.current?.refresh();
          })
          .catch((err) => toast(`正文已保存，但知识库索引更新失败：${err instanceof Error ? err.message : String(err)}`, 'err'));
      }, 5000);
    },
    onBlur: (event) => {
      completion.cancel();
      editor?.commands.clearCompletion();
      const active = event.relatedTarget as HTMLElement | null;
      if (active && (bubbleRef.current?.contains(active) || reviewRef.current?.contains(active))) return;
      bubbleRef.current?.hide();
      reviewRef.current?.hide();
    },
  });

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (reindexTimerRef.current) clearTimeout(reindexTimerRef.current);
  }, [projectId]);

  const pageSetup = usePageSetup(projectId);
  const stats = useDocStats(editor, revision);
  const palette = useCommandPalette(editor);
  const { theme, cycle: cycleTheme } = useTheme();
  const chips = useContextChips(editor, sourcesPanelRef);
  const rail = useAgentRail(() => bubbleRef.current?.hide());

  // 正文里同时存在原文和新文时，拿它当续写上下文只会得到胡言乱语，所以有待审阅的 diff 就不续写
  const completion = useInlineCompletion(
    editor,
    projectId,
    () =>
      !!editor &&
      editor.isFocused &&
      !agent.runningRef.current &&
      !palette.openRef.current &&
      !confirmOpen() &&
      !addSourceOpen &&
      listSuggestions(editor).length === 0,
  );

  // 后台校对与续写共用同一套闸门：Agent 在跑、浮层打开、有待审阅 diff 时都不该悄悄发起新请求
  const lint = useBackgroundLint(
    editor,
    projectId,
    () =>
      !!editor &&
      !agent.runningRef.current &&
      !palette.openRef.current &&
      !confirmOpen() &&
      !addSourceOpen &&
      listSuggestions(editor).length === 0,
  );

  const session = useAgentSession();
  const proposals = useProposalBridge(editor, editorRef, session, (id) =>
    reviewRef.current?.focusSuggestion(id),
  );

  const agent = useAgentRunner(editor, projectId, session, proposals, {
    enabledSources: () => sourcesPanelRef.current?.getEnabledSources(),
    presetId: () => activePresetId ?? undefined,
    onBeforeRun: () => {
      bubbleRef.current?.hide();
      completion.cancel();
      editor?.commands.clearCompletion();
    },
    onSettled: () => chips.sync(),
    onStatus: (state, text) => setStatus({ running: state === "running", text }),
  });

  // 依赖 chips.sync（已 useCallback 记忆化）而不是 chips 对象本身 ——
  // 后者每次渲染都是新字面量，会把这个 effect 变成无限循环
  useEffect(() => {
    chips.sync();
  }, [revision, chips.sync]);

  /** 导入新文档 / 清空前的关口：未审阅的改动要么先处理掉，要么明确告知会被全部拒绝 */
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

  const docIo = useDocIo(editor, projectId, {
    beforeReplaceContent: confirmDiscardSuggestions,
    pageSetup: () => pageSetup.setup,
    onLoaded: (state) => {
      proposals.reset();
      setDocMeta({ name: state.name, loaded: true, format: state.format, chunks: state.chunks });
      stats.refresh();
      chips.sync();
    },
  });

  // 挂载时加载该项目上次保存的正文（若从未保存过就保持编辑器默认的空文档）
  useEffect(() => {
    if (!editor) return;
    let cancelled = false;
    void fetchDocument(projectId).then((doc) => {
      if (cancelled || !doc?.html) return;
      editor.commands.setContent(doc.html, false);
      setDocMeta({ name: doc.source ?? "未命名文档", loaded: true, format: doc.format ?? "", chunks: doc.chunks });
      stats.refresh();
      chips.sync();
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, projectId]);

  /** 清空会话前的确认：diff 会留在正文里，但 Agent 给出的理由会一起消失 */
  async function beforeClearSession(): Promise<boolean> {
    const pending = editor ? listSuggestions(editor).length : 0;
    return confirmDialog({
      title: "清空这轮会话？",
      body: `执行轨迹、回答与提案卡片都会被清掉，且无法恢复。${pending > 0 ? `<br />文档里的 <b>${pending}</b> 处 diff 会<b>保留</b>，但你将看不到 Agent 当初给出的理由。` : ""}`,
      okLabel: "清空",
      danger: true,
    });
  }

  /** 清空会话：连服务端存的这个 session 一起删掉，否则刷新页面后又会被拉回来 */
  function clearSession(): void {
    agent.clearPersisted();
    session.clear();
  }

  useEditorShortcuts({
    editor,
    editorRef,
    bubbleRef,
    reviewRef,
    agentInputRef,
    modalOpen: () => addSourceOpen || helpOpen,
    paletteOpen: () => palette.openRef.current,
    openPalette: palette.show,
    togglePalette: () => (palette.openRef.current ? palette.hide() : palette.show()),
    closePalette: palette.hide,
    toggleAgentRail: rail.toggle,
    cancelCompletion: completion.cancel,
    triggerCompletion: completion.trigger,
    regenerateCompletion: completion.regenerate,
    agentRunning: () => agent.runningRef.current,
    stopAgent: agent.stop,
  });

  return (
    <div className="ed-app ed-canvas app flex h-screen flex-col overflow-hidden text-ed-text antialiased [font-feature-settings:normal]">
      <TopBar
        doc={{ name: docMeta.name, loaded: docMeta.loaded, running: status.running, statusText: status.text }}
        projectName={projectName}
        agentRailOpen={rail.open}
        onToggleAgentRail={rail.toggle}
        onOpenHelp={() => setHelpOpen(true)}
        onUploadDoc={(file) => void docIo.upload(file)}
        onAddSource={() => setAddSourceOpen(true)}
        onExportMd={() => void docIo.exportMd()}
        onExportHtml={() => void docIo.exportHtml()}
        onPrint={() => void docIo.printDoc()}
        onOpenPageSetup={() => pageSetup.setOpen(true)}
        onScanDocument={() => agent.run(SCAN_PROMPT, "ask")}
        onOpenVersionHistory={() => setVersionHistoryOpen(true)}
        onOpenGlossary={() => setGlossaryOpen(true)}
        theme={theme}
        onCycleTheme={cycleTheme}
      />

      <div className="main flex min-h-0 flex-1 p-4 md:p-6">
        <EditorPane
          editor={editor}
          revision={revision}
          paneRef={editorPaneRef}
          editorRef={editorRef}
          reviewRef={reviewRef}
          bubbleRef={bubbleRef}
          stats={{ blocks: stats.blocks, words: stats.words, format: docMeta.format, chunks: docMeta.chunks }}
          pageSetup={pageSetup.setup}
          paperProps={pageSetup.paperProps}
          onOpenPageSetup={() => pageSetup.setOpen(true)}
          completion={{
            enabled: completion.enabled,
            phase: completion.phase,
            useKnowledge: completion.useKnowledge,
            speed: completion.speed,
            projectId,
            onToggle: () => completion.setEnabled(!completion.enabled),
            onToggleKnowledge: () => completion.setUseKnowledge(!completion.useKnowledge),
            onSpeedChange: completion.setSpeed,
            lintEnabled: lint.enabled,
            onToggleLint: () => lint.setEnabled(!lint.enabled),
          }}
          onSetLink={() => {
            if (editor) void docIo.setLink(editor);
          }}
          onInsertImage={() => {
            if (editor) void docIo.insertImage(editor);
          }}
          onAskAI={palette.show}
          onQuickAction={(prompt) => agent.run(prompt, "agent")}
          onReviewItemsChange={chips.sync}
          onDecision={proposals.onDecision}
          customActions={customActions.map(toSelectionAction)}
        />

        {rail.open && <AgentRailResizer handleRef={rail.handleRef} />}
        <div className={rail.open ? "contents" : "hidden"}>
          <AgentRail
            ref={sourcesPanelRef}
            projectId={projectId}
            session={session}
            now={agent.now}
            busy={agent.busy}
            mode={mode}
            onModeChange={setMode}
            contextChips={chips.chips}
            onSubmit={(message) => agent.run(message, mode)}
            onStop={agent.stop}
            onBeforeClear={beforeClearSession}
            onClear={clearSession}
            onEditAction={proposals.onEditAction}
            onEditHover={proposals.onEditHover}
            onEditActionMany={proposals.onEditActionMany}
            onRegenerate={(turnId) => {
              const removed = session.regenerateFrom(turnId);
              if (removed) agent.run(removed.text, mode);
            }}
            onSourcesChange={chips.sync}
            onPreviewSource={setPreviewSource}
            inputRef={agentInputRef}
            presets={presets}
            activePresetId={activePresetId}
            onPresetChange={selectPreset}
            onOpenPresetSettings={() => setPresetSettingsOpen(true)}
            onOpenSandbox={() => setSandboxOpen(true)}
          />
        </div>
      </div>

      <PageSetupDialog
        open={pageSetup.open}
        setup={pageSetup.setup}
        onChange={pageSetup.setSetup}
        onReset={pageSetup.reset}
        onClose={() => pageSetup.setOpen(false)}
      />
      <PresetSettingsDialog
        open={presetSettingsOpen}
        projectId={projectId}
        presets={presets}
        onClose={() => setPresetSettingsOpen(false)}
        onChanged={reloadPresets}
      />
      <SandboxPanel open={sandboxOpen} onClose={() => setSandboxOpen(false)} editor={editor} projectId={projectId} presets={presets} />
      <CustomActionsDialog
        open={customActionsOpen}
        projectId={projectId}
        actions={customActions}
        onClose={() => setCustomActionsOpen(false)}
        onChanged={reloadCustomActions}
      />

      <EditorOverlays
        projectId={projectId}
        palette={{
          open: palette.open,
          selectionText: palette.selectionText,
          selectionCtx: palette.selectionCtx,
          onSubmit: ({ prompt, mode: m }) => {
            palette.hide();
            agent.run(prompt, m);
          },
          onClose: palette.hide,
          customActions: customActions.map(toSelectionAction),
          onManageCustomActions: () => setCustomActionsOpen(true),
        }}
        help={{ open: helpOpen, onClose: () => setHelpOpen(false) }}
        versionHistory={{
          open: versionHistoryOpen,
          onClose: () => setVersionHistoryOpen(false),
          onRestored: (doc: SavedDocument) => {
            if (!editor) return;
            const html = doc.html || "<p></p>";
            editor.commands.setContent(html, false);
            setDocMeta({ name: doc.source ?? "未命名文档", loaded: true, format: doc.format ?? "", chunks: doc.chunks });
            stats.refresh();
            chips.sync();
            if (doc.source) {
              const markdown = turndown.turndown(html).trim();
              void reindexDocument(projectId, markdown)
                .then(async (chunks) => {
                  if (activeProjectRef.current !== projectId) return;
                  setDocMeta((current) => ({ ...current, chunks }));
                  await sourcesPanelRef.current?.refresh();
                })
                .catch((err) => toast(`版本已恢复，但知识库索引更新失败：${err instanceof Error ? err.message : String(err)}`, "err"));
            }
          },
        }}
        glossary={{ open: glossaryOpen, onClose: () => setGlossaryOpen(false) }}
        addSource={{
          open: addSourceOpen,
          enabledDocIds: () => sourcesPanelRef.current?.enabledDocIds() ?? [],
          onClose: () => setAddSourceOpen(false),
          onAdd: (docIds) => sourcesPanelRef.current?.addSources(docIds),
        }}
        preview={{ source: previewSource, onClose: () => setPreviewSource(null) }}
        dragActive={docIo.dragActive}
        imageInputRef={docIo.imageInputRef}
        onImageFile={docIo.handleImageFile}
      />

      <span className="hidden" data-mod-hint={MOD} />
    </div>
  );
}
