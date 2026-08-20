/**
 * Agent 侧栏与正文之间的拖拽把手。
 * 同时可键盘操作（方向键微调、双击复位），拖拽宽度的实际逻辑在 useRailWidth 里。
 */
export function AgentRailResizer({ handleRef }: { handleRef: React.Ref<HTMLDivElement> }) {
  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-controls="agent-rail"
      tabIndex={0}
      title="拖拽调整面板宽度（双击恢复默认，方向键微调）"
      aria-label="调整 Agent 面板宽度"
      className="rail-resizer group relative w-3.5 flex-none cursor-col-resize self-stretch touch-none"
    >
      <span className="pointer-events-none absolute left-1/2 top-1/2 h-10 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ed-border-strong opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
    </div>
  );
}
