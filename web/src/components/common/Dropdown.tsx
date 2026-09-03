import type { ReactNode } from 'react';
import { CaretDownIcon } from '@phosphor-icons/react';

import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/**
 * 一组下拉共享的互斥域：同一时刻至多一个下拉展开。
 * Radix 的每个 DropdownMenu 在点击新触发器时，会因「点击目标在旧菜单之外」而自动关闭旧菜单，
 * 天然满足互斥语义，因此这里不再需要额外的共享 Context，仅保留占位以兼容既有调用方。
 */
export function DropGroup({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

export interface DropdownItem {
  key: string;
  content: ReactNode;
  active?: boolean;
  danger?: boolean;
  onSelect: () => void;
}

/**
 * 分组下拉：触发器 + 菜单，基于 Radix DropdownMenu，键盘导航/外部点击收起均由其内置处理。
 * 命令的执行仍由外层通过 items[].onSelect 处理。
 */
export function Dropdown({
  trigger,
  label,
  items,
  align = 'left',
  tooltip,
  className = '',
  menuClassName = '',
  triggerClassName = '',
  triggerActive,
}: {
  trigger?: ReactNode;
  label: ReactNode;
  items: DropdownItem[];
  align?: 'left' | 'right';
  tooltip?: string;
  className?: string;
  menuClassName?: string;
  triggerClassName?: string;
  /** 触发器是否高亮，默认等于「任意菜单项 active」；传入时覆盖默认判断——
   * 用于「默认项本身也标 active（好在菜单里打勾）但不希望触发器常年高亮」的场景，如段落样式的“正文”。 */
  triggerActive?: boolean;
}) {
  const hit = triggerActive ?? items.some((it) => it.active);

  return (
    <DropdownMenu>
      <div className={cn('relative flex-none', className)}>
        <DropdownMenuTrigger
          className={cn(
            'inline-flex h-8 items-center gap-1 rounded-lg border border-transparent px-3 text-[12px] font-semibold text-ed-text-secondary outline-none transition-colors hover:bg-ed-primary-tint hover:text-ed-text focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 data-open:!bg-ed-primary data-open:!text-white data-open:shadow-[0_3px_9px_rgba(91,84,214,0.34)]',
            triggerClassName,
            // 高亮态必须排在 triggerClassName 之后：底色和白字是一对，
            // twMerge 只会保留同一属性的最后一个类，调用方传的 `!bg-transparent`
            // 会把这里的紫色底吃掉、只剩白字，按钮就在白底工具栏上彻底看不见了。
            // hover 也一并锁死，否则调用方的 hover:!bg-* 会在悬停时复现同一个问题。
            hit &&
              '!bg-ed-primary !text-white shadow-[0_3px_9px_rgba(91,84,214,0.34)] hover:!bg-ed-primary hover:!text-white',
          )}
          title={tooltip}
          data-tooltip={tooltip}
        >
          <span className="inline-flex items-center gap-1 font-semibold">{trigger ?? label}</span>
          <CaretDownIcon className="h-[11px] w-[11px] flex-none" weight="bold" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align={align === 'right' ? 'end' : 'start'}
          className={cn('min-w-[172px] rounded-lg border border-ed-border bg-ed-panel p-[5px] shadow-ed-lg', menuClassName)}
        >
          {items.map((it) => (
            <DropdownMenuItem
              key={it.key}
              variant={it.danger ? 'destructive' : 'default'}
              className={cn(
                'w-full rounded-md px-[9px] py-1.5 text-[12px] font-medium text-ed-text',
                it.active && 'bg-ed-primary-soft font-bold text-ed-primary',
              )}
              onSelect={() => it.onSelect()}
            >
              {it.content}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </div>
    </DropdownMenu>
  );
}
