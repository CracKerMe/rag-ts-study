import type { Editor } from "@tiptap/core";
import { streamAgent } from "./agent/client.js";
import type { AgentEvent, AgentMode, EditProposal } from "./agent/protocol.js";
import { currentCompletion } from "./editor/ai-completion.js";
import { listSuggestions } from "./editor/ai-suggestion.js";
import { InlineCompletion } from "./editor/inline-completion.js";
import {
  resolveProposal,
  scanBlocks,
  selectionInfo,
  toDocBlocks,
} from "./editor/blocks.js";
import { bindToolbar, buildCommandMap, createEditor } from "./editor/setup.js";
import { $, $$, MOD, isModKey } from "./lib/dom.js";
import { renderBlock, renderInline } from "./lib/markdown.js";
import {
  AgentPanel,
  type AgentTurnView,
  type ContextChip,
} from "./ui/agent-panel.js";
import { SelectionBubble } from "./ui/bubble.js";
import { insertImage, setLink, setupDocIo } from "./ui/doc-io.js";
import { confirmDialog, confirmOpen } from "./ui/confirm.js";
import { addSourceOpen } from "./ui/add-source.js";
import { helpModalOpen, initHelpModal } from "./ui/help-modal.js";
import { initDropdowns, refreshDropdowns } from "./ui/dropdown.js";
import { Palette } from "./ui/palette.js";
import { setupRailResize } from "./ui/rail-resize.js";
import { ReviewLayer } from "./ui/review.js";
import { SourcePreview } from "./ui/source-preview.js";
import { SourcesPanel } from "./ui/sources-panel.js";
import { AddSourceModal } from "./ui/add-source.js";
import { toast } from "./ui/toast.js";

// ---------- 编辑器 ----------
const editorEl = $("#editor");
const editorPane = document.querySelector(".editor-pane") as HTMLElement;
const editorBounds = (): DOMRect => editorPane.getBoundingClientRect();

const editor: Editor = createEditor(editorEl, {
  onSelectionUpdate: () => {
    refreshToolbar();
    bubble.refresh(agentRunning);
    review.refresh();
    syncContextChips();
    completion.schedule();
  },
  onTransaction: () => {
    refreshToolbar();
    review.refresh();
  },
  onUpdate: () => {
    updateStats();
    syncContextChips();
    // 每敲一个字就重新计时：续写只在真正停手时出现
    completion.schedule();
  },
  onBlur: () => {
    completion.cancel();
    editor.commands.clearCompletion();
    const active = document.activeElement;
    if (active && (bubble.contains(active) || review.contains(active))) return;
    bubble.hide();
    review.hide();
  },
});

// bindToolbar 只负责命令按钮的 active 状态；下拉触发器的 label 同步
// 依赖这些 .active 类，所以必须包在 refresh 之后统一刷新。
const rawRefreshToolbar = bindToolbar(
  $("#toolbar"),
  editor,
  buildCommandMap(editor, {
    setLink: () => void setLink(editor),
    insertImage: () => void insertImage(editor),
  }),
);
function refreshToolbar(): void {
  rawRefreshToolbar();
  refreshDropdowns($("#toolbar"));
  // 光标进入表格时，工具条才露出「表格编辑」下拉与分隔线
  const inTable = editor.isActive("table");
  $$<HTMLElement>('#toolbar-table, [data-sep="table"]', $("#toolbar")).forEach(
    (el) => {
      el.hidden = !inTable;
    },
  );
}
// 分组下拉的开关 / 互斥 / 键盘导航 / 外部点击收起
initDropdowns($("#toolbar"));
// 顶栏「文档」下拉（导入 / 导出）单独一份互斥域，跟工具栏下拉互不影响
initDropdowns($(".topbar"));
initHelpModal();

// ---------- 审阅层 / 选区浮动条 / 指令面板 ----------
const review = new ReviewLayer(editor, editorBounds);
review.setOnChange(() => syncContextChips());
// 编辑器内浮窗 / ⌘↩ / ⌘⌫ / 全部采纳 也要把结果回写到右侧卡片，
// 否则在文档里已经采纳了，面板还停在「待审阅」。
review.setOnDecision((suggestionId, state) => {
  const proposalId = suggestionToProposal.get(suggestionId);
  if (proposalId) panel.setEditState(proposalId, state);
});

const palette = new Palette();

const bubble = new SelectionBubble(editor, editorBounds, {
  onAsk: () => openPalette(),
  onQuickAction: (prompt) => runAgent(prompt, "agent"),
});

