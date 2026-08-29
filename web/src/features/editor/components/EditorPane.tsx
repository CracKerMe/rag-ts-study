import type { Editor } from "@tiptap/core";
import type { CompletionPhase } from "@/features/editor/extensions/inline-completion";
import type { CompletionSpeed } from "@/features/editor/hooks/useInlineCompletion";
import type { SelectionAction } from "@/features/editor/lib/selection-actions";
import type { PageSetup } from "@/features/editor/lib/page-setup";
import { ReviewLayer, type ReviewLayerHandle } from "@/features/editor/components/ReviewLayer";
import { SelectionBubble, type SelectionBubbleHandle } from "@/features/editor/components/SelectionBubble";
import { Toolbar } from "@/features/editor/components/Toolbar";
import { StatusBar } from "@/components/layout/StatusBar";

export interface EditorPaneProps {
  editor: Editor | null;
  revision: number;
  paneRef: React.RefObject<HTMLElement | null>;
  editorRef: React.RefObject<HTMLDivElement | null>;
  reviewRef: React.RefObject<ReviewLayerHandle | null>;
  bubbleRef: React.RefObject<SelectionBubbleHandle | null>;
  stats: { blocks: number; words: number; format: string; chunks: number };
  completion: {
    enabled: boolean;
    phase: CompletionPhase;
    useKnowledge: boolean;
    speed: CompletionSpeed;
    projectId: string;
    onToggle: () => void;
    onToggleKnowledge: () => void;
    onSpeedChange: (speed: CompletionSpeed) => void;
    lintEnabled: boolean;
    onToggleLint: () => void;
  };
  pageSetup: PageSetup;
  paperProps: {
    style: React.CSSProperties;
    "data-paper-view": string;
    "data-margin-guides": string;
    "data-page-guides": string;
  };
  onOpenPageSetup: () => void;
  onSetLink: () => void;
  onInsertImage: () => void;
  onAskAI: () => void;
  onQuickAction: (prompt: string) => void;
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
  revision,
  paneRef,
  editorRef,
  reviewRef,
  bubbleRef,
  stats,
  completion,
  pageSetup,
  paperProps,
  onOpenPageSetup,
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
      {editor && (
        <Toolbar
          editor={editor}
          onSetLink={onSetLink}
          onInsertImage={onInsertImage}
          onAskAI={onAskAI}
          pageSetup={pageSetup}
          onOpenPageSetup={onOpenPageSetup}
        />
      )}

      <div className="editor-scroll ed-scroll flex-1 overflow-y-auto px-6 pb-28 pt-10 sm:px-10 lg:px-14 lg:pt-12">
        {/* 纸张容器：页面设置编译出的 CSS 全部挂在 .ed-paper 之下，
            正文、页眉页脚都活在它的版心里，屏幕上看到的就是打印出来的样子。 */}
        <div className="ed-paper" {...paperProps}>
          {pageSetup.layout.header.enabled && (
            <div className="ed-paper-running ed-paper-header" style={{ textAlign: pageSetup.layout.header.align }}>
              {pageSetup.layout.header.text}
            </div>
          )}
          <div ref={editorRef} id="editor" />
          {pageSetup.layout.footer.enabled && (
            <div className="ed-paper-running ed-paper-footer" style={{ textAlign: pageSetup.layout.footer.align }}>
              {pageSetup.layout.footer.text}
            </div>
          )}
        </div>
      </div>

      {editor && (
        <ReviewLayer
          ref={reviewRef}
          editor={editor}
          revision={revision}
          bounds={bounds}
          onItemsChange={onReviewItemsChange}
          onDecision={onDecision}
        />
      )}
      {editor && (
        <SelectionBubble
          ref={bubbleRef}
          editor={editor}
          revision={revision}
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
        completion={completion}
        onToggleCompletion={completion.onToggle}
        onToggleCompletionKnowledge={completion.onToggleKnowledge}
        onCompletionSpeedChange={completion.onSpeedChange}
        onToggleLint={completion.onToggleLint}
      />
    </section>
  );
}
