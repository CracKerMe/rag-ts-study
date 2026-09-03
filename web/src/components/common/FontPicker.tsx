import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { CaretDownIcon, CheckIcon, MagnifyingGlassIcon, WarningIcon } from '@phosphor-icons/react';

import {
  FONT_CATALOG,
  FONT_CATEGORIES,
  FONT_CATEGORY_LABEL,
  customFontStack,
  fontLabel,
  isFontAvailable,
  isStackAvailable,
  primaryFamily,
  type FontDef,
} from '@/features/editor/lib/fonts';
import { cn } from '@/lib/utils';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

const RECENTS_KEY = 'agent-editor:recent-fonts';
const RECENTS_MAX = 5;

function loadRecents(): string[] {
  try {
    const raw = localStorage.getItem(RECENTS_KEY);
    return raw ? (JSON.parse(raw) as string[]).filter((s) => typeof s === 'string').slice(0, RECENTS_MAX) : [];
  } catch {
    return [];
  }
}

function pushRecent(stack: string): string[] {
  const next = [stack, ...loadRecents().filter((s) => s !== stack)].slice(0, RECENTS_MAX);
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式写不了，仅影响「最近使用」这一段 */
  }
  return next;
}

/** 一行字体：左侧勾选态，中间用该字体自身渲染名字，右侧标出本机是否装了它 */
function FontRow({
  label,
  stack,
  active,
  available,
  onPick,
}: {
  label: string;
  stack: string;
  active: boolean;
  available: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onPick}
      title={available ? stack : `本机未安装「${primaryFamily(stack)}」，将回退到栈内其它字体：${stack}`}
      className={cn(
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
        active ? 'bg-ed-primary-soft text-ed-primary' : 'text-ed-text hover:bg-ed-panel-sunk',
      )}
    >
      <span className="grid size-4 flex-none place-items-center">
        {active && <CheckIcon className="size-3.5" weight="bold" />}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px]" style={{ fontFamily: stack }}>
        {label}
      </span>
      <span className="flex-none text-[13px] text-ed-text-faint" style={{ fontFamily: stack }} aria-hidden>
        永 Ag
      </span>
      {!available && (
        <span className="flex flex-none items-center gap-0.5 rounded px-1 py-px text-[10px] font-semibold text-ed-text-faint" title="本机未安装，显示时会回退到其它字体">
          <WarningIcon className="size-3" />
          未装
        </span>
      )}
    </button>
  );
}

/**
 * 字体选择器：分组目录 + 搜索 + 最近使用 + 手填任意字体名。
 *
 * 每一项都用它自己的字体渲染，并标出「本机是否装了」——没装的字体照样能选
 * （文档可能发给装了这个字体的人），但至少不会让人以为选了没生效。
 */
