import { memo } from 'react';
import { ArrowRightIcon, MagicWandIcon, NotePencilIcon, SparkleIcon, TargetIcon } from '@phosphor-icons/react';
import type { AgentMode } from '@/types/agent';
import { Button } from '@/components/ui/button';
import type { Icon } from '@phosphor-icons/react';

const ANALYZE_PROMPT = '通读全文，找出这篇文档里最值得处理的问题，逐处提出最小改动的修改建议。';

const ACTIONS: Array<{ icon: Icon; title: string; hint: string; prompt: string }> = [
  { icon: MagicWandIcon, title: '全文纠错', hint: '逐块检查错别字、语病与标点', prompt: '通读全文，逐块检查错别字、语病、标点与数字单位问题，对每一处问题分别提出最小改动的修改建议。' },
  { icon: TargetIcon, title: '对齐知识库口径', hint: '检索既往资料，找出不一致', prompt: '通读全文，用知识库检索核对其中的术语、数据与事实口径，找出与既往资料不一致的地方并逐处提出修改建议。' },
  { icon: NotePencilIcon, title: '在开头补一段摘要', hint: '读完全文后插入新段落', prompt: '通读全文后写一段 3–5 句的摘要，作为新段落插入到文档最前面。' },
];

export const EmptyState = memo(function EmptyState({
  busy,
  onModeChange,
  onSubmit,
}: {
  busy: boolean;
  onModeChange: (mode: AgentMode) => void;
  onSubmit: (message: string) => void;
}) {
  function run(prompt: string): void {
    if (busy) return;
    onModeChange('agent');
    onSubmit(prompt);
  }

  return (
    <div className="rail-empty text-[13px] leading-[1.7] text-ed-text-secondary">
      <svg viewBox="0 0 160 120" className="mx-auto mb-2.5 h-[76px] w-[96px]" fill="none" aria-hidden="true">
        <rect x="30" y="10" width="72" height="94" rx="8" className="fill-ed-panel stroke-ed-border-strong" strokeWidth="1.5" />
        <path d="M42 32h48M42 44h48M42 56h32M42 68h40" className="stroke-ed-border-strong" strokeWidth="2.5" strokeLinecap="round" />
        <rect x="74" y="46" width="66" height="52" rx="9" className="fill-ed-panel stroke-ed-primary" strokeWidth="1.5" />
        <path d="M87 66h40M87 76h28" className="stroke-ed-primary-soft" strokeWidth="3" strokeLinecap="round" />
        <circle cx="107" cy="57" r="3.5" className="fill-ed-primary" />
        <path d="M124 20 L127 27 L134 30 L127 33 L124 40 L121 33 L114 30 L121 27 Z" className="fill-ed-accent-2" />
        <path d="M28 88 L29.6 92 L34 93.5 L29.6 95 L28 99 L26.4 95 L22 93.5 L26.4 92 Z" className="fill-ed-accent" />
      </svg>

      <h3 className="mb-1.5 text-center text-[13.5px] font-semibold text-ed-text">先让 Agent 读懂这篇文档</h3>
      <p className="text-center">
        它会自己读文档、检索知识库，然后把改动<b className="font-semibold text-ed-text">以 diff 提案的形式</b>放进编辑器，每一处都要你点头才生效。
      </p>

      <Button
        type="button"
        className="mt-3 h-9 w-full gap-1.5 rounded-[10px] bg-ed-primary font-semibold text-white hover:bg-ed-primary-hover disabled:opacity-60"
        disabled={busy}
        onClick={() => run(ANALYZE_PROMPT)}
      >
        <SparkleIcon className="h-4 w-4" weight="fill" aria-hidden="true" />
        分析当前文档
      </Button>

      <div className="my-3 flex items-center gap-2 text-[11px] font-medium text-ed-text-faint">
        <span className="h-px flex-1 bg-ed-border-soft" />
        或试试具体任务
        <span className="h-px flex-1 bg-ed-border-soft" />
      </div>

      <ul className="flex flex-col gap-1.5">
        {ACTIONS.map(({ icon: ActionIcon, title, hint, prompt }) => (
          <li key={title}>
            <button
              type="button"
              disabled={busy}
              className="group flex w-full items-center gap-2.5 rounded-[10px] border border-ed-border-soft bg-ed-panel-soft px-2.5 py-2 text-[12px] text-left transition-colors hover:border-[rgba(91,91,214,0.3)] hover:bg-ed-primary-tint disabled:pointer-events-none disabled:opacity-60"
              onClick={() => run(prompt)}
            >
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[8px] bg-ed-primary-soft text-ed-primary">
                <ActionIcon className="h-3.5 w-3.5" weight="bold" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12.5px] font-semibold text-ed-text">{title}</span>
                <span className="block truncate text-[11.5px] text-ed-text-secondary">{hint}</span>
              </span>
              <ArrowRightIcon
                className="h-3.5 w-3.5 flex-none text-ed-primary opacity-0 transition-opacity group-hover:opacity-100"
                aria-hidden="true"
              />
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-3 text-center text-[11.5px] text-ed-text-faint">
        选中正文里的一段话按 <b className="font-semibold text-ed-text">⌘⇧K</b>，就在选区旁边直接下指令；
        输入框里打 <b className="font-semibold text-ed-text">@</b> 可以指定这一轮只看哪份资料。
      </div>
    </div>
  );
});
