import type { Editor } from '@tiptap/core';
import { streamAgent } from './agent/client.js';
import type { AgentEvent, AgentMode, EditProposal } from './agent/protocol.js';
import { listSuggestions } from './editor/ai-suggestion.js';
import { resolveProposal, scanBlocks, selectionInfo, toDocBlocks } from './editor/blocks.js';
import { bindToolbar, buildCommandMap, createEditor } from './editor/setup.js';
import { $, MOD, isModKey } from './lib/dom.js';
import { renderBlock, renderInline } from './lib/markdown.js';
import { AgentPanel, type AgentTurnView } from './ui/agent-panel.js';
import { SelectionBubble } from './ui/bubble.js';
import { insertImage, setLink, setupDocIo } from './ui/doc-io.js';
import { Palette } from './ui/palette.js';
import { ReviewLayer } from './ui/review.js';
import { toast } from './ui/toast.js';

// ---------- 编辑器 ----------
const editorEl = $('#editor');
const editorPane = document.querySelector('.editor-pane') as HTMLElement;
const editorBounds = (): DOMRect => editorPane.getBoundingClientRect();

const editor: Editor = createEditor(editorEl, {
  onSelectionUpdate: () => {
    refreshToolbar();
    bubble.refresh(agentRunning);
    review.refresh();
    syncContextChips();
  },
  onTransaction: () => {
    refreshToolbar();
    review.refresh();
  },
  onUpdate: () => {
    updateStats();
    syncContextChips();
  },
  onBlur: () => {
    const active = document.activeElement;
    if (active && (bubble.contains(active) || review.contains(active))) return;
    bubble.hide();
    review.hide();
  },
});

const refreshToolbar = bindToolbar(
  $('#toolbar'),
  editor,
  buildCommandMap(editor, { setLink: () => setLink(editor), insertImage: () => insertImage(editor) }),
);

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
  onQuickAction: (prompt) => runAgent(prompt, 'agent'),
});

// ---------- Agent 面板 ----------
/** 提案 id -> 落到编辑器后的 suggestion id（无法定位时为 null） */
const proposalToSuggestion = new Map<string, string | null>();
/** 反向索引：suggestion id -> 提案 id，供审阅层回写卡片状态 */
const suggestionToProposal = new Map<string, string>();

const panel = new AgentPanel({
  onSubmit: (message, mode) => runAgent(message, mode),
  onStop: () => stopAgent(),
  onEditAction: (proposalId, action) => {
    const suggestionId = proposalToSuggestion.get(proposalId);
    if (!suggestionId) {
      toast('这处改动已不在文档中', 'err');
      return;
    }
    if (action === 'focus') {
      review.focusSuggestion(suggestionId);
      return;
    }
    if (action === 'accept') editor.commands.acceptSuggestion(suggestionId);
    else editor.commands.rejectSuggestion(suggestionId);
    panel.setEditState(proposalId, action === 'accept' ? 'accepted' : 'rejected');
    review.refresh();
  },
});
panel.setMode('agent');

// ---------- 运行状态 ----------
let agentRunning = false;
let abortCurrent: (() => void) | null = null;

function openPalette(): void {
  const sel = selectionInfo(editor);
  palette.show({
    selectionText: sel?.text ?? '',
    onSubmit: ({ prompt, mode }) => runAgent(prompt, mode),
    onClose: () => editor.commands.focus(),
  });
}

function stopAgent(): void {
  abortCurrent?.();
  abortCurrent = null;
}

/**
 * 发起一轮 Agent 任务。
 *
 * 流程：快照当前文档块 → 流式接收事件 → 编辑提案实时落成编辑器里的 diff。
 * 提案一律不自动生效，全部进入审阅层等待人工 Accept。
 */
function runAgent(message: string, mode: AgentMode): void {
  if (agentRunning) {
    toast('Agent 正在执行，请先等待或点击停止', 'err');
    return;
  }
  const ranges = scanBlocks(editor);
  const blocks = toDocBlocks(editor, ranges);
  const selection = selectionInfo(editor, ranges);

  bubble.hide();
  panel.addUserMessage(message, selection ? `选区 · ${selection.text.trim().length} 字` : `整篇文档 · ${blocks.length} 块`);
  const turn = panel.startTurn();

  agentRunning = true;
  panel.setBusy(true);
  setStatus('running', mode === 'ask' ? 'Agent 正在阅读文档' : 'Agent 正在处理');

  let appliedEdits = 0;
  const { done, abort } = streamAgent(
    { message, mode, blocks, selection, history: panel.history.slice(-6) },
    { onEvent: (event) => handleEvent(event, turn, () => (appliedEdits += 1)) },
  );
  abortCurrent = abort;

  void done
    .then(() => {
      panel.finishTurn(turn, appliedEdits > 0 ? `完成 · ${appliedEdits} 处改动待审阅` : '完成');
    })
    .catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      turn.setStatus('error', `执行失败：${msg}`);
      toast(`Agent 执行失败：${msg}`, 'err');
    })
    .finally(() => {
      agentRunning = false;
      abortCurrent = null;
      panel.setBusy(false);
      setStatus('idle', '');
      review.refresh();
      syncContextChips();
    });
}

