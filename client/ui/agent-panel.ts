import { $, el, esc } from '../lib/dom.js';
import { md } from '../lib/markdown.js';
import { TOOL_LABELS, type AgentMode, type EditProposal, type SourceChunk } from '../agent/protocol.js';

export type EditCardState = 'pending' | 'accepted' | 'rejected' | 'unresolved';

export interface AgentPanelHooks {
  onSubmit: (message: string, mode: AgentMode) => void;
  onStop: () => void;
  onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
}

const STATE_LABEL: Record<EditCardState, string> = {
  pending: '待审阅',
  accepted: '已采纳',
  rejected: '已拒绝',
  unresolved: '无法定位',
};

/**
 * 一次 Agent 回合的可视化容器。
 *
 * Agent First 的关键是"过程可见"：每一步读了什么、检索了什么、为什么这么改，
 * 都以轨迹卡片的形式落在这里，而不是只丢一个结果出来。
 */
class Turn {
  readonly root = el('div', 'msg agent');
  private status = el('div', 'turn-status');
  private trace = el('div', 'trace');
  private answer = el('div', 'answer');
  private edits = el('div', 'edit-list');
  private sources = el('details', 'sources');
  private calls = new Map<string, HTMLElement>();
  private answerText = '';
  private thinkingText = '';
  private thinkingLine = el('div', 'trace-thinking');

  constructor(private hooks: AgentPanelHooks) {
    this.root.append(this.status, this.trace, this.answer, this.edits, this.sources);
    this.sources.hidden = true;
    this.answer.hidden = true;
    this.setStatus('running', '正在理解你的指令…');
  }

  setStatus(kind: 'running' | 'done' | 'error' | 'stopped', text: string): void {
    this.status.className = `turn-status ${kind}`;
    this.status.innerHTML =
      (kind === 'running' ? '<span class="spinner"></span>' : '') + `<span>${esc(text)}</span>`;
  }

  step(index: number): void {
    this.thinkingText = '';
    this.setStatus('running', `第 ${index} 步 · 推理中`);
  }

  /** 中间步骤的旁白：只保留最新一段，避免刷屏 */
  thinking(chunk: string): void {
    this.thinkingText += chunk;
    if (!this.thinkingLine.isConnected) this.trace.append(this.thinkingLine);
    const flat = this.thinkingText.replace(/\s+/g, ' ').trim();
    this.thinkingLine.textContent = flat.length > 160 ? `…${flat.slice(-160)}` : flat;
  }

  toolCall(id: string, name: string, args: Record<string, unknown>): void {
    const row = el('div', 'trace-item running');
    row.innerHTML =
      `<span class="tool-dot"></span>` +
      `<span class="tool-name">${esc(TOOL_LABELS[name] ?? name)}</span>` +
      `<span class="tool-args">${esc(summarizeArgs(name, args))}</span>` +
      `<span class="tool-result"></span>`;
    this.calls.set(id, row);
    this.trace.append(row);
    this.thinkingLine.remove();
    this.setStatus('running', `${TOOL_LABELS[name] ?? name}…`);
  }

  toolResult(id: string, ok: boolean, summary: string): void {
    const row = this.calls.get(id);
    if (!row) return;
    row.classList.remove('running');
    row.classList.add(ok ? 'ok' : 'fail');
    const slot = row.querySelector('.tool-result');
    if (slot) slot.textContent = summary;
  }

  answerDelta(chunk: string): void {
    this.answerText += chunk;
    this.answer.hidden = false;
    this.answer.innerHTML = md.render(this.answerText);
  }

  addEdit(edit: EditProposal, state: EditCardState): HTMLElement {
    const card = el('div', `edit-card ${state}`);
    card.dataset.proposal = edit.id;
    const kindLabel = edit.kind === 'insert' ? '新增' : edit.kind === 'delete' ? '删除' : '修改';
    const before = edit.kind === 'insert' ? '' : (edit.find ?? edit.blockText);
    const after = edit.kind === 'delete' ? '' : edit.replacement;

    card.innerHTML =
      `<div class="edit-head">` +
      `<span class="edit-kind ${edit.kind}">${kindLabel}</span>` +
      `<span class="edit-loc">块 ${edit.blockId < 0 ? '开头' : edit.blockId}</span>` +
      `<span class="edit-state">${STATE_LABEL[state]}</span>` +
      `</div>` +
      `<div class="edit-reason">${esc(edit.reason)}</div>` +
      (before ? `<div class="edit-diff old">${esc(clip(before))}</div>` : '') +
      (after ? `<div class="edit-diff new">${esc(clip(after))}</div>` : '') +
      `<div class="edit-actions">` +
      `<button data-act="focus">定位</button>` +
      `<button data-act="reject" class="reject">拒绝</button>` +
      `<button data-act="accept" class="accept">采纳</button>` +
      `</div>`;

    card.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () =>
        this.hooks.onEditAction(edit.id, btn.dataset.act as 'focus' | 'accept' | 'reject'),
      );
    });
    this.edits.append(card);
    return card;
  }

  setEditState(proposalId: string, state: EditCardState): void {
    const card = this.edits.querySelector<HTMLElement>(`[data-proposal="${CSS.escape(proposalId)}"]`);
    if (!card) return;
    card.className = `edit-card ${state}`;
    const slot = card.querySelector('.edit-state');
    if (slot) slot.textContent = STATE_LABEL[state];
    const actions = card.querySelector('.edit-actions');
    if (actions) (actions as HTMLElement).hidden = state !== 'pending';
  }

  setSources(sources: SourceChunk[]): void {
    if (sources.length === 0) return;
    this.sources.hidden = false;
    this.sources.innerHTML =
      `<summary>参考来源（${sources.length}）</summary>` +
      sources
        .map((s, i) => {
          const metric =
            typeof s.score === 'number'
              ? `得分 ${s.score.toFixed(4)}`
              : typeof s.distance === 'number'
                ? `距离 ${s.distance.toFixed(4)}`
                : '—';
          return (
            `<div class="src"><div class="meta">[${i + 1}] ${esc(s.source)} · 块 ${esc(s.chunkIndex)} · ${metric}</div>` +
            `<div class="txt">${esc(clip(s.text, 160))}</div></div>`
          );
        })
        .join('');
  }

  get answerPlain(): string {
    return this.answerText;
  }
}

