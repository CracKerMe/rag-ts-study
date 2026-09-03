import { useState } from 'react';
import { CaretDownIcon, CheckIcon, MinusIcon, PlusIcon } from '@phosphor-icons/react';

import { CN_FONT_SIZES } from '@/features/editor/lib/page-setup';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

/** "14pt" → 14；解析不出来就返回 null（比如继承自页面设置时值为空） */
export function parseSizePt(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^([\d.]+)(pt|px)?$/.exec(value.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return m[2] === 'px' ? Math.round((n * 0.75 + Number.EPSILON) * 10) / 10 : n;
}

const STEPS = CN_FONT_SIZES.map((s) => s.pt).sort((a, b) => a - b);

/**
 * 选区字号：中文字号名 + 磅值双轨显示，另给加减档与手填。
 * 值为 null 表示不覆盖——此时该段文字沿用「页面设置」里正文/标题各自的字号。
 */
export function FontSizePicker({
  value,
  fallbackPt,
  onChange,
}: {
  /** 当前选区上的字号，如 "12pt"；null 表示继承 */
  value: string | null;
  /** 继承时的实际字号，用来显示灰色占位数字 */
  fallbackPt?: number | null;
  onChange: (value: string | null) => void;
}) {
  const [draft, setDraft] = useState('');
  const currentPt = parseSizePt(value);
  const shownPt = currentPt ?? fallbackPt ?? null;

  function step(dir: 1 | -1): void {
    const base = shownPt ?? 12;
    const next =
      dir === 1
        ? (STEPS.find((s) => s > base + 0.01) ?? Math.min(96, Math.round(base * 1.15 * 10) / 10))
        : ([...STEPS].reverse().find((s) => s < base - 0.01) ?? Math.max(5, Math.round((base / 1.15) * 10) / 10));
    onChange(`${next}pt`);
  }

  function applyDraft(): void {
    const n = Number(draft.trim());
    if (!Number.isFinite(n) || n < 5 || n > 96) return;
    setDraft('');
    onChange(`${n}pt`);
  }

  return (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        title="减小字号"
        onClick={() => step(-1)}
        className="hidden size-8 flex-none place-items-center rounded-lg text-ed-text-secondary transition-colors hover:bg-ed-primary-tint hover:text-ed-text 2xl:grid"
      >
        <MinusIcon className="size-3.5" weight="bold" />
      </button>

      <DropdownMenu>
        <div className="relative flex-none">
          <DropdownMenuTrigger
            title={`字号${currentPt ? `：${currentPt}pt` : '：跟随页面设置'}`}
            className="inline-flex h-8 items-center gap-0.5 rounded-lg border border-transparent px-1.5 text-[12px] text-ed-text-secondary outline-none transition-colors hover:bg-ed-primary-tint hover:text-ed-text focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-open:!bg-ed-primary data-open:!text-white data-open:shadow-[0_3px_9px_rgba(91,84,214,0.34)]"
          >
            <span className={cn('min-w-[26px] text-[12px] font-semibold tabular-nums', !currentPt && 'opacity-60')}>
              {shownPt ? String(shownPt) : '—'}
            </span>
            <CaretDownIcon className="h-[11px] w-[11px] flex-none" weight="bold" />
          </DropdownMenuTrigger>

          <DropdownMenuContent align="start" className="w-[176px] rounded-lg border border-ed-border bg-ed-panel p-2 shadow-ed-lg">
            <button
              type="button"
              onClick={() => onChange(null)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors',
                !currentPt ? 'bg-ed-primary-soft text-ed-primary' : 'text-ed-text-secondary hover:bg-ed-panel-sunk',
              )}
            >
              <span className="grid size-4 flex-none place-items-center">{!currentPt && <CheckIcon className="size-3.5" weight="bold" />}</span>
              跟随页面设置
            </button>

            <div className="ed-scroll mt-1 max-h-[260px] overflow-y-auto">
              {CN_FONT_SIZES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => onChange(`${s.pt}pt`)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] transition-colors',
                    currentPt === s.pt ? 'bg-ed-primary-soft text-ed-primary' : 'text-ed-text hover:bg-ed-panel-sunk',
                  )}
                >
                  <span className="grid size-4 flex-none place-items-center">
                    {currentPt === s.pt && <CheckIcon className="size-3.5" weight="bold" />}
                  </span>
                  <span className="flex-1">{s.label}</span>
                  <span className="text-[11px] tabular-nums text-ed-text-faint">{s.pt}pt</span>
                </button>
              ))}
            </div>

            <div className="mt-2 flex items-center gap-1.5 border-t border-ed-border-soft pt-2">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') applyDraft();
                }}
                inputMode="decimal"
                placeholder="自定义磅值"
                className="h-7 min-w-0 flex-1 rounded-md border border-ed-border bg-ed-panel-soft px-2 text-[12px] text-ed-text outline-none focus:border-ed-primary"
              />
              <button
                type="button"
                disabled={!draft.trim()}
                onClick={applyDraft}
                className="h-7 flex-none rounded-md bg-ed-primary px-2 text-[11.5px] font-semibold text-white transition-opacity disabled:opacity-30"
              >
                应用
              </button>
            </div>
          </DropdownMenuContent>
        </div>
      </DropdownMenu>

      <button
        type="button"
        title="增大字号"
        onClick={() => step(1)}
        className="hidden size-8 flex-none place-items-center rounded-lg text-ed-text-secondary transition-colors hover:bg-ed-primary-tint hover:text-ed-text 2xl:grid"
      >
        <PlusIcon className="size-3.5" weight="bold" />
      </button>
    </div>
  );
}
