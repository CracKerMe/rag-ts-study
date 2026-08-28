import { useState } from 'react';
import { CaretRightIcon, MagnifyingGlassIcon } from '@phosphor-icons/react';
import type { RetrieveTrace } from '@/types/agent';

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10.5px] text-ed-text-faint">{label}</span>
      <span className="text-[12px] font-semibold tabular-nums text-ed-text">{value}</span>
    </div>
  );
}

/**
 * 单轮召回的过程快照。Playground 的核心价值之一就是把「RAG 到底做了什么」摊开：
 * 答案不对时，先看是召回没捞到，还是捞到了但被阈值丢了，还是模型没用上。
 */
export function TraceCard({ trace, question }: { trace: RetrieveTrace; question: string }) {
  const [open, setOpen] = useState(false);
  const rewritten = trace.rewrittenQuery.trim();
  const changed = rewritten && rewritten !== question.trim();
  // 「按目录取正文」不做 topK 截断、不经过精排，那几个指标对它没有意义，摊开时要换一套说法，
  // 否则用户会以为「候选 40 → 命中 40」是哪里坏了
  const outline = trace.strategy === 'outline';

  return (
    <div className="mt-2 w-full overflow-hidden rounded-lg border border-ed-border bg-ed-panel-sunk/60">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-[11.5px] font-semibold text-ed-text-secondary transition-colors hover:text-ed-text"
      >
        <CaretRightIcon className={`size-3 flex-none transition-transform duration-200 ${open ? 'rotate-90' : ''}`} />
        <MagnifyingGlassIcon className="size-3.5 flex-none" />
        检索过程
        <span className="ml-auto font-normal tabular-nums text-ed-text-faint">
          {outline ? `按目录取正文 ${trace.hits} 块` : `${trace.candidates} 候选 → ${trace.hits} 命中`} · {trace.retrieveMs}ms
        </span>
      </button>
      {open && (
        <div className="border-t border-ed-border px-3 py-2.5">
          {changed ? (
            <div className="mb-2.5 rounded-md bg-ed-panel px-2.5 py-2 text-[12px] leading-relaxed text-ed-text-secondary">
              <span className="mr-1.5 text-[10.5px] font-semibold text-ed-text-faint">改写后的查询</span>
              {rewritten}
            </div>
          ) : null}
          <div className="grid grid-cols-3 gap-x-3 gap-y-2.5 sm:grid-cols-4">
            <Metric label="检索策略" value={outline ? '按目录取正文' : '语义检索'} />
            {outline ? null : <Metric label="检索模式" value={trace.searchMode === 'hybrid' ? '混合' : '向量'} />}
            {outline ? null : <Metric label="topK" value={String(trace.topK)} />}
            {outline ? null : <Metric label="候选池" value={String(trace.candidates)} />}
            {outline ? null : <Metric label="精排" value={trace.reranked ? '已启用' : '未启用'} />}
            {outline ? null : <Metric label="低相关剔除" value={String(trace.dropped)} />}
            <Metric label="文件名命中" value={String(trace.filenameMatched)} />
            <Metric label={outline ? '进上下文' : '最终命中'} value={String(trace.hits)} />
            <Metric label="召回耗时" value={`${trace.retrieveMs}ms`} />
          </div>
          {outline && (
            <p className="m-0 mt-2.5 text-[11.5px] leading-relaxed text-ed-text-faint">
              这是一个关于文档整体的问题，靠 topK 条分块答不全，因此改为按章节目录直接取正文
              （摘要、引言、结论优先，参考文献不进上下文），不做相关度截断。
            </p>
          )}
          {trace.hits === 0 && (
            <p className="m-0 mt-2.5 text-[11.5px] leading-relaxed text-ed-text-faint">
              一条都没召回：可能是知识库里确实没有相关内容，也可能是相关度都低于阈值（本轮剔除 {trace.dropped} 条）。
              可以试着调大 topK、换成混合检索，或确认相关来源没有被停用。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