export function FontPicker({
  value,
  onChange,
  tooltip = '字体',
  variant = 'toolbar',
  trigger,
  align = 'start',
  clearLabel = '默认字体',
}: {
  /** 当前字体的完整回退栈；null / 空串表示继承默认 */
  value: string | null;
  /** 传 null 表示清除字体设置 */
  onChange: (stack: string | null) => void;
  tooltip?: string;
  variant?: 'toolbar' | 'field';
  trigger?: ReactNode;
  align?: 'start' | 'end';
  clearLabel?: string;
}) {
  const [query, setQuery] = useState('');
  const [custom, setCustom] = useState('');
  const [recents, setRecents] = useState<string[]>(loadRecents);
  const [open, setOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  // Radix 打开菜单时会把焦点放到第一个菜单项上，抢在它之后再把焦点交给搜索框。
  // 补一次延时重试：菜单开在 Dialog 里时，Dialog 的焦点陷阱会晚一步再抢一次焦点。
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    const timer = setTimeout(() => searchRef.current?.focus(), 80);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [open]);

  const current = value || null;
  const label = fontLabel(current);

  // 可用性探测走 canvas 量文字宽度，同一族名只算一次，这里再按渲染缓存一层
  const availability = useMemo(() => {
    const map = new Map<string, boolean>();
    FONT_CATALOG.forEach((f) => map.set(f.key, isFontAvailable(f)));
    return map;
  }, []);

  const matched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return FONT_CATALOG;
    return FONT_CATALOG.filter(
      (f) => f.label.toLowerCase().includes(q) || f.key.includes(q) || f.probe.some((p) => p.toLowerCase().includes(q)),
    );
  }, [query]);

  const grouped = useMemo(() => {
    const out: { category: string; fonts: FontDef[] }[] = [];
    FONT_CATEGORIES.forEach((cat) => {
      const fonts = matched.filter((f) => f.category === cat);
      if (fonts.length) out.push({ category: FONT_CATEGORY_LABEL[cat], fonts });
    });
    return out;
  }, [matched]);

  function pick(stack: string | null): void {
    if (stack) setRecents(pushRecent(stack));
    onChange(stack);
  }

  function applyCustom(): void {
    const stack = customFontStack(custom);
    if (!stack) return;
    setCustom('');
    pick(stack);
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <div className={cn('relative', variant === 'field' ? 'w-full' : 'flex-none')}>
        <DropdownMenuTrigger
          title={tooltip}
          data-tooltip={tooltip}
          className={cn(
            'inline-flex items-center outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
            variant === 'field'
              ? 'h-8 w-full justify-between gap-1 rounded-lg border border-ed-border bg-ed-panel px-2 text-[12px] text-ed-text data-open:border-ed-primary'
              : 'h-8 gap-0.5 rounded-lg border border-transparent px-1.5 text-[12px] text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text data-open:!bg-ed-primary data-open:!text-white data-open:shadow-[0_3px_9px_rgba(91,84,214,0.34)]',
          )}
        >
          {variant === 'field' ? (
            <span className="min-w-0 flex-1 truncate text-left" style={{ fontFamily: current ?? undefined }}>
              {current ? label : clearLabel}
            </span>
          ) : (
            (trigger ?? <span className="max-w-[92px] truncate text-[12px] font-semibold">{label}</span>)
          )}
          <CaretDownIcon className="h-[11px] w-[11px] flex-none" weight="bold" />
        </DropdownMenuTrigger>

        <DropdownMenuContent
          align={align}
          className="w-[268px] rounded-lg border border-ed-border bg-ed-panel p-2 shadow-ed-lg"
        >
          <div className="relative mb-1.5">
            <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-ed-text-faint" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              // Radix 菜单自带首字母跳转，不拦住的话搜索框里根本打不出字
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="搜索字体…"
              spellCheck={false}
              className="h-7 w-full rounded-md border border-ed-border bg-ed-panel-soft pr-2 pl-7 text-[12px] text-ed-text outline-none focus:border-ed-primary"
            />
          </div>

          <div className="ed-scroll max-h-[300px] overflow-y-auto">
            <button
              type="button"
              onClick={() => pick(null)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors',
                !current ? 'bg-ed-primary-soft text-ed-primary' : 'text-ed-text-secondary hover:bg-ed-panel-sunk',
              )}
            >
              <span className="grid size-4 flex-none place-items-center">{!current && <CheckIcon className="size-3.5" weight="bold" />}</span>
              {clearLabel}
            </button>

            {!query && recents.length > 0 && (
              <>
                <div className="mt-1.5 px-2 pb-0.5 text-[10.5px] font-bold tracking-wide text-ed-text-faint uppercase">最近使用</div>
                {recents.map((stack) => (
                  <FontRow
                    key={`recent-${stack}`}
                    label={fontLabel(stack)}
                    stack={stack}
                    active={current === stack}
                    available={isStackAvailable(stack)}
                    onPick={() => pick(stack)}
                  />
                ))}
              </>
            )}

            {grouped.map((group) => (
              <div key={group.category}>
                <div className="mt-1.5 px-2 pb-0.5 text-[10.5px] font-bold tracking-wide text-ed-text-faint uppercase">{group.category}</div>
                {group.fonts.map((f) => (
                  <FontRow
                    key={f.key}
                    label={f.label}
                    stack={f.stack}
                    active={current === f.stack}
                    available={availability.get(f.key) ?? true}
                    onPick={() => pick(f.stack)}
                  />
                ))}
              </div>
            ))}

            {grouped.length === 0 && (
              <div className="px-2 py-3 text-center text-[11.5px] text-ed-text-faint">没有匹配的字体，可在下方直接填族名</div>
            )}
          </div>

          <div className="mt-2 flex items-center gap-1.5 border-t border-ed-border-soft pt-2">
            <input
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Enter') applyCustom();
              }}
              placeholder="自定义字体名，如 华文细黑"
              spellCheck={false}
              className="h-7 min-w-0 flex-1 rounded-md border border-ed-border bg-ed-panel-soft px-2 text-[12px] text-ed-text outline-none focus:border-ed-primary"
            />
            <button
              type="button"
              disabled={!custom.trim()}
              onClick={applyCustom}
              className="h-7 flex-none rounded-md bg-ed-primary px-2 text-[11.5px] font-semibold text-white transition-opacity disabled:opacity-30"
            >
              应用
            </button>
          </div>
        </DropdownMenuContent>
      </div>
    </DropdownMenu>
  );
}
