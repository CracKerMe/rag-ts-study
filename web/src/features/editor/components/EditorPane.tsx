import type { Editor } from "@tiptap/core";
import type { CompletionPhase } from "@/features/editor/extensions/inline-completion";
import type { CompletionSpeed } from "@/features/editor/hooks/useInlineCompletion";
import type { SelectionAction } from "@/features/editor/lib/selection-actions";
import type { PageSetup } from "@/features/editor/lib/page-setup";
import type { RunningContext } from "@/features/editor/lib/running-head";
import { FindBar } from "@/features/editor/components/FindBar";
import { OutlinePanel } from "@/features/editor/components/OutlinePanel";
import type { OutlineSection } from "@/features/editor/lib/outline";
import { ReviewLayer, type ReviewLayerHandle } from "@/features/editor/components/ReviewLayer";
import { SelectionBubble, type SelectionBubbleHandle } from "@/features/editor/components/SelectionBubble";
import { EditorContextMenu } from "@/features/editor/components/EditorContextMenu";
import { RunningHead } from "@/features/editor/components/RunningHead";
import { Toolbar } from "@/features/editor/components/Toolbar";
import { StatusBar, type CompletionToggleState, type SaveIndicatorState } from "@/components/layout/StatusBar";

export interface EditorPaneProps {
  editor: Editor | null;
  /** 三个计数器的语义见 useEditorInstance；各子组件只订阅自己关心的那个 */
  docRevision: number;
  selRevision: number;
  txRevision: number;
  paneRef: React.RefObject<HTMLElement | null>;
  /** 正文滚动容器：恢复上次的滚动位置要用它 */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  editorRef: React.RefObject<HTMLDivElement | null>;
  reviewRef: React.RefObject<ReviewLayerHandle | null>;
  bubbleRef: React.RefObject<SelectionBubbleHandle | null>;
  stats: { blocks: number; words: number; format: string; chunks: number };
  save: SaveIndicatorState;
  // 直接复用 StatusBar 的契约，不再在这里抄一份：这层只是把它原样透传下去，
  // 各写一份的结果就是每加一个开关都要改两处、漏一处才发现
  completion: CompletionToggleState;
  pageSetup: PageSetup;
  paperProps: {
    style: React.CSSProperties;
    "data-paper-view": string;
    "data-margin-guides": string;
    "data-page-guides": string;
  };
  onOpenPageSetup: () => void;
  /** 页眉页脚里 {title} / {project} / {pages} 等字段的求值上下文 */
  runningContext: RunningContext;
  /** Agent 当前在干什么；running 时正文区顶部会挂一条实时状态带 */
  agent: { running: boolean; text: string; onStop: () => void };
  find: { open: boolean; onClose: () => void; onAskAgent: (prompt: string) => void };
  outline: {
    open: boolean;
    onJump: (section: OutlineSection) => void;
    onSectionAction: (section: OutlineSection) => void;
    onSectionReview: (ids: string[], action: "accept" | "reject") => void;
  };
  onSetLink: () => void;
  onInsertImage: () => void;
  onAskAI: () => void;
  onQuickAction: (prompt: string, mode?: 'ask' | 'agent') => void;
  onReviewItemsChange: () => void;
  onDecision: (suggestionId: string, state: "accepted" | "rejected", reason?: string) => void;
  customActions?: SelectionAction[];
}

/**
 * 正文区：工具栏 + 可滚动的 ProseMirror 挂载点 + 覆盖其上的审阅层与选区浮窗 + 状态栏。
 *
 * 审阅层和选区浮窗都按 pane 的位置绝对定位，所以它们的 bounds 取自 paneRef 而不是视口。
 */