function clip(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function summarizeArgs(name: string, args: Record<string, unknown>): string {
  if (name === 'search_knowledge' || name === 'find_in_document') return String(args.query ?? '');
  if (name === 'read_blocks') {
    const start = args.start;
    const end = args.end ?? start;
    return `块 ${start}–${end}`;
  }
  if (name === 'propose_insert') return `块 ${args.after_block_id} 之后`;
  if (name === 'propose_replace' || name === 'propose_delete') return `块 ${args.block_id}`;
  return '';
}

/** 右侧 Agent 面板：会话线程 + 输入器 + 模式切换 */
export class AgentPanel {
  private thread = $('#agent-thread');
  private empty = $('#agent-empty');
  private input = $('#agent-input') as HTMLTextAreaElement;
  private sendBtn = $('#agent-send') as HTMLButtonElement;
  private stopBtn = $('#agent-stop') as HTMLButtonElement;
  private ctxBar = $('#agent-ctx');
  private mode: AgentMode = 'agent';
  private current: Turn | null = null;
  /** 提案 id -> 所属 Turn，Accept/Reject 后回写卡片状态 */
  private ownerOfProposal = new Map<string, Turn>();
  history: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  constructor(private hooks: AgentPanelHooks) {
    this.sendBtn.addEventListener('click', () => this.submit());
    this.stopBtn.addEventListener('click', () => this.hooks.onStop());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.submit();
      }
    });
    this.input.addEventListener('input', () => this.autoGrow());

    document.querySelectorAll<HTMLButtonElement>('#agent-mode button[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => this.setMode(btn.dataset.mode as AgentMode));
    });
    $('#agent-clear').addEventListener('click', () => this.clear());
  }

  private autoGrow(): void {
    this.input.style.height = 'auto';
    this.input.style.height = `${Math.min(this.input.scrollHeight, 168)}px`;
  }

  setMode(mode: AgentMode): void {
    this.mode = mode;
    document.querySelectorAll<HTMLButtonElement>('#agent-mode button[data-mode]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    this.input.placeholder =
      mode === 'agent' ? '让 Agent 改文档，例如「按知识库口径核对第二节」' : '就这篇文档提问，Agent 不会改动内容';
  }

  getMode(): AgentMode {
    return this.mode;
  }

  /** 更新输入框上方的上下文标签（选区 / 文档 / 建议数） */
  setContext(chips: string[]): void {
    this.ctxBar.innerHTML = chips.map((c) => `<span class="chip">${esc(c)}</span>`).join('');
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text || this.sendBtn.disabled) return;
    this.input.value = '';
    this.autoGrow();
    this.hooks.onSubmit(text, this.mode);
  }

  focusInput(): void {
    this.input.focus();
  }

  clear(): void {
    this.thread.innerHTML = '';
    this.history = [];
    this.ownerOfProposal.clear();
    this.current = null;
    this.empty.hidden = false;
  }

  setBusy(busy: boolean): void {
    this.sendBtn.disabled = busy;
    this.sendBtn.hidden = busy;
    this.stopBtn.hidden = !busy;
    this.input.disabled = false;
  }

  addUserMessage(text: string, contextLabel: string): void {
    this.empty.hidden = true;
    const node = el('div', 'msg user');
    node.innerHTML =
      (contextLabel ? `<div class="msg-ctx">${esc(contextLabel)}</div>` : '') +
      `<div class="msg-body">${esc(text)}</div>`;
    this.thread.append(node);
    this.history.push({ role: 'user', content: text });
    this.scroll();
  }

  startTurn(): Turn {
    const turn = new Turn(this.hooks);
    this.thread.append(turn.root);
    this.current = turn;
    this.scroll();
    return turn;
  }

  registerProposal(proposalId: string, turn: Turn): void {
    this.ownerOfProposal.set(proposalId, turn);
  }

  setEditState(proposalId: string, state: EditCardState): void {
    this.ownerOfProposal.get(proposalId)?.setEditState(proposalId, state);
  }

  finishTurn(turn: Turn, summary: string): void {
    if (turn.answerPlain.trim()) this.history.push({ role: 'assistant', content: turn.answerPlain.trim() });
    turn.setStatus('done', summary);
    this.scroll();
  }

  scroll(): void {
    requestAnimationFrame(() => {
      this.thread.scrollTop = this.thread.scrollHeight;
    });
  }
}

export type { Turn as AgentTurnView };
