import type { Editor } from '@tiptap/core';
import { currentCompletion } from '@/features/editor/extensions/ai-completion';
import { requestLint, type LintIssue } from '@/features/editor/api/lint';

export interface ParagraphContext {
  from: number;
  to: number;
  text: string;
  heading?: string;
  docSize: number;
}

const MIN_CHARS = 20;
const IDLE_MS = 2500;

/** 光标所在段落的整段文字与范围；不是段落、太短、或选区非空（用户在选东西）时返回 null */
export function paragraphContextAt(editor: Editor): ParagraphContext | null {
  const { selection, doc } = editor.state;
  if (!selection.empty) return null;
  const $from = selection.$from;
  if ($from.parent.type.name !== 'paragraph') return null;

  const from = $from.start($from.depth);
  const to = $from.end($from.depth);
  const text = $from.parent.textContent;
  if (text.trim().length < MIN_CHARS) return null;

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

  return { from, to, text, heading, docSize: doc.content.size };
}

/** 在段落文字里把 quote 定位成 [from, to)；同一 quote 多次出现时按顺序取未占用的那次，避免全部标同一处 */
function locateIssues(ctx: ParagraphContext, issues: LintIssue[]): Array<{ from: number; to: number; message: string; severity: 'suggestion' | 'warning' }> {
  const used: number[] = [];
  const located: Array<{ from: number; to: number; message: string; severity: 'suggestion' | 'warning' }> = [];
  for (const issue of issues) {
    let searchFrom = 0;
    let idx = -1;
    // 跳过已经用掉的位置，同一句子里同名词重复出现时不会全标在第一处
    for (;;) {
      idx = ctx.text.indexOf(issue.quote, searchFrom);
      if (idx < 0) break;
      if (!used.includes(idx)) break;
      searchFrom = idx + 1;
    }
    if (idx < 0) continue;
    used.push(idx);
    located.push({ from: ctx.from + idx, to: ctx.from + idx + issue.quote.length, message: issue.message, severity: issue.severity });
  }
  return located;
}

export interface LintControllerHooks {
  /** 外部闸门：功能开关关掉、Agent 在跑、浮层打开时都不该触发 */
  canRun: () => boolean;
  getProjectId: () => string;
}

/**
 * 后台增量校对的触发器：停手 IDLE_MS 后对光标所在段落跑一次 /lint，结果落成
 * 装饰下划线；任何一次按键都会先清掉这段旧结果，避免文字改了、标注还留在原地误导人。
 *
 * 与 InlineCompletion 刻意保持同一套骨架（防抖 / abort / composing 处理），
 * 两者都是"环境噪音级"功能：静默失败，绝不弹错误打扰写作。
 */
export class LintController {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight: AbortController | null = null;
  private composing = false;
  private lastRange: { from: number; to: number } | null = null;

  private readonly onCompositionStart = (): void => {
    this.composing = true;
    this.cancel();
  };
  private readonly onCompositionEnd = (): void => {
    this.composing = false;
    this.schedule();
  };

  constructor(
    private editor: Editor,
    private hooks: LintControllerHooks,
  ) {
    this.editor.view.dom.addEventListener('compositionstart', this.onCompositionStart);
    this.editor.view.dom.addEventListener('compositionend', this.onCompositionEnd);
  }

  /** 每次事务后调用：文档变了就先清掉当前段落的旧标注，再重新计时 */
  schedule(docChanged = true): void {
    this.cancel();
    if (docChanged && this.lastRange) {
      this.editor.commands.clearLintRange(this.lastRange.from, this.lastRange.to);
      this.lastRange = null;
    }
    if (!this.hooks.canRun() || this.composing || currentCompletion(this.editor)) return;

    const ctx = paragraphContextAt(this.editor);
    if (!ctx) return;
    this.timer = setTimeout(() => void this.run(ctx), IDLE_MS);
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.inflight?.abort();
    this.inflight = null;
  }

  destroy(): void {
    this.cancel();
    this.editor.commands.clearAllLint();
    this.editor.view.dom.removeEventListener('compositionstart', this.onCompositionStart);
    this.editor.view.dom.removeEventListener('compositionend', this.onCompositionEnd);
  }

  private async run(ctx: ParagraphContext): Promise<void> {
    if (!this.hooks.canRun() || this.composing) return;
    const controller = new AbortController();
    this.inflight = controller;
    try {
      const issues = await requestLint({ text: ctx.text, heading: ctx.heading, projectId: this.hooks.getProjectId() }, controller.signal);
      if (controller.signal.aborted || !this.stillValid(ctx)) return;
      if (issues.length === 0) return;
      const located = locateIssues(ctx, issues);
      if (located.length === 0) return;
      this.lastRange = { from: ctx.from, to: ctx.to };
      this.editor.commands.setLintIssues(ctx.from, ctx.to, located);
    } catch {
      // 静默失败：后台校对是锦上添花，绝不能因此打扰写作
    } finally {
      if (this.inflight === controller) this.inflight = null;
    }
  }

  /** 段落范围和文档大小都没变，这次结果才还对得上——否则用户早就编辑到别处去了 */
  private stillValid(ctx: ParagraphContext): boolean {
    const now = paragraphContextAt(this.editor);
    return !!now && now.from === ctx.from && now.to === ctx.to && now.docSize === ctx.docSize;
  }
}