export function EditorPane({
  editor,
  docRevision,
  selRevision,
  txRevision,
  paneRef,
  scrollRef,
  editorRef,
  reviewRef,
  bubbleRef,
  stats,
  save,
  completion,
  pageSetup,
  paperProps,
  onOpenPageSetup,
  runningContext,
  agent,
  find,
  outline,
  onSetLink,
  onInsertImage,
  onAskAI,
  onQuickAction,
  onReviewItemsChange,
  onDecision,
  customActions,
}: EditorPaneProps) {
  const bounds = (): DOMRect => paneRef.current!.getBoundingClientRect();

  return (
    <section
      ref={paneRef as React.RefObject<HTMLElement>}
      className="editor-pane relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-ed-border bg-ed-panel shadow-ed"
    >
      {/* 工具栏的 active 态只随选区变：打字必然移动光标，所以 selRevision 就够，
          AI 流式写入 / 后台校对这类只改装饰的事务不必把整条工具栏重画一遍 */}
      {editor && (
        <Toolbar
          editor={editor}
          revision={selRevision}
          onSetLink={onSetLink}
          onInsertImage={onInsertImage}
          onAskAI={onAskAI}
          pageSetup={pageSetup}
          onOpenPageSetup={onOpenPageSetup}
        />
      )}

      {/* Agent 在改的是正文，反馈就该长在正文上方——而不是只在顶栏闪一下让人怀疑点没点动 */}
      {agent.running && (
        <div className="ed-agent-strip relative flex flex-none items-center gap-2 overflow-hidden border-b border-ed-border bg-ed-primary-tint px-4 py-1.5 text-[12px] font-semibold text-ed-primary">
          <span className="h-[11px] w-[11px] flex-none animate-[spin_0.7s_linear_infinite] rounded-full border-2 border-current border-t-transparent" />
          <span className="min-w-0 flex-1 truncate">{agent.text || 'Agent 正在处理'}</span>
          <button
            type="button"
            className="flex-none rounded-full px-2 py-0.5 text-[11.5px] font-bold text-ed-danger transition-colors hover:bg-ed-danger-bg"
            onClick={agent.onStop}
          >
            停止
          </button>
          <span className="pointer-events-none absolute inset-x-0 bottom-0 h-px bg-[image:var(--ed-grad)] opacity-70" />
        </div>
      )}

      {editor && find.open && <FindBar editor={editor} revision={txRevision} onClose={find.onClose} onAskAgent={find.onAskAgent} />}

      <div className="ed-editor-body flex min-h-0 flex-1">
        {outline.open && (
          <OutlinePanel
            editor={editor}
            revision={txRevision}
            onJump={outline.onJump}
            onSectionAction={outline.onSectionAction}
            onSectionReview={outline.onSectionReview}
          />
        )}

        <div ref={scrollRef} className="editor-scroll ed-scroll min-w-0 flex-1 overflow-y-auto overflow-x-auto px-6 pb-28 pt-10 sm:px-10 lg:px-14 lg:pt-12">
          {/* 纸张容器：页面设置编译出的 CSS 全部挂在 .ed-paper 之下，
              正文、页眉页脚都活在它的版心里，屏幕上看到的就是打印出来的样子。 */}
          <div className="ed-paper" {...paperProps}>
            <RunningHead box={pageSetup.layout.header} kind="header" context={runningContext} />
            <div ref={editorRef} id="editor" />
            <RunningHead box={pageSetup.layout.footer} kind="footer" context={runningContext} />
          </div>
        </div>
      </div>

      {editor && (
        <ReviewLayer
          ref={reviewRef}
          editor={editor}
          revision={txRevision}
          bounds={bounds}
          onItemsChange={onReviewItemsChange}
          onDecision={onDecision}
        />
      )}
      {editor && (
        <EditorContextMenu
          editor={editor}
          bounds={bounds}
          actions={{
            onSetLink,
            onAskAI: () => bubbleRef.current?.openAsk() ?? false,
            review: {
              count: () => reviewRef.current?.count ?? 0,
              accept: () => reviewRef.current?.acceptFocusedOrJump(),
              reject: () => reviewRef.current?.rejectFocusedOrJump(),
            },
          }}
        />
      )}
      {editor && (
        <SelectionBubble
          ref={bubbleRef}
          editor={editor}
          revision={selRevision}
          bounds={bounds}
          onAsk={onAskAI}
          onQuickAction={onQuickAction}
          customActions={customActions}
        />
      )}

      <StatusBar
        blocks={stats.blocks}
        words={stats.words}
        format={stats.format}
        chunks={stats.chunks}
        save={save}
        completion={completion}
        onToggleCompletion={completion.onToggle}
        onToggleCompletionKnowledge={completion.onToggleKnowledge}
        onCompletionSpeedChange={completion.onSpeedChange}
        onToggleLint={completion.onToggleLint}
        onToggleConsistency={completion.onToggleConsistency}
      />
    </section>
  );
}
