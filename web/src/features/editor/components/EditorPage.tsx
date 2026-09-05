import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "@tanstack/react-router";

import type { AgentMode, AgentPreset, SessionSummary } from "@/types/agent";

import { fetchPresets } from "@/features/agent-presets/api/presets";
import { PresetSettingsDialog } from "@/features/agent-presets/components/PresetSettingsDialog";
import { loadPresetId, savePresetId } from "@/features/agent-presets/lib/preset-storage";
import { SandboxPanel } from "@/features/agent-sandbox/components/SandboxPanel";
import { JobsPanel } from "@/features/agent-jobs/components/JobsPanel";
import { distillAnswer } from "@/features/sources/api/sources";
import { summarizeProvenance } from "@/features/editor/extensions/citation";
import { AgentRail } from "@/features/agent/components/AgentRail";
import { deleteSession } from "@/features/agent/api/sessions";
import { fetchCustomActions } from "@/features/custom-actions/api/custom-actions";
import { CustomActionsDialog } from "@/features/custom-actions/components/CustomActionsDialog";
import { toSelectionAction } from "@/features/custom-actions/lib/to-selection-action";
import type { CustomQuickAction } from "@/types/agent";
import { fetchDocument, reindexDocument, type SavedDocument } from "@/features/editor/api/document";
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
import { useAutoSave } from "@/features/editor/hooks/useAutoSave";
import { useDocIo } from "@/features/editor/hooks/useDocIo";
import { useDocStats } from "@/features/editor/hooks/useDocStats";
import { useViewState } from "@/features/editor/hooks/useViewState";
import { useEditorInstance } from "@/features/editor/hooks/useEditorInstance";
import { useEditorShortcuts } from "@/features/editor/hooks/useEditorShortcuts";
import { usePageEstimate } from "@/features/editor/hooks/usePageEstimate";
import { usePageSetup } from "@/features/editor/hooks/usePageSetup";
import type { OutlineSection } from "@/features/editor/lib/outline";
import type { RunningContext } from "@/features/editor/lib/running-head";
import { ExportDialog } from "@/features/editor/components/ExportDialog";
import { PageSetupDialog } from "@/features/editor/components/PageSetupDialog";
import { useInlineCompletion } from "@/features/editor/hooks/useInlineCompletion";
import { useBackgroundLint } from "@/features/editor/hooks/useBackgroundLint";
import { useCitationCheck } from "@/features/editor/hooks/useCitationCheck";
import { useProject } from "@/features/projects/hooks/useProject";
import type { SourcesPanelHandle } from "@/features/sources/components/SourcesPanel";
import { TopBar } from "@/components/layout/TopBar";
import { confirmDialog, confirmOpen } from "@/components/overlays/ConfirmHost";
import { toast } from "@/components/overlays/ToastHost";
import { MOD, REINDEX_IDLE_MS, whenIdle } from "@/lib/dom";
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
  const editorScrollRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<SelectionBubbleHandle>(null);
  const reviewRef = useRef<ReviewLayerHandle>(null);
  const sourcesPanelRef = useRef<SourcesPanelHandle>(null);
  const agentInputRef = useRef<HTMLTextAreaElement>(null);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;
  const reindexTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [docMeta, setDocMeta] = useState({ name: "未导入文档", loaded: false, format: "", chunks: 0 });
  const [status, setStatus] = useState({ running: false, text: "" });
  const [helpOpen, setHelpOpen] = useState(false);
  const [versionHistoryOpen, setVersionHistoryOpen] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [previewSource, setPreviewSource] = useState<{ docId: string; filename: string } | null>(null);
  const [mode, setMode] = useState<AgentMode>("agent");
  const [presets, setPresets] = useState<AgentPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [presetSettingsOpen, setPresetSettingsOpen] = useState(false);
  const [sandboxOpen, setSandboxOpen] = useState(false);
  const [jobsOpen, setJobsOpen] = useState(false);
  const [customActions, setCustomActions] = useState<CustomQuickAction[]>([]);
  const [customActionsOpen, setCustomActionsOpen] = useState(false);
  // 记住用户的选择；没选过时按屏宽给默认值——窄屏上正文、大纲、Agent 侧栏挤在一起谁都读不了，
  // 与 Agent 侧栏「≤900px 默认收起」是同一个取舍，只是大纲要跟正文和侧栏三者分宽度，门槛更高
  const [findOpen, setFindOpen] = useState(false);
  // onSelectionUpdate 的闭包跟着 editor 建一次就不再重建，读 state 会永远拿到 false
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;
  const [outlineOpen, setOutlineOpen] = useState(() => {
    try {
      const stored = localStorage.getItem("agent-editor:outline");
      if (stored !== null) return stored === "1";
    } catch {
      /* 隐私模式下读不到，退回按屏宽判断 */
    }
    return !window.matchMedia("(max-width: 1180px)").matches;
  });

  function toggleOutline(): void {
    setOutlineOpen((open) => {
      try {
        localStorage.setItem("agent-editor:outline", open ? "0" : "1");
      } catch {
        /* 隐私模式下写不了 localStorage，本次会话内的开合仍然生效 */
      }
      return !open;
    });
  }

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

  const { editorRef, editor, docRevision, selRevision, txRevision } = useEditorInstance({
    onSelectionUpdate: () => {
      // 查找条开着时每跳一处都会改选区，再弹出浮窗就正好盖住刚跳到的那处命中
      bubbleRef.current?.refresh(agent.runningRef.current || findOpenRef.current);
      completion.schedule();
      lint.schedule(false);
    },
    onTransaction: () => {},
    onUpdate: () => {
      completion.schedule();
      lint.schedule(true);
      autoSave.markDirty();
      if (reindexTimerRef.current) clearTimeout(reindexTimerRef.current);
      // 重新索引要把整篇 HTML 序列化再转 Markdown，是主线程上最贵的一次同步操作。
      // 停手 15s 后才排队，并且塞进浏览器空闲片刻里跑，绝不和用户打字抢主线程。
      reindexTimerRef.current = setTimeout(() => whenIdle(() => {
        if (!editor || !docMeta.loaded || listSuggestions(editor).length > 0) return;
        const markdown = turndown.turndown(getCleanHTML(editor)).trim();
        if (!markdown) return;
        void reindexDocument(projectId, markdown)
          .then(async (chunks) => {
            if (activeProjectRef.current !== projectId) return;
            setDocMeta((current) => ({ ...current, chunks }));
            await sourcesPanelRef.current?.refresh();
            citations.recheck();
          })
          .catch((err) => toast(`正文已保存，但知识库索引更新失败：${err instanceof Error ? err.message : String(err)}`, 'err'));
      }), REINDEX_IDLE_MS);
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
    if (reindexTimerRef.current) clearTimeout(reindexTimerRef.current);
  }, [projectId]);

  /**
   * 自动保存。载荷用 getCleanHTML 而不是 editor.getHTML()：正文里可能有未审阅的 Agent 提案，
   * 直接存原始 HTML 会把「新旧两份文本」一起固化进服务端，刷新后就再也分不开了。
   */
  const autoSave = useAutoSave(projectId, {
    // useAutoSave 每次渲染都会刷新这个回调，所以直接读闭包里的 editor / docMeta 就是最新的
    payload: () =>
      editor
        ? {
            html: getCleanHTML(editor),
            ...(docMeta.loaded ? { source: docMeta.name, format: docMeta.format, chunks: docMeta.chunks } : {}),
          }
        : null,
    onConflict: (remote) => void resolveSaveConflict(remote),
  });

  /**
   * 服务端那份正文比本地新（另一个标签页、或后台作业写过）。
   * 两条路都不能替用户选：覆盖会丢掉别处的改动，加载会丢掉本地未存的改动，
   * 所以这里摆明两边各自会失去什么，让用户点。
   */
  async function resolveSaveConflict(remote: SavedDocument): Promise<void> {
    const useMine = await confirmDialog({
      title: "这篇文档在别处被改过",
      body:
        "服务端上的版本比你手上的新（可能是另一个标签页，或一次后台作业写的）。<br/>" +
        "<b>用我的覆盖</b>：保留你现在看到的正文，别处那次改动仍能在「版本历史」里找回。",
      okLabel: "用我的覆盖",
      cancelLabel: "加载对方版本…",
      danger: true,
    });
    if (useMine) {
      await autoSave.overwrite();
      return;
    }
    // 加载对方版本会丢掉本地未保存的改动，而且不可撤销，所以要再确认一次 ——
    // 上一个弹窗按 Esc 关掉也会走到这里，不能让「随手关窗」等于「丢掉自己的稿子」
    const loadRemote = await confirmDialog({
      title: "加载服务端上的版本？",
      body: "你这边<b>还没保存的改动会丢失</b>，且无法撤销。不想二选一的话，直接关掉这个弹窗，稍后再点状态栏重试。",
      okLabel: "加载并丢弃本地改动",
      danger: true,
    });
    if (!loadRemote || !editor) return;
    editor.commands.setContent(remote.html || "<p></p>", false);
    setDocMeta({ name: remote.source ?? "未命名文档", loaded: true, format: remote.format ?? "", chunks: remote.chunks });
    citations.recheck();
    stats.refresh();
    chips.sync();
    autoSave.markSaved(getCleanHTML(editor), remote.updatedAt);
    toast("已加载服务端上的版本", "ok");
  }

  const pageSetup = usePageSetup(projectId);
  const pageCount = usePageEstimate(editorRef, docRevision, pageSetup.setup);
  // 重开文档时回到上次看的位置：长文每次从头滚回去找写到哪，是最没必要的一种损耗
  useViewState(editor, projectId, editorScrollRef, docMeta.loaded);
  const stats = useDocStats(editor, docRevision);

  // 页眉页脚里 {title} / {project} / {pages} 的取值来源。
  // {page} 恒为 1：连续流里只有一条页眉，没有「第几页」可言——UI 上也是这么说的。
  const runningContext: RunningContext = {
    title: docMeta.name,
    project: projectName || "",
    page: 1,
    pages: pageCount,
  };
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
    // 一致性巡检要检索知识库，范围必须跟着「来源」面板的勾选走——
    // 用户关掉的来源不该被巡检偷偷放回来当作判断依据
    () => sourcesPanelRef.current?.getEnabledSources(),
  );

  // 引用角标的过期检查。与校对不同，它不共用那套闸门：只查一次 SQLite 版本号、不碰 LLM，
  // 且"你依据的资料已经变了"在 Agent 正跑着的时候同样该说。
  const citations = useCitationCheck(editor, projectId);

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
  // 上下文标签不需要逐字跟手，防抖一下就不会挤在按键路径上
  // （以前 selectionUpdate / update / 这个 effect 三处各调一次，一次按键扫三遍文档）
  useEffect(() => {
    const timer = setTimeout(chips.sync, 200);
    return () => clearTimeout(timer);
  }, [docRevision, selRevision, chips.sync]);

  /**
   * 导入新文档 / 清空前的关口。两道确认：
   * 1. 未审阅的 AI 改动要么先处理掉，要么明确告知会被全部拒绝；
   * 2. 正文非空时，「整篇替换」本身就得用户点头——以前空手放行，误操作直接丢稿。
   */
  async function confirmDiscardSuggestions(): Promise<boolean> {
    if (!editor) return true;
    const pending = listSuggestions(editor).length;
    if (pending > 0) {
      const ok = await confirmDialog({
        title: "还有改动没审阅",
        body: `文档里还有 <b>${pending}</b> 处 AI 改动等着你点头。继续会先把它们<b>全部拒绝</b>（恢复原文）再执行。`,
        okLabel: "拒绝并继续",
        danger: true,
      });
      if (!ok) return false;
      await reviewRef.current?.rejectAll(true);
    }
    if (!editor.state.doc.textContent.trim()) return true;
    return confirmDialog({
      title: "导入会替换当前正文",
      body: "导入文档将<b>清空并替换</b>现在的全部正文内容。已保存的旧版本可以在「版本历史」里找回。",
      okLabel: "替换正文",
      danger: true,
    });
  }

  const docIo = useDocIo(editor, projectId, editorPaneRef, {
    beforeReplaceContent: confirmDiscardSuggestions,
    pageSetup: () => pageSetup.setup,
    runningContext: () => runningContext,
    onLoaded: (state) => {
      proposals.reset();
      setDocMeta({ name: state.name, loaded: true, format: state.format, chunks: state.chunks });
      citations.recheck();
      stats.refresh();
      chips.sync();
      // 导入是 setContent(emitUpdate=false)，不会触发 onUpdate；这里主动存一次，
      // 否则用户导入完直接关页面，服务端还停在上一份正文上。
      autoSave.markDirty();
    },
  });

  // 工具栏包了 memo，这几个回调必须身份稳定，否则每次渲染都是新箭头函数，
  // memo 直接失效、buildCommandMap 也跟着重建 35 个闭包。走 ref 取最新值。
  const docIoRef = useRef(docIo);
  docIoRef.current = docIo;
  const editorInstRef = useRef(editor);
  editorInstRef.current = editor;
  const openPageSetupRef = useRef(pageSetup.setOpen);
  openPageSetupRef.current = pageSetup.setOpen;

  const handleSetLink = useCallback(() => {
    const ed = editorInstRef.current;
    if (ed) void docIoRef.current.setLink(ed);
  }, []);
  const handleInsertImage = useCallback(() => {
    const ed = editorInstRef.current;
    if (ed) void docIoRef.current.insertImage(ed);
  }, []);
  const handleOpenPageSetup = useCallback(() => openPageSetupRef.current(true), []);

  // 挂载时加载该项目上次保存的正文（若从未保存过就保持编辑器默认的空文档）
  useEffect(() => {
    if (!editor) return;
    let cancelled = false;
    void fetchDocument(projectId).then((doc) => {
      if (cancelled || !doc?.html) return;
      editor.commands.setContent(doc.html, false);
      setDocMeta({ name: doc.source ?? "未命名文档", loaded: true, format: doc.format ?? "", chunks: doc.chunks });
      citations.recheck();
      stats.refresh();
      chips.sync();
      // 刚从服务端读回来的就是已保存状态，登记成基线：不登记的话第一次编辑会以为整篇都变了。
      // updatedAt 同时是并发写检测的版本号。
      autoSave.markSaved(getCleanHTML(editor), doc.updatedAt);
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

  /**
   * 换会话前的确认。和「清空」的区别要说清楚：旧会话没被删，只是被放下了，
   * 但正文里那些 diff 的理由会跟着旧会话一起离开视野——用户随时能切回去看。
   */
  async function confirmLeaveSession(action: string): Promise<boolean> {
    const pending = editor ? listSuggestions(editor).length : 0;
    if (session.messages.length === 0 || pending === 0) return true;
    return confirmDialog({
      title: `${action}？`,
      body: `文档里还有 <b>${pending}</b> 处 diff 没审阅。它们会<b>留在正文里</b>，但对应的理由会跟着当前会话一起收起来——切回这个会话就能重新看到。`,
      okLabel: action,
    });
  }

  function switchSession(id: string | null): void {
    void (async () => {
      if (!(await confirmLeaveSession(id ? "切换会话" : "开始新对话"))) return;
      agent.switchSession(id);
    })();
  }

  /** 删除历史会话：删的正好是当前这个时，界面要一起退回空态 */
  function removeSession(target: SessionSummary): void {
    void deleteSession(projectId, target.id);
    if (target.id === agent.sessionId) {
      agent.switchSession(null);
      session.clear();
    }
  }

  // 正文上方那条状态带要跟着 Agent 的步子走（「第 2 步 · 检索知识库…」），
  // 而不是从头到尾停在开跑那一刻的一句「正在处理」
  const lastTurnId = session.messages[session.messages.length - 1]?.turnId;
  const liveTurn = lastTurnId ? session.turns[lastTurnId] : undefined;
  const liveStatusText = liveTurn?.statusKind === 'running' ? liveTurn.statusText : status.text;

  /** 大纲点击：把光标放到这一节的标题上并滚过去，同时清掉可能挡视线的浮层 */
  function jumpToSection(section: OutlineSection): void {
    if (!editor) return;
    bubbleRef.current?.hide();
    editor.chain().focus().setTextSelection(section.pos).scrollIntoView().run();
  }

  /**
   * 「只让 AI 处理这一节」：先把整节选中，再走和选区一样的路径——
   * run() 本来就是从编辑器当前选区取上下文的，所以这里不需要另开一条参数通道。
   */
  function askAboutSection(section: OutlineSection): void {
    if (!editor) return;
    editor.chain().focus().setTextSelection({ from: section.from + 1, to: section.to - 1 }).scrollIntoView().run();
    // 等选区落定后再展开就地输入框，否则它测到的还是上一处选区的坐标
    requestAnimationFrame(() => {
      if (!bubbleRef.current?.openAsk()) palette.show();
    });
  }

  useEditorShortcuts({
    editor,
    editorRef,
    bubbleRef,
    reviewRef,
    agentInputRef,
    modalOpen: () => addSourceOpen || helpOpen || exportOpen,
    paletteOpen: () => palette.openRef.current,
    openPalette: palette.show,
    openInlineAsk: () => bubbleRef.current?.openAsk() ?? false,
    insertLink: handleSetLink,
    closePalette: palette.hide,
    toggleAgentRail: rail.toggle,
    toggleOutline,
    openFind: () => setFindOpen(true),
    findOpen: () => findOpen,
    closeFind: () => {
      setFindOpen(false);
      editor?.commands.focus();
    },
    cancelCompletion: completion.cancel,
    triggerCompletion: completion.trigger,
    regenerateCompletion: completion.regenerate,
    agentRunning: () => agent.runningRef.current,
    stopAgent: agent.stop,
    saveNow: () => {
      void autoSave.flush().then(() => toast("已保存", "ok"));
    },
  });

  return (
    <div className="ed-app ed-canvas app flex h-screen flex-col overflow-hidden text-ed-text antialiased [font-feature-settings:normal]">
      <TopBar
        doc={{ name: docMeta.name, loaded: docMeta.loaded, running: status.running, statusText: status.text }}
        projectName={projectName}
        agentRailOpen={rail.open}
        onToggleAgentRail={rail.toggle}
        outlineOpen={outlineOpen}
        onToggleOutline={toggleOutline}
        onOpenHelp={() => setHelpOpen(true)}
        onUploadDoc={(file) => void docIo.upload(file)}
        onAddSource={() => setAddSourceOpen(true)}
        onOpenExport={() => setExportOpen(true)}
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
          docRevision={docRevision}
          selRevision={selRevision}
          txRevision={txRevision}
          paneRef={editorPaneRef}
          scrollRef={editorScrollRef}
          editorRef={editorRef}
          reviewRef={reviewRef}
          bubbleRef={bubbleRef}
          stats={{ blocks: stats.blocks, words: stats.words, format: docMeta.format, chunks: docMeta.chunks }}
          save={{ state: autoSave.state, lastSavedAt: autoSave.lastSavedAt, error: autoSave.error, onSaveNow: () => void autoSave.flush() }}
          runningContext={runningContext}
          pageSetup={pageSetup.setup}
          paperProps={pageSetup.paperProps}
          onOpenPageSetup={handleOpenPageSetup}
          agent={{ running: status.running, text: liveStatusText, onStop: agent.stop }}
          find={{
            open: findOpen,
            onClose: () => {
              setFindOpen(false);
              editor?.commands.focus();
            },
            onAskAgent: (prompt) => agent.run(prompt, "agent"),
          }}
          outline={{
            open: outlineOpen,
            onJump: jumpToSection,
            onSectionAction: askAboutSection,
            onSectionReview: (ids, action) =>
              action === "accept" ? reviewRef.current?.acceptMany(ids) : reviewRef.current?.rejectMany(ids),
          }}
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
            consistencyEnabled: lint.consistencyEnabled,
            onToggleConsistency: () => lint.setConsistencyEnabled(!lint.consistencyEnabled),
          }}
          onSetLink={handleSetLink}
          onInsertImage={handleInsertImage}
          onAskAI={palette.show}
          onQuickAction={(prompt, m) => agent.run(prompt, m ?? "agent")}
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
            onSubmit={(message, mentions) => agent.run(message, mode, { sourceOverride: mentions })}
            sessionId={agent.sessionId}
            onSwitchSession={(id) => switchSession(id)}
            onNewSession={() => switchSession(null)}
            onDeleteSession={removeSession}
            onFollowUp={(prompt, m) => {
              setMode(m);
              agent.run(prompt, m);
            }}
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
            onDistill={async (answer: string) => {
              const result = await distillAnswer(projectId, answer);
              if (!result.ok) {
                toast(`沉淀失败：${result.error}`, 'err');
                return;
              }
              toast('已存进知识库，下次提问就能检索到', 'ok');
              await sourcesPanelRef.current?.refresh();
              chips.sync();
            }}
            onSourcesChange={() => {
              chips.sync();
              citations.recheck();
            }}
            onPreviewSource={setPreviewSource}
            inputRef={agentInputRef}
            presets={presets}
            activePresetId={activePresetId}
            onPresetChange={selectPreset}
            onOpenPresetSettings={() => setPresetSettingsOpen(true)}
            onOpenSandbox={() => setSandboxOpen(true)}
            onOpenJobs={() => setJobsOpen(true)}
          />
        </div>
      </div>

      <ExportDialog
        open={exportOpen}
        docTitle={runningContext.title}
        onClose={() => setExportOpen(false)}
        onExport={(format, name) => docIo.exportAs(format, name)}
        provenance={exportOpen && editor ? summarizeProvenance(editor.state.doc) : null}
      />
      <PageSetupDialog
        open={pageSetup.open}
        setup={pageSetup.setup}
        runningContext={runningContext}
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
      <JobsPanel open={jobsOpen} onClose={() => setJobsOpen(false)} projectId={projectId} editor={editor} />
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
            citations.recheck();
            stats.refresh();
            chips.sync();
            // 回退是服务端直接改的正文，本地已经和它一致，别再回存一遍
            autoSave.markSaved(getCleanHTML(editor), doc.updatedAt);
            if (doc.source) {
              const markdown = turndown.turndown(html).trim();
              void reindexDocument(projectId, markdown)
                .then(async (chunks) => {
                  if (activeProjectRef.current !== projectId) return;
                  setDocMeta((current) => ({ ...current, chunks }));
                  await sourcesPanelRef.current?.refresh();
                  citations.recheck();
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
