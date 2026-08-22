import { memo } from 'react';
import type { AgentMode } from '@/types/agent';
import { Button } from '@/components/ui/button';

const EXAMPLES = [
  { title: '全文纠错', hint: '逐块检查错别字、语病与标点', prompt: '通读全文，逐块检查错别字、语病、标点与数字单位问题，对每一处问题分别提出最小改动的修改建议。' },
  { title: '对齐知识库口径', hint: '检索既往资料，找出不一致', prompt: '通读全文，用知识库检索核对其中的术语、数据与事实口径，找出与既往资料不一致的地方并逐处提出修改建议。' },
  { title: '在开头补一段摘要', hint: '读完全文后插入新段落', prompt: '通读全文后写一段 3–5 句的摘要，作为新段落插入到文档最前面。' },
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
  return (
    <div className="rail-empty text-[13px] leading-[1.8] text-ed-text-secondary">
      <svg viewBox="0 0 160 120" className="mx-auto mb-3 h-[104px] w-[132px]" fill="none" aria-hidden="true">
        <rect x="30" y="10" width="72" height="94" rx="8" className="fill-ed-panel stroke-ed-border-strong" strokeWidth="1.5" />
        <path d="M42 32h48M42 44h48M42 56h32M42 68h40" className="stroke-ed-border-strong" strokeWidth="2.5" strokeLinecap="round" />
        <rect x="74" y="46" width="66" height="52" rx="9" className="fill-ed-panel stroke-ed-primary" strokeWidth="1.5" />
        <path d="M87 66h40M87 76h28" className="stroke-ed-primary-soft" strokeWidth="3" strokeLinecap="round" />
        <circle cx="107" cy="57" r="3.5" className="fill-ed-primary" />
        <path d="M124 20 L127 27 L134 30 L127 33 L124 40 L121 33 L114 30 L121 27 Z" className="fill-ed-accent-2" />
        <path d="M28 88 L29.6 92 L34 93.5 L29.6 95 L28 99 L26.4 95 L22 93.5 L26.4 92 Z" className="fill-ed-accent" />
      </svg>
      <h3 className="mb-2 text-center text-[13.5px] text-ed-text">把文档交给 Agent</h3>
      它会自己读文档、检索知识库，然后把改动<b className="font-semibold text-ed-text">以 diff 提案的形式</b>放进编辑器，每一处都要你点头才生效。
      <ul className="mt-2.5 flex flex-col gap-[7px]">
        {EXAMPLES.map((ex) => (
          <li key={ex.title} className="flex">
            <Button
              type="button"
              variant="outline"
              className="ex group h-auto flex-1 items-center justify-start gap-2 rounded-[9px] border-ed-border bg-ed-panel-soft px-[11px] py-[9px] text-left text-[12.5px] font-normal leading-[1.55] text-ed-text-secondary transition-[background,border-color,transform] hover:border-[rgba(91,91,214,0.3)] hover:bg-ed-primary-soft hover:text-ed-text active:translate-y-px"
              onClick={() => {
                if (busy) return;
                onModeChange('agent');
                onSubmit(ex.prompt);
              }}
            >
              <span>
                <b className="font-semibold text-ed-text">{ex.title}</b>：{ex.hint}
              </span>
              <span className="go ml-auto flex-none font-bold text-ed-primary opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true">
                ↩
              </span>
            </Button>
          </li>
        ))}
      </ul>
      <div className="mt-2.5 text-xs text-ed-text-faint">
        切到<b className="font-semibold text-ed-text">问答</b>模式可以只提问，不改文档。
      </div>
    </div>
  );
});
