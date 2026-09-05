import type { Editor } from '@tiptap/core';
import type { Transaction } from '@tiptap/pm/state';
import { currentCompletion } from '@/features/editor/extensions/ai-completion';
import { requestCompletion, type CompletionEventKind, type CompletionSource } from '@/features/editor/api/completion';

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
 *
 * 这里判断的是「光标的直接父节点是不是 paragraph」，列表项（listItem）在 ProseMirror
 * 里就是 `listItem > paragraph` 的结构，所以列表项末尾自然满足这个条件，不需要额外处理。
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
    // 只取光标前 MAX_CONTEXT 个字符对应的那一段：以前从 0 取到 pos 再 slice(-N)，
    // 等于每次按键都把整篇文档拼成字符串再扔掉 99%，长文档下是打字路径上的大头。
    before: doc.textBetween(Math.max(0, pos - MAX_CONTEXT), pos, '\n', ' '),
    heading,
    docSize: doc.content.size,
  };
}

export type CompletionPhase = 'idle' | 'waiting' | 'loading' | 'ready';

export interface InlineCompletionSettings {
  projectId: string;
  /** 关掉时完全不接知识库，纯语言模型续写；打开时后端会做一次限时检索 */
  useKnowledge: boolean;
  /** 停手多久后自动冒出（毫秒），由用户在设置面板里调节触发的「灵敏度」 */
  delayMs: number;
}

export interface InlineCompletionHooks {
  /** 外部闸门：Agent 在跑、浮层打开、开关关掉时都不该触发 */
  canTrigger: () => boolean;
  onPhase?: (phase: CompletionPhase) => void;
  getSettings: () => InlineCompletionSettings;
  /** 曝光/采纳/放弃埋点，供设置面板展示采纳率 */
  onEvent?: (event: CompletionEventKind, grounded: boolean) => void;
}

const CACHE_LIMIT = 40;

/** 缓存必须按项目和知识库开关隔离，避免跨项目复用正文或引用来源 */
function cacheKey(before: string, heading: string | undefined, settings: InlineCompletionSettings): string {
  return [settings.projectId, settings.useKnowledge ? 'knowledge' : 'plain', heading ?? '', before.slice(-300)].join('\u0000');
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
  // 按上下文缓存最近的续写结果：用户删几个字又打回来、或者在段末反复徘徊时，
  // 没必要每次都重新问一遍模型
  private readonly cache = new Map<string, { text: string; sources: CompletionSource[] }>();
  // 用于在幽灵文字消失时判断这次是「采纳」还是「放弃」，以及本次展示是否有知识库依据
  private hadGhost = false;
  private lastGrounded = false;

  private readonly onCompositionStart = (): void => {
    this.composing = true;
    this.cancel();
  };

  private readonly onCompositionEnd = (): void => {
    this.composing = false;
    // 上屏本身也会触发一次 onUpdate/schedule，这里补一次是为了防止事件顺序反过来
    this.schedule();
  };

  private readonly onTransaction = ({ transaction }: { transaction: Transaction }): void => {
    const now = !!currentCompletion(this.editor);
    if (this.hadGhost && !now) {
      const accepted = !!transaction.getMeta('aiCompletionAccepted');
      this.hooks.onEvent?.(accepted ? 'accepted' : 'dismissed', this.lastGrounded);
    }
    this.hadGhost = now;
  };

  constructor(
    private editor: Editor,
    private hooks: InlineCompletionHooks,
  ) {
    this.editor.view.dom.addEventListener('compositionstart', this.onCompositionStart);
    this.editor.view.dom.addEventListener('compositionend', this.onCompositionEnd);
    this.editor.on('transaction', this.onTransaction);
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
    const { delayMs } = this.hooks.getSettings();
    this.timer = setTimeout(() => void this.run(ctx), delayMs);
  }

  /** ⌥\ 手动立即触发：跳过防抖等待，仍然走缓存——刚问过的上下文没必要再等一次网络 */
  trigger(): void {
    this.cancel();
    if (!this.enabled || this.composing || !this.hooks.canTrigger()) return;
    const ctx = completionContextAt(this.editor);
    if (!ctx) return;
    void this.run(ctx, false);
  }

  /** ⌥] 换一个：只在当前已经展示着续写时有意义，强制绕开缓存重新生成 */
  regenerate(): void {
    if (!currentCompletion(this.editor)) return;
    const ctx = completionContextAt(this.editor);
    if (!ctx) return;
    this.cache.delete(cacheKey(ctx.before, ctx.heading, this.hooks.getSettings()));
    this.cancel();
    this.editor.commands.clearCompletion();
    void this.run(ctx, true);
  }

  /** 中止计时与在途请求（用户继续打字、失焦、开始跑 Agent 时） */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.inflight?.abort();
    this.inflight = null;
    this.hooks.onPhase?.('idle');
  }

  /** 卸载时调用：停掉计时器 / 请求，并摘掉监听 */
  destroy(): void {
    this.cancel();
    this.editor.view.dom.removeEventListener('compositionstart', this.onCompositionStart);
    this.editor.view.dom.removeEventListener('compositionend', this.onCompositionEnd);
    this.editor.off('transaction', this.onTransaction);
    this.editor.commands.clearCompletion();
    this.cache.clear();
  }

  private async run(ctx: CompletionContext, bypassCache = false): Promise<void> {
    // 等待期间状态可能已经变了，落地前再确认一次
    if (!this.enabled || this.composing || !this.hooks.canTrigger() || !this.stillValid(ctx)) {
      this.hooks.onPhase?.('idle');
      return;
    }

    const settings = this.hooks.getSettings();
    const key = cacheKey(ctx.before, ctx.heading, settings);
    if (!bypassCache) {
      const cached = this.cache.get(key);
      if (cached) {
        if (cached.text) this.show(ctx, cached.text, cached.sources);
        else this.hooks.onPhase?.('idle');
        return;
      }
    }

    const controller = new AbortController();
    this.inflight = controller;
    this.hooks.onPhase?.('loading');

    try {
      const { text, sources } = await requestCompletion(
        { before: ctx.before, heading: ctx.heading, projectId: settings.projectId, useKnowledge: settings.useKnowledge },
        controller.signal,
      );
      this.remember(key, text, sources);

      // 回包时用户可能已经继续打字了，这时这条续写就该作废
      if (controller.signal.aborted || !this.stillValid(ctx) || !text) {
        this.hooks.onPhase?.('idle');
        return;
      }
      this.show(ctx, text, sources);
    } catch {
      // 续写是锦上添花，失败必须完全无声——弹错误提示比不续写更打扰人
      this.hooks.onPhase?.('idle');
    } finally {
      if (this.inflight === controller) this.inflight = null;
    }
  }

  private show(ctx: CompletionContext, text: string, sources: CompletionSource[]): void {
    this.lastGrounded = sources.length > 0;
    this.editor.commands.setCompletion({ text, pos: ctx.pos, sources });
    this.hooks.onPhase?.('ready');
    this.hooks.onEvent?.('shown', this.lastGrounded);
  }

  private remember(key: string, text: string, sources: CompletionSource[]): void {
    this.cache.delete(key);
    this.cache.set(key, { text, sources });
    if (this.cache.size > CACHE_LIMIT) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }

  /** 光标还停在同一段落的末尾附近、文档也没变，这条续写才还对得上 */
  private stillValid(ctx: CompletionContext): boolean {
    const now = completionContextAt(this.editor);
    return !!now && now.pos === ctx.pos && now.docSize === ctx.docSize;
  }
}