// ---------- 行内自动续写 ----------
const completeToggle = $("#toggle-complete") as HTMLButtonElement;

/**
 * 什么时候不该冒出幽灵文字：
 * - Agent 正在跑：它马上要改这篇文档，两套 AI 产出叠在一起没法读；
 * - 文档里还有未审阅的 diff：此时正文里同时存在原文和新文，
 *   拿它当续写上下文只会得到胡言乱语，而且幽灵文字和 diff 装饰视觉上会打架；
 * - 有浮层挡着 / 编辑器没焦点：用户注意力根本不在正文上。
 */
const completion = new InlineCompletion(editor, {
  canTrigger: () =>
    editor.isFocused &&
    !agentRunning &&
    !palette.open &&
    !confirmOpen() &&
    !addSourceOpen() &&
    listSuggestions(editor).length === 0,
  onPhase: (phase) => (completeToggle.dataset.phase = phase),
});

const COMPLETE_PREF = "agent-editor:autocomplete";
function setAutocomplete(on: boolean): void {
  completion.setEnabled(on);
  completeToggle.setAttribute("aria-pressed", String(on));
  completeToggle.title = on
    ? "自动续写已开启：光标在段落末尾停住时给出一小段建议，Tab 采纳"
    : "自动续写已关闭";
  try {
    localStorage.setItem(COMPLETE_PREF, on ? "1" : "0");
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}
completeToggle.addEventListener("click", () =>
  setAutocomplete(!completion.isEnabled),
);

// ---------- Agent 面板 ----------
/** 提案 id -> 落到编辑器后的 suggestion id（无法定位时为 null） */
const proposalToSuggestion = new Map<string, string | null>();
/** 反向索引：suggestion id -> 提案 id，供审阅层回写卡片状态 */
const suggestionToProposal = new Map<string, string>();

/**
 * 卡片 <-> 正文的双向高亮联动。
 *
 * 一条建议在正文里落成 diff 后会拆成"划掉的原文"与"新增的替换"两段 Decoration，
 * 一次跨节点的替换甚至会拆成更多段——所以点亮一条建议要用 querySelectorAll
 * 把所有共享同一个 data-suggestion-id 的片段一起点亮，而不是只找第一个。
 */
function setDocHighlight(suggestionId: string, on: boolean): void {
  editorEl
    .querySelectorAll<HTMLElement>(
      `[data-suggestion-id="${CSS.escape(suggestionId)}"]`,
    )
    .forEach((node) => {
      node.classList.toggle("linked", on);
    });
}

// 正文 -> 卡片：鼠标划过 diff 片段时点亮对应卡片。
// Decoration 会随每次事务重新渲染，没法直接在 span 上挂监听器，只能在 editorEl 上做事件委托。
let hoveredSuggestionId: string | null = null;
editorEl.addEventListener("mouseover", (e) => {
  const target = (e.target as HTMLElement).closest?.(
    "[data-suggestion-id]",
  ) as HTMLElement | null;
  const id = target?.dataset.suggestionId ?? null;
  if (id === hoveredSuggestionId) return;
  if (hoveredSuggestionId) {
    setDocHighlight(hoveredSuggestionId, false);
    const prevProposal = suggestionToProposal.get(hoveredSuggestionId);
    if (prevProposal) panel.setEditHighlight(prevProposal, false);
  }
  hoveredSuggestionId = id;
  if (id) {
    setDocHighlight(id, true);
    const proposalId = suggestionToProposal.get(id);
    if (proposalId) panel.setEditHighlight(proposalId, true);
  }
});
// mouseleave 不冒泡，正合适——只在指针真正离开编辑区时才清掉高亮
editorEl.addEventListener("mouseleave", () => {
  if (!hoveredSuggestionId) return;
  setDocHighlight(hoveredSuggestionId, false);
  const proposalId = suggestionToProposal.get(hoveredSuggestionId);
  if (proposalId) panel.setEditHighlight(proposalId, false);
  hoveredSuggestionId = null;
});

const panel = new AgentPanel({
  onSubmit: (message, mode) => runAgent(message, mode),
  onStop: () => stopAgent(),
  // 卡片 -> 正文：鼠标划过卡片时点亮它对应的 diff 片段
  onEditHover: (proposalId, hovering) => {
    const suggestionId = proposalToSuggestion.get(proposalId);
    if (suggestionId) setDocHighlight(suggestionId, hovering);
  },
  beforeClear: async () => {
    const pending = listSuggestions(editor).length;
    return confirmDialog({
      title: "清空这轮会话？",
      body:
        "执行轨迹、回答与提案卡片都会被清掉，且无法恢复。" +
        (pending > 0
          ? `<br />文档里的 <b>${pending}</b> 处 diff 会<b>保留</b>，但你将看不到 Agent 当初给出的理由。`
          : ""),
      okLabel: "清空",
      danger: true,
    });
  },
  onEditAction: (proposalId, action) => {
    const suggestionId = proposalToSuggestion.get(proposalId);
    if (!suggestionId) {
      toast("这处改动已不在文档中", "err");
      return;
    }
    if (action === "focus") {
      review.focusSuggestion(suggestionId);
      return;
    }
    if (action === "accept") editor.commands.acceptSuggestion(suggestionId);
    else editor.commands.rejectSuggestion(suggestionId);
    panel.setEditState(
      proposalId,
      action === "accept" ? "accepted" : "rejected",
    );
    review.refresh();
  },
});
panel.setMode("agent");

// ---------- 检索来源面板 ----------
const sourcePreview = new SourcePreview();
const sourcesPanel = new SourcesPanel({
  onChange: () => syncContextChips(),
  onPreview: (source) => sourcePreview.show(source),
});
const addSourceModal = new AddSourceModal({
  onAdd: (sources) => sourcesPanel.addSources(sources),
});
$("#sources-add").addEventListener("click", () =>
  addSourceModal.show(sourcesPanel.enabledSourceNames()),
);
$("#sources-add-top").addEventListener("click", () =>
  addSourceModal.show(sourcesPanel.enabledSourceNames()),
);

const railSubhead = $("#rail-subhead");
const sourcesSection = $("#sources-panel");
const agentThread = $("#agent-thread");
const composerEl = $("#composer");
const agentClearBtn = $("#agent-clear") as HTMLButtonElement;

function setRailTab(tab: "chat" | "sources"): void {
  document
    .querySelectorAll<HTMLButtonElement>("#rail-tabs button[data-tab]")
    .forEach((btn) => {
      const selected = btn.dataset.tab === tab;
      btn.classList.toggle("active", selected);
      btn.setAttribute("aria-selected", String(selected));
    });
  const showChat = tab === "chat";
  railSubhead.hidden = !showChat;
  agentThread.hidden = !showChat;
  composerEl.hidden = !showChat;
  agentClearBtn.hidden = !showChat;
  sourcesSection.hidden = showChat;
  if (!showChat) void sourcesPanel.refresh();
}
document
  .querySelectorAll<HTMLButtonElement>("#rail-tabs button[data-tab]")
  .forEach((btn) => {
    btn.addEventListener("click", () =>
      setRailTab(btn.dataset.tab as "chat" | "sources"),
    );
  });

// ---------- 运行状态 ----------
let agentRunning = false;
let abortCurrent: (() => void) | null = null;

function openPalette(): void {
  const sel = selectionInfo(editor);
  palette.show({
    selectionText: sel?.text ?? "",
    onSubmit: ({ prompt, mode }) => runAgent(prompt, mode),
    onClose: () => editor.commands.focus(),
  });
}

function stopAgent(): void {
  if (!abortCurrent) return;
  abortCurrent();
  abortCurrent = null;
  // 面板可能是收起的，用 toast 兜住反馈，两条中断路径（Esc / 停止按钮）行为一致
  toast("已中断本轮推理，已产出的改动仍可审阅", "ok");
}

/**
 * 发起一轮 Agent 任务。
 *
 * 流程：快照当前文档块 → 流式接收事件 → 编辑提案实时落成编辑器里的 diff。
 * 提案一律不自动生效，全部进入审阅层等待人工 Accept。
 */
function runAgent(message: string, mode: AgentMode): void {
  if (agentRunning) {
    toast("Agent 正在执行，请先等待或点击停止", "err");
    return;
  }
  const ranges = scanBlocks(editor);
  const blocks = toDocBlocks(editor, ranges);
  const selection = selectionInfo(editor, ranges);

  bubble.hide();
  completion.cancel();
  editor.commands.clearCompletion();
  panel.addUserMessage(
    message,
    selection
      ? `选区 · ${selection.text.trim().length} 字`
      : `整篇文档 · ${blocks.length} 块`,
  );
  const turn = panel.startTurn();

  agentRunning = true;
  panel.setBusy(true);
  setStatus(
    "running",
    mode === "ask" ? "Agent 正在阅读文档" : "Agent 正在处理",
  );

  let appliedEdits = 0;
  const { done, abort } = streamAgent(
    {
      message,
      mode,
      blocks,
      selection,
      history: panel.history.slice(-6),
      enabledSources: sourcesPanel.getEnabledSources(),
    },
    { onEvent: (event) => handleEvent(event, turn, () => (appliedEdits += 1)) },
  );
  abortCurrent = abort;

  void done
    .then(({ aborted }) => {
      const tail = appliedEdits > 0 ? ` · ${appliedEdits} 处改动待审阅` : "";
      // 中断后不能报"完成"——那会让用户以为 Agent 已经把活干完了
      if (aborted) panel.finishTurn(turn, `已停止${tail}`, "stopped");
      else panel.finishTurn(turn, `完成${tail || ""}`);
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      turn.setStatus("error", `执行失败：${msg}`);
      toast(`Agent 执行失败：${msg}`, "err");
    })
    .finally(() => {
      agentRunning = false;
      abortCurrent = null;
      panel.setBusy(false);
      setStatus("idle", "");
      review.refresh();
      syncContextChips();
    });
}

function handleEvent(
  event: AgentEvent,
  turn: AgentTurnView,
  onApplied: () => void,
): void {
  switch (event.type) {
    case "step":
      turn.step(event.index);
      break;
    case "thinking":
      turn.thinking(event.content);
      break;
    case "tool_call":
      turn.toolCall(event.id, event.name, event.args);
      break;
    case "tool_result":
      turn.toolResult(event.id, event.name, event.ok, event.summary);
      break;
    case "delta":
      turn.answerDelta(event.content);
      panel.scroll();
      break;
    case "edit": {
      const applied = applyProposal(event.edit);
      panel.registerProposal(event.edit.id, turn);
      turn.addEdit(event.edit, applied ? "pending" : "unresolved");
      if (applied) onApplied();
      review.refresh();
      panel.scroll();
      break;
    }
    case "sources":
      turn.setSources(event.sources);
      break;
    case "error":
      turn.setStatus("error", event.message);
      toast(event.message, "err");
      break;
    case "done":
      break;
  }
}

/**
 * 把一条编辑提案落成编辑器中的 diff（原文划掉 + 新文高亮），等待人工审阅。
 * 定位失败时返回 false —— 宁可把这条提案标成「无法定位」，也不猜位置乱改。
 */
function applyProposal(edit: EditProposal): boolean {
  const target = resolveProposal(editor, edit);
  if (!target) {
    proposalToSuggestion.set(edit.id, null);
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

  const ok = editor.commands.proposeEdit({
    id,
    kind: edit.kind,
    from: target.from,
    to: target.to,
    html,
    block: isBlock,
    reason: edit.reason,
    origin: "agent",
  });

  proposalToSuggestion.set(edit.id, ok ? id : null);
  if (ok) suggestionToProposal.set(id, edit.id);
  return ok;
}

// ---------- 顶部状态 / 统计 ----------
const statusDot = $("#doc-status");
function setStatus(state: "idle" | "running", text: string): void {
  statusDot.className = `status ${state}`;
  statusDot.textContent = text;
  statusDot.hidden = !text;
}

function updateStats(): void {
  $("#stat-words").textContent = String(editor.getText().trim().length);
  $("#stat-blocks").textContent = String(editor.state.doc.childCount);
}

function syncContextChips(): void {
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
  const sources = sourcesPanel.summary();
  if (!sources) chips.push({ label: "⚠ 知识库为空", warn: true });
  else if (sources.enabled === 0)
    chips.push({ label: "⚠ 无已启用来源", warn: true });
  else if (sources.enabled < sources.total)
    chips.push({ label: `${sources.enabled}/${sources.total} 来源已启用` });
  panel.setContext(chips);
}

// ---------- 文档导入导出 ----------
async function confirmDiscardSuggestions(): Promise<boolean> {
  const pending = listSuggestions(editor).length;
  if (pending === 0) return true;
  const ok = await confirmDialog({
    title: "还有改动没审阅",
    body: `文档里还有 <b>${pending}</b> 处 AI 改动等着你点头。继续会先把它们<b>全部拒绝</b>（恢复原文）再执行。`,
    okLabel: "拒绝并继续",
    danger: true,
  });
  if (!ok) return false;
  await review.rejectAll(true);
  return true;
}

setupDocIo(editor, {
  beforeReplaceContent: confirmDiscardSuggestions,
  onLoaded: (state) => {
    proposalToSuggestion.clear();
    suggestionToProposal.clear();
    $("#doc-name").textContent = state.name;
    $("#doc-name").classList.add("loaded");
    $("#stat-format").textContent = state.format;
    $("#stat-chunks").textContent = String(state.chunks);
    updateStats();
    syncContextChips();
  },
});

// ---------- 全局交互 ----------
document.addEventListener("keydown", (e) => {
  // 确认弹窗自己接管键盘，全局快捷键一律让路
  if (confirmOpen() || addSourceOpen() || helpModalOpen()) return;

  // ⌘K：唤起指令面板（AI Native 的主入口，任何位置可用）
  if (isModKey(e) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    palette.open ? palette.close() : openPalette();
    return;
  }
  // ⌘\：收起 / 展开 Agent 面板
  if (isModKey(e) && e.key === "\\") {
    e.preventDefault();
    toggleAgentRail();
    return;
  }
  // ⇧⌥↑ / ⇧⌥↓：在改动之间跳转，不用去够底部导航条
  if (
    e.altKey &&
    e.shiftKey &&
    (e.key === "ArrowUp" || e.key === "ArrowDown")
  ) {
    if (review.count > 0) {
      e.preventDefault();
      review.stepBy(e.key === "ArrowDown" ? 1 : -1);
    }
    return;
  }
  // ⌘↩ / ⌘⌫：采纳 / 拒绝当前光标处的改动
  if (isModKey(e) && e.key === "Enter") {
    if (review.count > 0) {
      e.preventDefault();
      review.acceptFocusedOrJump();
    }
    return;
  }
  if (isModKey(e) && (e.key === "Backspace" || e.key === "Delete")) {
    if (review.count > 0) {
      e.preventDefault();
      review.rejectFocusedOrJump();
    }
    return;
  }
  // ⌘J：聚焦 Agent 输入框
  if (isModKey(e) && e.key.toLowerCase() === "j") {
    e.preventDefault();
    panel.focusInput();
    return;
  }
  if (e.key === "Escape") {
    // 逐层收起：先关最上面的浮层，最后才是中断 Agent。
    // 否则"按 Esc 关掉 ⌘K 面板"会顺手把正在跑的推理一起掐了。
    if (palette.open) {
      palette.close();
      return;
    }
    if (currentCompletion(editor)) {
      completion.cancel();
      editor.commands.clearCompletion();
      return;
    }
    if (!bubble.hidden || review.popoverOpen) {
      bubble.hide();
      review.hide();
      return;
    }
    if (agentRunning) stopAgent();
  }
});

document.addEventListener("mousedown", (e) => {
  const target = e.target as Node;
  if (bubble.contains(target) || review.contains(target)) return;
  if (editorEl.contains(target)) return;
  bubble.hide();
  review.hide();
});

// 在编辑器里输入 "/" 且处于空段落时，直接唤起指令面板
editorEl.addEventListener("keydown", (e) => {
  if (e.key !== "/") return;
  const { $from, empty } = editor.state.selection;
  if (!empty) return;
  if (
    $from.parent.type.name !== "paragraph" ||
    $from.parent.textContent.length > 0
  )
    return;
  e.preventDefault();
  openPalette();
});

$("#toolbar-ask").addEventListener("click", () => openPalette());

const railToggle = $("#toggle-agent") as HTMLButtonElement;
function setAgentRail(open: boolean): void {
  document.body.classList.toggle("agent-collapsed", !open);
  railToggle.setAttribute("aria-pressed", String(open));
  railToggle.title = open ? "收起 Agent 面板（⌘\\）" : "展开 Agent 面板（⌘\\）";
}
function toggleAgentRail(): void {
  setAgentRail(document.body.classList.contains("agent-collapsed"));
}
railToggle.addEventListener("click", () => toggleAgentRail());

// 编辑区一变宽窄，浮层的锚点就全过期了：选区浮动条直接收掉，审阅导航条重排
setupRailResize($("#rail-resizer"), {
  onResize: () => {
    bubble.hide();
    review.refresh();
  },
});
// 窄屏下面板是浮层，默认收起，免得一进来就盖住正文
setAgentRail(!window.matchMedia("(max-width: 900px)").matches);

// 快捷键提示
$("#hint-mod").textContent = MOD;
document.querySelectorAll<HTMLElement>("[data-mod]").forEach((node) => {
  node.textContent = (node.textContent ?? "").replace("⌘", MOD);
});

setStatus("idle", "");
updateStats();
syncContextChips();

let autocompletePref = true;
try {
  autocompletePref = localStorage.getItem(COMPLETE_PREF) !== "0";
} catch {
  /* 读不到就用默认值 */
}
setAutocomplete(autocompletePref);
