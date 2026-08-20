import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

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
}: {
  trigger?: ReactNode;
  label: ReactNode;
  items: DropdownItem[];
  align?: 'left' | 'right';
  tooltip?: string;
  className?: string;
  menuClassName?: string;
  triggerClassName?: string;
}) {
  const hit = items.some((it) => it.active);

  return (
    <DropdownMenu>
      <div className={cn('relative flex-none', className)}>
        <DropdownMenuTrigger
          className={cn(
            'inline-flex h-[30px] items-center gap-1 rounded-lg border border-transparent px-3 text-[12.5px] font-semibold text-ed-text-secondary outline-none transition-colors hover:bg-ed-primary-tint hover:text-ed-text data-open:!bg-ed-primary data-open:!text-white data-open:shadow-[0_3px_9px_rgba(91,84,214,0.34)]',
            hit && '!bg-ed-primary !text-white shadow-[0_3px_9px_rgba(91,84,214,0.34)]',
            triggerClassName,
          )}
          title={tooltip}
          data-tooltip={tooltip}
        >
          <span className="inline-flex items-center gap-1 font-semibold">{trigger ?? label}</span>
          <ChevronDown className="h-[11px] w-[11px] flex-none" strokeWidth={2.2} />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align={align === 'right' ? 'end' : 'start'}
          className={cn('min-w-[172px] rounded-[11px] border border-ed-border bg-ed-panel p-[5px] shadow-ed-lg', menuClassName)}
        >
          {items.map((it) => (
            <DropdownMenuItem
              key={it.key}
              variant={it.danger ? 'destructive' : 'default'}
              className={cn(
                'w-full rounded-[7px] px-[9px] py-1.5 text-[12.5px] font-medium text-ed-text',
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
