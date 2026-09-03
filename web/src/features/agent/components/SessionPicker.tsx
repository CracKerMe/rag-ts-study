import { useCallback, useState } from 'react';
import { ChatsCircleIcon, PlusIcon, TrashIcon } from '@phosphor-icons/react';
import type { SessionSummary } from '@/types/agent';
import { fetchSessions } from '@/features/agent/api/sessions';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

function relativeTime(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(ms).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
}

/**
 * 会话切换器。
 *
 * 在这之前，同一个项目里只存得下一段对话，想换个话题只能把上一段**删掉**——
 * 而服务端其实一直按项目存着全部会话、还按首条消息自动起了标题，只是前端没露出来。
 * 这里把它接上：换话题从「毁掉旧的」变成「放下旧的」。
 */
export function SessionPicker({
  projectId,
  currentId,
  disabled,
  onSwitch,
  onNew,
  onDelete,
}: {
  projectId: string;
  currentId: string | null;
  disabled: boolean;
  /** 切到某个历史会话 */
  onSwitch: (id: string) => void;
  /** 放下当前会话，开一段新的（不删旧的） */
  onNew: () => void;
  /** 删除某个会话；删的是当前这个时调用方要负责把界面清空 */
  onDelete: (session: SessionSummary) => void;
}) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [loading, setLoading] = useState(false);

  // 菜单展开时才拉，且每次都重拉：标题是服务端在首轮之后才补上的，缓存住只会显示成旧的
  const reload = useCallback(
    (open: boolean): void => {
      if (!open) return;
      setLoading(true);
      void fetchSessions(projectId)
        .then(setSessions)
        .finally(() => setLoading(false));
    },
    [projectId],
  );

  return (
    <DropdownMenu onOpenChange={reload}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
          title="历史会话"
          aria-label="历史会话"
        >
          <ChatsCircleIcon className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-[60vh] w-[260px] overflow-y-auto rounded-lg border border-ed-border bg-ed-panel p-[5px] text-[12.5px] shadow-ed-lg ring-0 ed-scroll"
      >
        <DropdownMenuItem
          disabled={disabled}
          onClick={onNew}
          className="gap-1.5 rounded-md px-[9px] py-1.5 font-semibold text-ed-primary"
        >
          <PlusIcon className="h-3.5 w-3.5 flex-none" weight="bold" /> 新对话
        </DropdownMenuItem>

        <div className="my-1 h-px bg-ed-border-soft" />

        {loading && sessions.length === 0 ? (
          <div className="px-[9px] py-2 text-[11.5px] text-ed-text-faint">正在加载…</div>
        ) : sessions.length === 0 ? (
          <div className="px-[9px] py-2 text-[11.5px] text-ed-text-faint">还没有历史会话</div>
        ) : (
          sessions.map((s) => (
            <DropdownMenuItem
              key={s.id}
              disabled={disabled}
              onClick={() => s.id !== currentId && onSwitch(s.id)}
              className={cn(
                'group flex items-center gap-1.5 rounded-md px-[9px] py-1.5',
                s.id === currentId ? 'bg-ed-primary-soft' : '',
              )}
            >
              <span className="min-w-0 flex-1">
                <span className={cn('block truncate font-medium text-ed-text', s.id === currentId ? 'font-bold text-ed-primary' : '')}>
                  {s.title || '未命名对话'}
                </span>
                <span className="block text-[10.5px] text-ed-text-faint">
                  {relativeTime(s.updatedAt)}
                  {s.id === currentId ? ' · 当前' : ''}
                </span>
              </span>
              <button
                type="button"
                aria-label={`删除会话 ${s.title || '未命名对话'}`}
                title="删除这个会话"
                className="flex-none rounded p-1 text-ed-text-faint opacity-0 transition-opacity hover:bg-ed-danger-bg hover:text-ed-danger focus-visible:opacity-100 group-hover:opacity-100"
                onClick={(e) => {
                  // 不让点击冒泡成「选中这一项」——用户点的是删除，不是切换
                  e.preventDefault();
                  e.stopPropagation();
                  setSessions((prev) => prev.filter((x) => x.id !== s.id));
                  onDelete(s);
                }}
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
