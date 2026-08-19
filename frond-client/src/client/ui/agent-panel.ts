import { $, el, esc } from '../lib/dom.js';
import { toast } from './toast.js';
import { md } from '../lib/markdown.js';
import { TOOL_LABELS, type AgentMode, type EditProposal, type SourceChunk } from '../agent/protocol.js';

export type EditCardState = 'pending' | 'accepted' | 'rejected' | 'unresolved';

export interface ContextChip {
  label: string;
  /** 警示态（如"无已启用来源"），走 --warn 配色而不是中性灰 */
  warn?: boolean;
}

export interface AgentPanelHooks {
  onSubmit: (message: string, mode: AgentMode) => void;
  onStop: () => void;
  onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
  /** 鼠标移入/移出提案卡片——用来在正文里同步点亮对应的 diff 片段 */
  onEditHover: (proposalId: string, hovering: boolean) => void;
  /** 清空会话前的确认；resolve(false) 表示放弃清空 */
  beforeClear: () => Promise<boolean>;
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
/** propose_* 三兄弟统一按"提出修改"聚合展示，单独一条条列没有意义——
 *  每条提案的完整内容（原文/新文/理由）已经在下面的编辑卡片里了，trace 里再列一遍纯属重复。 */
const PROPOSE_TOOLS = new Set(['propose_replace', 'propose_insert', 'propose_delete']);

/** 工具调用的耗时格式化：ms 级用 ms，秒级保留一位小数，避免 "0.03s" 这种假精度 */
function formatDuration(ms: number): string {
  return ms < 950 ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`;
}

class Turn {
  readonly root = el('div', 'msg agent');
  private status = el('div', 'turn-status');
  private traceBox = el('details', 'trace-box');
  private traceHead = el('summary', 'trace-head');
  private traceSum = el('span', 'trace-sum');
  private trace = el('div', 'trace');
  private answer = el('div', 'answer');
  private edits = el('div', 'edit-list');
  private sources = el('details', 'sources');
  private calls = new Map<string, HTMLElement>();
  /** 每条非聚合工具调用的起始时间，toolResult 落地时算耗时——直接把"读文档到底快不快"摆出来看 */
  private callStarted = new Map<string, number>();
  private answerText = '';
  private thinkingText = '';
  private thinkingLine = el('div', 'trace-thinking');
  /** 摘要统计：步数 / 工具调用数 / 失败数 */
  private steps = 0;
  private toolCalls = 0;
  private toolFails = 0;
  /** 用户手动开合过就不再自动折叠——别跟人的明确选择对着干 */
  private traceLocked = false;
  /** propose_* 聚合行：懒创建，后续调用原地更新而不是各起一行 */
  private proposeRow: HTMLElement | null = null;
  private proposeOk = 0;

  /** 状态文案的"纯文本"部分与展示的计时是分开的——setStatus 频繁被不同文案调用，
   *  计时逻辑只应该跟"现在处于第几步"绑定，不该跟着每次文案变化重新数起 */
  private statusKind: 'running' | 'done' | 'error' | 'stopped' = 'running';
  private statusText = '';
  private stepStartedAt = Date.now();
  private tickTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private hooks: AgentPanelHooks) {
    this.traceHead.innerHTML =
      '<span class="chev" aria-hidden="true">›</span><span>执行轨迹</span>';
    this.traceHead.append(this.traceSum);
    this.traceBox.append(this.traceHead, this.trace);
    this.traceBox.open = true;
    this.traceBox.hidden = true; // 还没有任何步骤时不占位
    this.traceHead.addEventListener('click', () => {
      this.traceLocked = true;
    });

    this.root.append(this.status, this.traceBox, this.answer, this.edits, this.sources);
    this.sources.hidden = true;
    this.answer.hidden = true;
    this.setStatus('running', '正在理解你的指令…');
  }

  /** 轨迹一有内容就现身，并刷新折叠头上的摘要 */
  private touchTrace(): void {
    this.traceBox.hidden = false;
    this.updateTraceSummary();
  }

  private updateTraceSummary(): void {
    const parts: string[] = [];
    if (this.steps > 0) parts.push(`${this.steps} 步`);
    if (this.toolCalls > 0) parts.push(`${this.toolCalls} 次工具调用`);
    if (this.toolFails > 0) parts.push(`${this.toolFails} 次失败`);
    this.traceSum.textContent = parts.join(' · ');
  }

  /**
   * 一轮结束后把轨迹收起来。
   *
   * 过程可见的价值在"正在跑的时候"——跑完之后，用户要看的是回答和提案，
   * 十几行工具调用横在中间只会把结果挤出视野。出错的那轮例外：那正是要看细节的时候。
   */
  collapseTrace(): void {
    if (this.traceBox.hidden || this.traceLocked) return;
    this.traceBox.open = false;
  }

  setStatus(kind: 'running' | 'done' | 'error' | 'stopped', text: string): void {
    this.statusKind = kind;
    this.statusText = text;
    if (kind === 'running') {
      // 每秒重绘一次计时后缀；不是 running 就没必要占着一个定时器
      if (!this.tickTimer) this.tickTimer = setInterval(() => this.renderStatus(), 1000);
    } else if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
    this.renderStatus();
  }

  private renderStatus(): void {
    // 用户最先怀疑的往往是"读取文档"这类工具本身慢，但那通常是纯内存操作，真正的耗时
    // 几乎都在这中间——模型推理下一步要做什么。给这段等待打上秒数，
    // 才能把"到底卡在哪"从猜测变成看得见的数字。
    const elapsedMs = Date.now() - this.stepStartedAt;
    const showElapsed = this.statusKind === 'running' && elapsedMs >= 1000;
    this.status.className = `turn-status ${this.statusKind}`;
    this.status.innerHTML =
      (this.statusKind === 'running' ? '<span class="spinner"></span>' : '') +
      `<span>${esc(this.statusText)}</span>` +
      (showElapsed ? `<span class="elapsed"> · ${esc(formatDuration(elapsedMs))}</span>` : '');
  }

  step(index: number): void {
    this.thinkingText = '';
    if (index > this.steps) {
      // touchTrace() 依赖 this.steps 生成摘要，必须先把新的步数记上再调用，
      // 否则摘要读到的还是上一步的旧值
      const isFirstStep = this.steps === 0;
      this.steps = index;
      this.touchTrace();
      // 步骤之间插一条细分隔线，长轨迹里才分得清"这一堆工具调用属于第几轮推理"
      if (!isFirstStep) {
        const divider = el('div', 'trace-step');
        divider.textContent = `第 ${index} 步`;
        this.trace.append(divider);
      }
    }
    this.stepStartedAt = Date.now();
    this.setStatus('running', `第 ${index} 步 · 推理中`);
  }

  /** 中间步骤的旁白：只保留最新一段，避免刷屏 */
  thinking(chunk: string): void {
    this.thinkingText += chunk;
    this.touchTrace();
    if (!this.thinkingLine.isConnected) this.trace.append(this.thinkingLine);
    const flat = this.thinkingText.replace(/\s+/g, ' ').trim();
    this.thinkingLine.textContent = flat.length > 160 ? `…${flat.slice(-160)}` : flat;
  }

  toolCall(id: string, name: string, args: Record<string, unknown>): void {
    this.thinkingLine.remove();
    this.toolCalls += 1;
    this.touchTrace();

    if (PROPOSE_TOOLS.has(name)) {
      // propose_* 全是同步校验、几乎瞬时返回——运行态用户根本来不及看到，
      // 真正决定"合并成一行"还是"单独报错"要等 toolResult 知道成败之后再定
      this.setStatus('running', '正在提出修改…');
      return;
    }

    const row = el('div', 'trace-item running');
    row.innerHTML =
      `<span class="tool-dot"></span>` +
      `<span class="tool-name">${esc(TOOL_LABELS[name] ?? name)}</span>` +
      `<span class="tool-args">${esc(summarizeArgs(name, args))}</span>` +
      `<span class="tool-result"></span>`;
    this.calls.set(id, row);
    this.callStarted.set(id, Date.now());
    this.trace.append(row);
    this.setStatus('running', `${TOOL_LABELS[name] ?? name}…`);
  }

  toolResult(id: string, name: string, ok: boolean, summary: string): void {
    if (PROPOSE_TOOLS.has(name)) {
      if (ok) {
        this.proposeOk += 1;
        this.renderProposeRow();
      } else {
        // 失败的那条没有编辑卡片兜底展示原因（校验没通过，根本没产出提案），
        // 必须单独留一行，不能被聚合行悄悄吞掉
        this.toolFails += 1;
        const row = el('div', 'trace-item fail');
        row.innerHTML =
          `<span class="tool-dot"></span>` +
          `<span class="tool-name">${esc(TOOL_LABELS[name] ?? name)}</span>` +
          `<span class="tool-args"></span>` +
          `<span class="tool-result">${esc(summary)}</span>`;
        this.trace.append(row);
        this.updateTraceSummary();
      }
      return;
    }

    const row = this.calls.get(id);
    if (!row) return;
    row.classList.remove('running');
    row.classList.add(ok ? 'ok' : 'fail');
    const started = this.callStarted.get(id);
    const duration = started != null ? ` · ${formatDuration(Date.now() - started)}` : '';
    const slot = row.querySelector('.tool-result');
    if (slot) slot.textContent = `${summary}${duration}`;
    if (!ok) this.toolFails += 1;
    this.updateTraceSummary();
  }

  /** propose_* 的聚合行：懒创建，之后原地刷新计数，不再逐条铺开 */
  private renderProposeRow(): void {
    if (!this.proposeRow) {
      this.proposeRow = el('div', 'trace-item ok trace-aggregate');
      this.trace.append(this.proposeRow);
    }
    this.proposeRow.innerHTML =
      `<span class="tool-dot"></span>` +
      `<span class="tool-name">${esc(TOOL_LABELS.propose_replace)}</span>` +
      `<span class="tool-args"></span>` +
      `<span class="tool-result">${this.proposeOk} 处</span>`;
  }

  answerDelta(chunk: string): void {
    this.answerText += chunk;
    this.answer.hidden = false;
    this.answer.innerHTML = md.render(this.answerText);
  }

  addEdit(edit: EditProposal, state: EditCardState): HTMLElement {
    // 已采纳/已拒绝在这个面板里都是终态——回滚只能靠编辑器的撤销，不再需要摊开完整
    // 的理由+diff 占地方，所以做成 <details>：待审阅/无法定位默认展开，其余默认收起
    const card = el('details', `edit-card ${state}`);
    if (state === 'pending' || state === 'unresolved') card.open = true;
    card.dataset.proposal = edit.id;
    const kindLabel = edit.kind === 'insert' ? '新增' : edit.kind === 'delete' ? '删除' : '修改';
    const before = edit.kind === 'insert' ? '' : (edit.find ?? edit.blockText);
    const after = edit.kind === 'delete' ? '' : edit.replacement;

    card.innerHTML =
      `<summary class="edit-head">` +
      `<span class="chev" aria-hidden="true">›</span>` +
      `<span class="edit-kind ${edit.kind}">${kindLabel}</span>` +
      `<span class="edit-loc">块 ${edit.blockId < 0 ? '开头' : edit.blockId}</span>` +
      `<span class="edit-state">${STATE_LABEL[state]}</span>` +
      `</summary>` +
      `<div class="edit-body">` +
      `<div class="edit-reason">${esc(edit.reason)}</div>` +
      (before ? `<div class="edit-diff old">${esc(clip(before))}</div>` : '') +
      (after ? `<div class="edit-diff new">${esc(clip(after))}</div>` : '') +
      `<div class="edit-actions">` +
      `<button data-act="focus">定位</button>` +
      `<button data-act="reject" class="reject">拒绝</button>` +
      `<button data-act="accept" class="accept">采纳</button>` +
      `</div>` +
      `</div>`;

    card.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () =>
        this.hooks.onEditAction(edit.id, btn.dataset.act as 'focus' | 'accept' | 'reject'),
      );
    });
    // 悬停卡片本身（不只是按钮）就点亮正文里对应的 diff——这是"双向"里卡片->正文那一半
    card.addEventListener('mouseenter', () => this.hooks.onEditHover(edit.id, true));
    card.addEventListener('mouseleave', () => this.hooks.onEditHover(edit.id, false));
    this.edits.append(card);
    return card;
  }

  setEditState(proposalId: string, state: EditCardState): void {
    const card = this.edits.querySelector<HTMLDetailsElement>(`[data-proposal="${CSS.escape(proposalId)}"]`);
    if (!card) return;
    // className 是整体重写的，'linked' 是独立于审阅状态的临时高亮，
    // 状态切换的一瞬间如果正好悬停着就不该把高亮环给抹掉
    const wasLinked = card.classList.contains('linked');
    card.className = `edit-card ${state}${wasLinked ? ' linked' : ''}`;
    const slot = card.querySelector('.edit-state');
    if (slot) slot.textContent = STATE_LABEL[state];
    const actions = card.querySelector('.edit-actions');
    if (actions) (actions as HTMLElement).hidden = state !== 'pending';
    // 落定为终态（不可回滚）就自动收起来；用户手动展开过之后不再对着他的选择反复合上
    if (state !== 'pending' && state !== 'unresolved') card.open = false;
  }

  /** 正文里的 diff 片段被悬停/取消悬停时，从外部点亮/熄灭对应卡片——"正文->卡片"那一半 */
  setHighlight(proposalId: string, on: boolean): void {
    const card = this.edits.querySelector<HTMLElement>(`[data-proposal="${CSS.escape(proposalId)}"]`);
    card?.classList.toggle('linked', on);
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
    // 空态里的示例即指令：点一下直接派活，不用先复制再粘贴
    document.querySelectorAll<HTMLButtonElement>('#agent-empty .ex[data-example]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const prompt = btn.dataset.example;
        if (!prompt || this.sendBtn.disabled) return;
        this.setMode('agent');
        this.hooks.onSubmit(prompt, 'agent');
      });
    });
    $('#agent-clear').addEventListener('click', () => void (async () => {
      // 会话记录清掉就找不回来了，而且文档里已落的 diff 会失去对应的理由卡片
      if (this.thread.childElementCount > 1 && !(await this.hooks.beforeClear())) return;
      this.clear();
    })());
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

  /** 更新输入框上方的上下文标签（选区 / 文档 / 建议数 / 来源状态） */
  setContext(chips: Array<ContextChip | string>): void {
    this.ctxBar.innerHTML = chips
      .map((c) => (typeof c === 'string' ? { label: c } : c))
      .map((c) => `<span class="chip${c.warn ? ' warn' : ''}">${esc(c.label)}</span>`)
      .join('');
  }

  private submit(): void {
    const text = this.input.value.trim();
    if (!text) return;
    if (this.sendBtn.disabled) {
      // 正在跑的时候按回车原本是静默无响应，用户会以为输入丢了
      toast('Agent 正在执行，先点「停止」或等它结束', 'err');
      return;
    }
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

  /** 供正文侧悬停回调使用：点亮/熄灭某条提案对应的卡片 */
  setEditHighlight(proposalId: string, on: boolean): void {
    this.ownerOfProposal.get(proposalId)?.setHighlight(proposalId, on);
  }

  finishTurn(turn: Turn, summary: string, kind: 'done' | 'stopped' = 'done'): void {
    // 即使被中断，已经说出口的部分也留进 history，后续追问才接得上下文
    if (turn.answerPlain.trim()) this.history.push({ role: 'assistant', content: turn.answerPlain.trim() });
    turn.setStatus(kind, summary);
    turn.collapseTrace();
    this.scroll();
  }

  scroll(): void {
    requestAnimationFrame(() => {
      this.thread.scrollTop = this.thread.scrollHeight;
    });
  }
}

export type { Turn as AgentTurnView };