function handleEvent(event: AgentEvent, turn: AgentTurnView, onApplied: () => void): void {
  switch (event.type) {
    case 'step':
      turn.step(event.index);
      break;
    case 'thinking':
      turn.thinking(event.content);
      break;
    case 'tool_call':
      turn.toolCall(event.id, event.name, event.args);
      break;
    case 'tool_result':
      turn.toolResult(event.id, event.ok, event.summary);
      break;
    case 'delta':
      turn.answerDelta(event.content);
      panel.scroll();
      break;
    case 'edit': {
      const applied = applyProposal(event.edit);
      panel.registerProposal(event.edit.id, turn);
      turn.addEdit(event.edit, applied ? 'pending' : 'unresolved');
      if (applied) onApplied();
      review.refresh();
      panel.scroll();
      break;
    }
    case 'sources':
      turn.setSources(event.sources);
      break;
    case 'error':
      turn.setStatus('error', event.message);
      toast(event.message, 'err');
      break;
    case 'done':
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
    edit.kind === 'delete' ? '' : isBlock ? renderBlock(edit.replacement) : renderInline(edit.replacement);

  const ok = editor.commands.proposeEdit({
    id,
    kind: edit.kind,
    from: target.from,
    to: target.to,
    html,
    block: isBlock,
    reason: edit.reason,
    origin: 'agent',
  });

  proposalToSuggestion.set(edit.id, ok ? id : null);
  if (ok) suggestionToProposal.set(id, edit.id);
  return ok;
}

// ---------- 顶部状态 / 统计 ----------
const statusDot = $('#doc-status');
function setStatus(state: 'idle' | 'running', text: string): void {
  statusDot.className = `status ${state}`;
  statusDot.textContent = text;
  statusDot.hidden = !text;
}

function updateStats(): void {
  $('#stat-words').textContent = String(editor.getText().trim().length);
  $('#stat-blocks').textContent = String(editor.state.doc.childCount);
}

function syncContextChips(): void {
  const sel = selectionInfo(editor);
  const pending = listSuggestions(editor).length;
  const chips = [sel ? `选区 ${sel.text.trim().length} 字` : `整篇文档 ${editor.state.doc.childCount} 块`];
  if (pending > 0) chips.push(`${pending} 处待审阅`);
  panel.setContext(chips);
}

// ---------- 文档导入导出 ----------
function confirmDiscardSuggestions(): boolean {
  const pending = listSuggestions(editor).length;
  if (pending === 0) return true;
  if (!confirm(`还有 ${pending} 处 AI 改动未审阅。继续将先全部拒绝（恢复原文），是否继续？`)) return false;
  review.rejectAll(true);
  return true;
}

setupDocIo(editor, {
  beforeReplaceContent: confirmDiscardSuggestions,
  onLoaded: (state) => {
    proposalToSuggestion.clear();
    suggestionToProposal.clear();
    $('#doc-name').textContent = state.name;
    $('#doc-name').classList.add('loaded');
    $('#stat-format').textContent = state.format;
    $('#stat-chunks').textContent = String(state.chunks);
    updateStats();
    syncContextChips();
  },
});

// ---------- 全局交互 ----------
document.addEventListener('keydown', (e) => {
  // ⌘K：唤起指令面板（AI Native 的主入口，任何位置可用）
  if (isModKey(e) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    palette.open ? palette.close() : openPalette();
    return;
  }
  // ⌘↩ / ⌘⌫：采纳 / 拒绝当前光标处的改动
  if (isModKey(e) && e.key === 'Enter') {
    if (review.count > 0) {
      e.preventDefault();
      review.acceptFocusedOrJump();
    }
    return;
  }
  if (isModKey(e) && (e.key === 'Backspace' || e.key === 'Delete')) {
    if (review.count > 0) {
      e.preventDefault();
      review.rejectFocusedOrJump();
    }
    return;
  }
  // ⌘J：聚焦 Agent 输入框
  if (isModKey(e) && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    panel.focusInput();
    return;
  }
  if (e.key === 'Escape') {
    bubble.hide();
    review.hide();
    if (agentRunning) stopAgent();
  }
});

document.addEventListener('mousedown', (e) => {
  const target = e.target as Node;
  if (bubble.contains(target) || review.contains(target)) return;
  if (editorEl.contains(target)) return;
  bubble.hide();
  review.hide();
});

// 在编辑器里输入 "/" 且处于空段落时，直接唤起指令面板
editorEl.addEventListener('keydown', (e) => {
  if (e.key !== '/') return;
  const { $from, empty } = editor.state.selection;
  if (!empty) return;
  if ($from.parent.type.name !== 'paragraph' || $from.parent.textContent.length > 0) return;
  e.preventDefault();
  openPalette();
});

$('#toolbar-ask').addEventListener('click', () => openPalette());

$('#toggle-agent').addEventListener('click', () => {
  document.body.classList.toggle('agent-collapsed');
});

// 快捷键提示
$('#hint-mod').textContent = MOD;
document.querySelectorAll<HTMLElement>('[data-mod]').forEach((node) => {
  node.textContent = (node.textContent ?? '').replace('⌘', MOD);
});

setStatus('idle', '');
updateStats();
syncContextChips();
