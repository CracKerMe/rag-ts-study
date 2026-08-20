import { useEffect, useRef } from "react";
import { MOD } from "../../lib/dom.js";
import { useDocumentEvent } from "../hooks/useDocumentEvent.js";

const ROWS: Array<{ label: string; keys: string[] }> = [
  { label: "指令面板", keys: [MOD, "K"] },
  { label: "采纳当前改动", keys: [MOD, "↩"] },
  { label: "拒绝当前改动", keys: [MOD, "⌫"] },
  { label: "聚焦 Agent 输入框", keys: [MOD, "J"] },
  { label: "采纳自动续写", keys: ["Tab"] },
  { label: "收起 / 展开 Agent 面板", keys: [MOD, "\\"] },
  { label: "在改动之间跳转", keys: ["⇧", "⌥", "↑/↓"] },
];

/** 顶栏「?」触发的操作说明弹窗：纯展示、无输入。 */
export function HelpModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
  }, [open]);

  // 捕获阶段拦截 Esc，避免冒泡到全局快捷键处理（比如中断正在跑的 Agent）
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  };
  useDocumentEvent("keydown", onKey, { capture: true });

  useEffect(() => {
    if (!open) returnFocus.current?.focus?.();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[500] flex items-center justify-center bg-[rgba(20,24,40,0.38)] p-5 backdrop-blur-[3px] animate-[fade_0.16s_ease_both]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="help-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-[min(400px,100%)] animate-[pop_0.2s_cubic-bezier(0.2,0.8,0.3,1)_both] rounded-2xl border border-ed-border bg-ed-panel p-5 shadow-ed-lg">
        <h2
          id="help-modal-title"
          className="mb-2 text-[15px] font-bold text-ed-text"
        >
          操作说明
        </h2>
        <div className="flex flex-col gap-0.5">
          {ROWS.map((row) => (
            <div
              key={row.label}
              className="flex items-center justify-between gap-4 border-b border-ed-border py-2 text-[13px] text-ed-text last:border-b-0"
            >
              <span>{row.label}</span>
              <span className="inline-flex flex-none items-center gap-[3px]">
                {row.keys.map((k, i) => (
                  <kbd
                    key={i}
                    className="rounded border border-b-2 border-ed-border bg-ed-panel-sunk px-1.5 py-0.5 font-sans text-[11.5px] text-ed-text-secondary"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-[18px] flex justify-end gap-2">
          <button
            ref={closeRef}
            type="button"
            className="rounded-[9px] bg-ed-primary px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-ed-primary-hover"
            onClick={onClose}
          >
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}
