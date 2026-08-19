import type { Editor } from '@tiptap/core';
import { currentCompletion } from './ai-completion.js';

export interface CompletionContext {
  /** 触发时的光标位置，也是续写的插入点 */
  pos: number;
  /** 光标之前的正文（已截断） */
  before: string;
  /** 最近的上级标题，帮模型判断这段在写什么 */
  heading?: string;
  /** 触发时的文档大小，用于回包后判断上下文是否已经变了 */
  docSize: number;
}

/** 太短的段落续写不出有意义的内容，反而会打扰刚起手的写作 */
const MIN_CHARS = 4;
const MAX_CONTEXT = 1200;

/**
 * 判断光标是不是正停在"某个段落的末尾"，是则取出续写所需的上下文。
 *
 * 严格要求光标在段落末尾附近（而不是段落中间），是因为行内幽灵文字只能往后接：
 * 在句子中间插一段猜测既看不懂，采纳后也会把原句劈开。
 * 允许落在最后一个字符上而不必是紧挨其后——鼠标点击命中字符左半格时，
 * ProseMirror 解析出的光标位置常常正好差一位，不该因此判定"没停在末尾"。
 * 但无论光标具体停在哪一位，插入点都固定取段落真正的末尾，避免把最后一个字符劈开。
 */
export function completionContextAt(editor: Editor): CompletionContext | null {
  const { selection, doc } = editor.state;
  if (!selection.empty) return null;

  const $from = selection.$from;
  if ($from.parent.type.name !== 'paragraph') return null;
  if ($from.parent.content.size - $from.parentOffset > 1) return null;

  const paragraph = $from.parent.textContent;
  const trimmed = paragraph.trim();
  // 空段落是刚按回车新开的一行，前文往往已经够长，不该被"太短"拦住；
  // 只有已经起了个头但还很短（1~3 字）的段落才需要拦，避免打扰刚起手的写作
  if (trimmed.length > 0 && trimmed.length < MIN_CHARS) return null;

  // 往前找最近的标题作为小节上下文
  let heading: string | undefined;
  if ($from.depth > 0) {
    for (let i = $from.index(0); i >= 0; i--) {
      const node = doc.child(i);
      if (node.type.name === 'heading') {
        heading = node.textContent.trim() || undefined;
        break;
      }
    }
  }

  const pos = $from.end($from.depth);
  return {
    pos,
    before: doc.textBetween(0, pos, '\n', ' ').slice(-MAX_CONTEXT),
    heading,
    docSize: doc.content.size,
  };
}

export type CompletionPhase = 'idle' | 'waiting' | 'loading' | 'ready';

export interface InlineCompletionHooks {
  /** 外部闸门：Agent 在跑、浮层打开、开关关掉时都不该触发 */
  canTrigger: () => boolean;
  onPhase?: (phase: CompletionPhase) => void;
}

/**
 * 行内自动续写的触发器。
 *
 * 设计上它是"环境噪音级"的功能：只在用户停手时冒出来，任何一次按键都作废，
 * 失败一律静默（绝不弹 toast 打扰写作），并且随时可以整体关掉。
 */
export class InlineCompletion {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight: AbortController | null = null;
  private enabled = true;
  // 输入法组合中（拼音上屏前）不算"停手"：候选词选字的停顿常常超过防抖时长，
  // 这时冒出幽灵文字不仅没用，还会跟候选框抢位置
  private composing = false;

  private readonly onCompositionStart = (): void => {
    this.composing = true;
    this.cancel();
  };

  private readonly onCompositionEnd = (): void => {
    this.composing = false;
    // 上屏本身也会触发一次 onUpdate/schedule，这里补一次是为了防止事件顺序反过来
    this.schedule();
  };

  constructor(
    private editor: Editor,
    private hooks: InlineCompletionHooks,
    private delayMs = 1200,
  ) {
    this.editor.view.dom.addEventListener('compositionstart', this.onCompositionStart);
    this.editor.view.dom.addEventListener('compositionend', this.onCompositionEnd);
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) {
      this.cancel();
      this.editor.commands.clearCompletion();
    }
  }

  /** 每次事务 / 选区变化后调用：重新开始计时 */
  schedule(): void {
    this.cancel();
    if (!this.enabled || this.composing || !this.hooks.canTrigger()) return;
    // 已经有幽灵文字在展示时不重复请求
    if (currentCompletion(this.editor)) return;

    const ctx = completionContextAt(this.editor);
    if (!ctx) return;

    this.hooks.onPhase?.('waiting');
    this.timer = setTimeout(() => void this.run(ctx), this.delayMs);
  }

  /** 中止计时与在途请求（用户继续打字、失焦、开始跑 Agent 时） */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.inflight?.abort();
    this.inflight = null;
    this.hooks.onPhase?.('idle');
  }

  /** 卸载时调用：停掉计时器 / 请求，并摘掉组合输入监听 */
  destroy(): void {
    this.cancel();
    this.editor.view.dom.removeEventListener('compositionstart', this.onCompositionStart);
    this.editor.view.dom.removeEventListener('compositionend', this.onCompositionEnd);
  }

  private async run(ctx: CompletionContext): Promise<void> {
    // 等待期间状态可能已经变了，落地前再确认一次
    if (!this.enabled || this.composing || !this.hooks.canTrigger() || !this.stillValid(ctx)) {
      this.hooks.onPhase?.('idle');
      return;
    }

    const controller = new AbortController();
    this.inflight = controller;
    this.hooks.onPhase?.('loading');

    try {
      const res = await fetch('/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ before: ctx.before, heading: ctx.heading }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { text?: string };
      const text = (data.text ?? '').trim();

      // 回包时用户可能已经继续打字了，这时这条续写就该作废
      if (controller.signal.aborted || !this.stillValid(ctx) || !text) {
        this.hooks.onPhase?.('idle');
        return;
      }
      this.editor.commands.setCompletion({ text, pos: ctx.pos });
      this.hooks.onPhase?.('ready');
    } catch {
      // 续写是锦上添花，失败必须完全无声——弹错误提示比不续写更打扰人
      this.hooks.onPhase?.('idle');
    } finally {
      if (this.inflight === controller) this.inflight = null;
    }
  }

  /** 光标还停在同一段落的末尾附近、文档也没变，这条续写才还对得上 */
  private stillValid(ctx: CompletionContext): boolean {
    const now = completionContextAt(this.editor);
    return !!now && now.pos === ctx.pos && now.docSize === ctx.docSize;
  }
}
