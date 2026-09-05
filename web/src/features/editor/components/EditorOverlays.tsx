import type { AgentMode } from "@/types/agent";
import type { SelectionAction, SelectionContext } from "@/features/editor/lib/selection-actions";
import { AddSourceModal } from "@/features/sources/components/AddSourceModal";
import { CommandPalette } from "@/features/editor/components/CommandPalette";
import { HelpModal } from "@/features/editor/components/HelpModal";
import { GlossaryModal } from "@/features/editor/components/GlossaryModal";
import { VersionHistoryModal } from "@/features/editor/components/VersionHistoryModal";
import type { SavedDocument } from "@/features/editor/api/document";
import { SourcePreviewModal } from "@/features/sources/components/SourcePreviewModal";
import { ConfirmHost } from "@/components/overlays/ConfirmHost";
import { ToastHost } from "@/components/overlays/ToastHost";

export interface EditorOverlaysProps {
  projectId: string;
  palette: {
    open: boolean;
    selectionText: string;
    selectionCtx: SelectionContext | null;
    onSubmit: (input: { prompt: string; mode: AgentMode }) => void;
    onClose: () => void;
    customActions?: SelectionAction[];
    onManageCustomActions?: () => void;
  };
  help: { open: boolean; onClose: () => void };
  versionHistory: { open: boolean; onClose: () => void; onRestored: (doc: SavedDocument) => void };
  glossary: { open: boolean; onClose: () => void };
  addSource: {
    open: boolean;
    enabledDocIds: () => string[];
    onClose: () => void;
    onAdd: (docIds: string[]) => void;
  };
  preview: { source: { docId: string; filename: string } | null; onClose: () => void };
  /** 文档拖拽悬停时的全屏提示层 */
  dragActive: boolean;
  imageInputRef: React.RefObject<HTMLInputElement | null>;
  onImageFile: (file: File) => void;
}

/**
 * 所有浮在正文之上的东西：⌘⇧K 面板、各类弹窗、确认框与 toast 的宿主、拖拽提示层，
 * 以及插入图片用的隐藏 file input。
 *
 * 集中放这里是为了让 EditorPage 的 JSX 只剩「顶栏 / 正文 / 侧栏」三段主干 ——
 * 这些浮层彼此无关，散在主干里只会淹没布局结构。
 */
export function EditorOverlays({
  projectId,
  palette,
  help,
  versionHistory,
  glossary,
  addSource,
  preview,
  dragActive,
  imageInputRef,
  onImageFile,
}: EditorOverlaysProps) {
  return (
    <>
      <CommandPalette
        open={palette.open}
        selectionText={palette.selectionText}
        selectionCtx={palette.selectionCtx}
        onSubmit={palette.onSubmit}
        onClose={palette.onClose}
        customActions={palette.customActions}
        onManageCustomActions={palette.onManageCustomActions}
      />
      <HelpModal open={help.open} onClose={help.onClose} />
      <VersionHistoryModal
        open={versionHistory.open}
        projectId={projectId}
        onClose={versionHistory.onClose}
        onRestored={versionHistory.onRestored}
      />
      <GlossaryModal open={glossary.open} projectId={projectId} onClose={glossary.onClose} />
      <AddSourceModal
        open={addSource.open}
        projectId={projectId}
        enabledDocIds={addSource.enabledDocIds}
        onClose={addSource.onClose}
        onAdd={addSource.onAdd}
      />
      <SourcePreviewModal
        source={preview.source}
        projectId={projectId}
        onClose={preview.onClose}
      />
      <ConfirmHost />
      <ToastHost />

      {dragActive && (
        <div
          aria-hidden
          className="pointer-events-none fixed inset-0 z-[200] grid place-items-center border-[3px] border-dashed border-ed-primary bg-[rgba(91,91,214,0.08)] text-lg font-bold text-ed-primary"
        >
          释放以导入文档
        </div>
      )}
      <input
        ref={imageInputRef}
        type="file"
        hidden
        accept="image/*"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onImageFile(file);
        }}
      />
    </>
  );
}
