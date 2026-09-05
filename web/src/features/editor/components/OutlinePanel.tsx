import type { Editor } from '@tiptap/core';
import { memo, useEffect, useState } from 'react';
import { ClockCounterClockwiseIcon, ListBulletsIcon, SparkleIcon, WarningIcon } from '@phosphor-icons/react';

import { buildOutline, type OutlineSection } from '@/features/editor/lib/outline';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

/** 层级缩进：h1 顶格，往下每级 10px，超过 h4 不再继续缩，免得挤成一条线 */
function indentOf(level: number): number {
  return Math.min(Math.max(level - 1, 0), 3) * 10;
}

/**
 * 文档大纲 / 改动地图。
 *
 * 只做导航和俯瞰两件事：左边是标题层级，右边是这一节压着多少处待审阅的 AI 改动、
 * 多少处后台校对问题。文档一长，diff 就散在看不见的地方——这个面板让「AI 动了哪儿」
 * 在滚动之前就能看清，也给「这一节先处理」提供了落点。
 */
function OutlinePanelImpl({
  editor,
  revision,
  onJump,
  onSectionAction,
  onSectionReview,
}: {
  editor: Editor | null;
  /** 每次 ProseMirror transaction 都会变，靠它触发重算 */
  revision: number;
  onJump: (section: OutlineSection) => void;
  /** 对某一节单独下指令（把这一节的文字当选区交给 Agent） */
  onSectionAction: (section: OutlineSection) => void;
  /** 整节采纳 / 拒绝：直接把这一节的提案 id 交给审阅层批量处理 */
  onSectionReview: (ids: string[], action: 'accept' | 'reject') => void;
}) {
  // 大纲是全文遍历 + 全量标记归并，绝不能挂在按键路径上同步跑。
  // 防抖 250ms：停手之后才重算，打字过程中大纲保持上一帧，肉眼看不出差别。
  const [sections, setSections] = useState<OutlineSection[]>([]);
  useEffect(() => {
    if (!editor) return setSections([]);
    const timer = setTimeout(() => setSections(buildOutline(editor)), 250);
    return () => clearTimeout(timer);
  }, [editor, revision]);

  const totalPending = sections.reduce((n, s) => n + s.pendingIds.length, 0);
  const totalIssues = sections.reduce((n, s) => n + s.issues, 0);
  const totalStale = sections.reduce((n, s) => n + s.staleCitations, 0);

  return (
    <aside className="ed-outline hidden w-[212px] flex-none flex-col overflow-hidden border-r border-ed-border bg-ed-panel-soft md:flex">
      <div className="flex flex-none items-center gap-1.5 border-b border-ed-border px-3 py-2 text-[11.5px] font-bold text-ed-text-secondary">
        <ListBulletsIcon className="h-3.5 w-3.5 flex-none" aria-hidden="true" />
        <span>大纲</span>
        <span className="flex-1" />
        {totalPending > 0 && (
          <span className="rounded-full bg-ed-primary-soft px-1.5 py-px text-[10.5px] font-bold text-ed-primary" title={`全文 ${totalPending} 处待审阅`}>
            {totalPending}
          </span>
        )}
        {totalIssues > 0 && (
          <span className="rounded-full bg-ed-warn-bg px-1.5 py-px text-[10.5px] font-bold text-ed-warn" title={`全文 ${totalIssues} 处校对问题`}>
            {totalIssues}
          </span>
        )}
        {totalStale > 0 && (
          <span
            className="rounded-full bg-ed-danger-bg px-1.5 py-px text-[10.5px] font-bold text-ed-danger"
            title={`全文 ${totalStale} 处引用的依据已过期`}
          >
            {totalStale}
          </span>
        )}
      </div>

      <div className="ed-scroll flex-1 overflow-y-auto p-1.5">
        {sections.length === 0 ? (
          <p className="px-2 py-3 text-[11.5px] leading-relaxed text-ed-text-faint">
            还没有内容。用 <b className="font-semibold text-ed-text-secondary">##</b> 写标题，或让 Agent 帮你补结构，这里就会列出来。
          </p>
        ) : (
          <ul className="flex flex-col gap-px">
            {sections.map((s) => (
              <li key={`${s.id}:${s.level}`}>
                <div className="group flex items-center gap-1 rounded-md pr-1 hover:bg-ed-primary-tint">
                  <button
                    type="button"
                    className="min-w-0 flex-1 rounded-md py-1.5 pl-2 text-[12px] text-left outline-none focus-visible:ring-2 focus-visible:ring-ed-primary/40"
                    style={{ paddingLeft: 8 + indentOf(s.level) }}
                    title={`${s.title} · ${s.blocks} 段 / ${s.chars} 字`}
                    onClick={() => onJump(s)}
                  >
                    <span
                      className={`block truncate text-[12px] ${s.level <= 1 ? 'font-bold text-ed-text' : s.level === 2 ? 'font-semibold text-ed-text' : 'text-ed-text-secondary'}`}
                    >
                      {s.title}
                    </span>
                  </button>

                  {s.pendingIds.length > 0 && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="flex flex-none items-center gap-0.5 rounded-full bg-ed-primary-soft px-1.5 py-px text-[10px] font-bold text-ed-primary outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ed-primary/40"
                          title={`${s.pendingIds.length} 处 AI 改动待审阅——点开可整节处理`}
                        >
                          <SparkleIcon className="h-2.5 w-2.5" weight="fill" aria-hidden="true" />
                          {s.pendingIds.length}
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="min-w-[150px] rounded-lg border border-ed-border bg-ed-panel p-[5px] text-[12.5px] shadow-ed-lg ring-0">
                        <DropdownMenuItem className="rounded-md px-[9px] py-1.5" onClick={() => onJump(s)}>
                          定位到这一节
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="rounded-md px-[9px] py-1.5 font-semibold text-ed-success"
                          onClick={() => onSectionReview(s.pendingIds, 'accept')}
                        >
                          采纳这 {s.pendingIds.length} 处
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="rounded-md px-[9px] py-1.5 font-semibold text-ed-danger"
                          onClick={() => onSectionReview(s.pendingIds, 'reject')}
                        >
                          拒绝这 {s.pendingIds.length} 处
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {s.issues > 0 && (
                    <span
                      className="flex flex-none items-center gap-0.5 rounded-full bg-ed-warn-bg px-1.5 py-px text-[10px] font-bold text-ed-warn"
                      title={`${s.issues} 处校对问题`}
                    >
                      <WarningIcon className="h-2.5 w-2.5" weight="fill" aria-hidden="true" />
                      {s.issues}
                    </span>
                  )}
                  {s.staleCitations > 0 && (
                    <span
                      className="flex flex-none items-center gap-0.5 rounded-full bg-ed-danger-bg px-1.5 py-px text-[10px] font-bold text-ed-danger"
                      title={`${s.staleCitations} 处引用的依据已过期——这一节当初参考的资料已被重新入库`}
                    >
                      <ClockCounterClockwiseIcon className="h-2.5 w-2.5" weight="bold" aria-hidden="true" />
                      {s.staleCitations}
                    </span>
                  )}
                  <button
                    type="button"
                    className="flex-none rounded p-1 text-[12px] text-ed-primary opacity-0 transition-opacity hover:bg-ed-primary-soft focus-visible:opacity-100 group-hover:opacity-100"
                    title="只让 AI 处理这一节"
                    aria-label={`只让 AI 处理「${s.title}」`}
                    onClick={() => onSectionAction(s)}
                  >
                    <SparkleIcon className="h-3 w-3" aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </aside>
  );
}

export const OutlinePanel = memo(OutlinePanelImpl);
