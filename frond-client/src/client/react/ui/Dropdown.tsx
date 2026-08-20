import {
  createContext,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { useDocumentEvent } from "../hooks/useDocumentEvent.js";

/**
 * 一组下拉共享的互斥域：同一时刻至多一个下拉展开。
 * 用 Context 而不是全局单例，方便工具栏下拉与顶栏下拉各自独立成域（互不影响）。
 */
interface DropGroupApi {
  openId: string | null;
  setOpenId: (id: string | null) => void;
}
const DropGroupContext = createContext<DropGroupApi | null>(null);

export function DropGroup({ children }: { children: ReactNode }) {
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <DropGroupContext.Provider value={{ openId, setOpenId }}>
      {children}
    </DropGroupContext.Provider>
  );
}

export interface DropdownItem {
  key: string;
  content: ReactNode;
  active?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

/**
 * 分组下拉：触发器 + 菜单，行为覆盖打开/关闭/互斥/键盘导航/外部点击收起。
 * 命令的执行仍由外层通过 items[].onSelect 处理。
 */
export function Dropdown({
  trigger,
  label,
  items,
  align = "left",
  tooltip,
  className = "",
  menuClassName = "",
  triggerClassName = "",
}: {
  trigger?: ReactNode;
  label: ReactNode;
  items: DropdownItem[];
  align?: "left" | "right";
  tooltip?: string;
  className?: string;
  menuClassName?: string;
  triggerClassName?: string;
}) {
  const id = useId();
  const group = useContext(DropGroupContext);
  const [localOpen, setLocalOpen] = useState(false);
  const open = group ? group.openId === id : localOpen;
  const setOpen = useCallback(
    (v: boolean) => (group ? group.setOpenId(v ? id : null) : setLocalOpen(v)),
    [group, id],
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const onMousedown = (e: MouseEvent): void => {
    if (!open) return;
    if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
  };
  useDocumentEvent("mousedown", onMousedown);

  const onKeydown = (e: globalThis.KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };
  useDocumentEvent("keydown", onKeydown, { capture: true });

  const focusItem = (index: number): void => {
    const btns =
      menuRef.current?.querySelectorAll<HTMLButtonElement>("button[data-item]");
    btns?.[index]?.focus();
  };

  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>): void => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    setOpen(true);
    requestAnimationFrame(() =>
      focusItem(e.key === "ArrowDown" ? 0 : items.length - 1),
    );
  };

  const onMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const btns = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>(
        "button[data-item]",
      ) ?? []),
    ];
    const index = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (btns.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      const next =
        index < 0
          ? step > 0
            ? 0
            : btns.length - 1
          : (index + step + btns.length) % btns.length;
      btns[next]?.focus();
    } else if (e.key === "Home") {
      e.preventDefault();
      btns[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      btns[btns.length - 1]?.focus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  const hit = items.find((it) => it.active);

  return (
    <div className={`relative flex-none ${className}`} ref={rootRef} data-drop>
      <button
        type="button"
        ref={triggerRef}
        className={`drop-trigger inline-flex h-[30px] items-center gap-1 rounded-lg border border-transparent px-3 text-[12.5px] font-semibold text-ed-text-secondary transition-colors hover:bg-ed-primary-tint hover:text-ed-text ${triggerClassName} ${
          open || hit
            ? "!bg-ed-primary !text-white shadow-[0_3px_9px_rgba(91,84,214,0.34)] hover:!bg-ed-primary hover:!text-white"
            : ""
        }`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={tooltip}
        data-tooltip={tooltip}
        onClick={() => setOpen(!open)}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="drop-label inline-flex items-center gap-1 font-semibold">
          {trigger ?? label}
        </span>
        <svg
          className="h-[11px] w-[11px] flex-none stroke-current"
          viewBox="0 0 24 24"
          fill="none"
          strokeWidth={2.2}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          className={`drop-menu absolute top-[calc(100%+6px)] z-[70] min-w-[172px] rounded-[11px] border border-ed-border bg-ed-panel p-[5px] shadow-ed-lg animate-[drop-in_0.14s_ease-out] ${
            align === "right" ? "right-0" : "left-0"
          } ${menuClassName}`}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              data-item
              role="menuitem"
              className={`flex w-full items-center gap-[9px] rounded-[7px] px-[9px] py-1.5 text-left text-[12.5px] font-medium transition-colors ${
                it.danger
                  ? "text-ed-danger hover:bg-ed-danger-bg"
                  : it.active
                    ? "bg-ed-primary-soft font-bold text-ed-primary"
                    : "text-ed-text hover:bg-ed-panel-sunk"
              }`}
              onClick={() => {
                it.onSelect();
                setOpen(false);
              }}
            >
              {it.content}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
