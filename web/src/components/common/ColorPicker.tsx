import { type ReactNode, useState } from 'react';
import { CaretDownIcon, CheckIcon } from '@phosphor-icons/react';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

export interface ColorSwatch {
  label: string;
  value: string;
}

const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * 字体色 / 背景色的通用取色器：触发器复用 Dropdown 的视觉规格，
 * 但菜单内容是色板网格而不是列表项，所以不走 components/common/Dropdown 那套 items API，
 * 直接基于 Radix DropdownMenu 原语搭一个专用弹层。
 */
export function ColorPicker({
  tooltip,
  icon,
  swatches,
  activeColor,
  onPick,
  onClear,
  clearLabel,
  underlineColor,
}: {
  tooltip: string;
  icon: ReactNode;
  swatches: ColorSwatch[];
  activeColor?: string | null;
  onPick: (value: string) => void;
  onClear: () => void;
  clearLabel: string;
  /** 触发器图标下方那条细色条，标出当前生效的颜色（未设置时为透明） */
  underlineColor?: string | null;
}) {
  const [hexDraft, setHexDraft] = useState('');
  const hexValid = HEX_RE.test(hexDraft.trim());

  function applyHexDraft(): void {
    const v = hexDraft.trim();
    if (HEX_RE.test(v)) {
      onPick(v.length === 4 ? `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}` : v);
      setHexDraft('');
    }
  }

  return (
    <DropdownMenu>
      <div className="relative flex-none">
        {/* 触发器保持和其余按钮一样的单行居中，颜色指示条改成绝对定位贴底，
           这样图标本身的视觉重心和相邻按钮对齐，不会因为多出一行内容而显得偏上 */}
        <DropdownMenuTrigger
          className="relative inline-flex h-8 items-center gap-0.5 rounded-lg border border-transparent px-1.5 text-[12px] text-ed-text-secondary outline-none transition-colors hover:bg-ed-primary-tint hover:text-ed-text focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-open:!bg-ed-primary data-open:!text-white data-open:shadow-[0_3px_9px_rgba(91,84,214,0.34)]"
          title={tooltip}
          data-tooltip={tooltip}
        >
          {icon}
          <CaretDownIcon className="h-[11px] w-[11px] flex-none" strokeWidth={2} />
          <span
            className="pointer-events-none absolute bottom-[3px] left-1/2 h-[3px] w-4 -translate-x-1/2 rounded-full"
            style={{ background: underlineColor || 'transparent' }}
          />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[186px] rounded-lg border border-ed-border bg-ed-panel p-2.5 shadow-ed-lg">
          <button
            type="button"
            onClick={onClear}
            className="mb-2 flex w-full items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-[12px] font-medium text-ed-text-secondary transition-colors hover:bg-ed-panel-sunk hover:text-ed-text"
          >
            <span className="grid size-5 flex-none place-items-center rounded-md border border-dashed border-ed-border-strong bg-ed-panel text-[10px] text-ed-text-faint">A</span>
            {clearLabel}
          </button>
          <div className="grid grid-cols-6 gap-2">
            {swatches.map((s) => (
              <button
                key={s.value}
                type="button"
                title={s.label}
                aria-label={s.label}
                onClick={() => onPick(s.value)}
                className={cn(
                  'relative grid size-6 flex-none place-items-center rounded-full border border-black/[0.06] transition-transform duration-150 ease-out hover:scale-110 active:scale-95',
                )}
                style={{ background: s.value }}
              >
                {activeColor === s.value && (
                  <CheckIcon
                    className="size-3.5 drop-shadow-[0_1px_1px_rgba(0,0,0,0.35)]"
                    weight="bold"
                    style={{ color: '#fff' }}
                  />
                )}
              </button>
            ))}
          </div>

          <div className="mt-2.5 flex items-center gap-1.5 border-t border-ed-border-soft pt-2.5">
            <label
              title="自定义颜色"
              className="relative grid size-6 flex-none cursor-pointer place-items-center overflow-hidden rounded-full border border-black/[0.06]"
              style={{ background: 'conic-gradient(from 0deg, #e5484d, #d97a3d, #b7791f, #17936b, #0f9b8e, #2f6fed, #5b54d6, #d6409f, #e5484d)' }}
            >
              <input
                type="color"
                value={activeColor && HEX_RE.test(activeColor) ? activeColor : '#5b54d6'}
                onChange={(e) => onPick(e.target.value)}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </label>
            <input
              type="text"
              value={hexDraft}
              onChange={(e) => setHexDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') applyHexDraft(); }}
              placeholder="#RRGGBB"
              spellCheck={false}
              className="h-6 min-w-0 flex-1 rounded-md border border-ed-border bg-ed-panel-soft px-1.5 font-mono text-[11px] text-ed-text outline-none focus:border-ed-primary"
            />
            <button
              type="button"
              disabled={!hexValid}
              onClick={applyHexDraft}
              className="h-6 flex-none rounded-md bg-ed-primary px-2 text-[11px] font-semibold text-white transition-opacity disabled:opacity-30"
            >
              应用
            </button>
          </div>
        </DropdownMenuContent>
      </div>
    </DropdownMenu>
  );
}
