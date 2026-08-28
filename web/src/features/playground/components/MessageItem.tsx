import { memo, useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { ArrowClockwiseIcon, CopyIcon, StopCircleIcon, WarningIcon } from '@phosphor-icons/react';
import type { ChatMessage } from '@/features/playground/storage';
import { AnswerSources } from '@/features/playground/components/AnswerSources';
import { TraceCard } from '@/features/playground/components/TraceCard';
import { toast } from '@/components/overlays/ToastHost';
import { renderBlock } from '@/lib/markdown';

/**
 * 把回答里的 [1] [2] 变成可点击角标。放在 markdown 渲染之后、注入之前：
 * markdown-it 以 html:false 初始化，模型输出的原始标签已经被转义，这里再插我们自己的
 * <sup> 是安全的；而且要跳过 <a>/<code> 里的方括号（脚注式链接、代码里的数组下标）。
 */
function linkCitations(html: string, total: number): string {
  if (total === 0) return html;
  return html.replace(/\[(\d{1,2})\]/g, (match, raw: string) => {
    const index = Number(raw);
    if (index < 1 || index > total) return match;
    return `<sup class="pg-cite" data-cite="${index}" role="button" tabindex="0" title="查看第 ${index} 条来源">${index}</sup>`;
  });
}

export const MessageItem = memo(function MessageItem({
  message,
  question,
  onRegenerate,
  onPreview,
  busy,
}: {
  message: ChatMessage;
  /** 该回答对应的用户提问，仅用于 TraceCard 判断查询是否被改写过 */
  question: string;
  onRegenerate: () => void;
  onPreview: (source: { docId: string; filename: string }) => void;
  busy: boolean;
}) {
  const isUser = message.role === 'user';
  const streaming = message.status === 'streaming';
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  // 流式期间渲染纯文本：半截的 Markdown 语法（未闭合的 ** 、只写了一半的表格）
  // 每帧都会重排一次，闪得没法读。等 done 之后再一次性渲染。
  const html = useMemo(
    () => (isUser || streaming ? null : linkCitations(renderBlock(message.text), message.sources?.length ?? 0)),
    [isUser, streaming, message.text, message.sources?.length],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(message.text);
      toast('已复制回答', 'ok');
    } catch {
      toast('复制失败：浏览器拒绝了剪贴板访问', 'err');
    }
  }

  return (
    <motion.article
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ type: 'spring', stiffness: 100, damping: 20 }}
      className={`group/message flex max-w-[86%] flex-col ${isUser ? 'ml-auto items-end self-end' : 'w-full self-start'}`}
    >
      <div className="mb-1 flex items-center gap-2 text-[11px] text-ed-text-secondary">
        {isUser ? '你' : '助手'}
        {message.status === 'aborted' && (
          <span className="inline-flex items-center gap-1 text-ed-text-faint">
            <StopCircleIcon className="size-3" />
            已停止
          </span>
        )}
      </div>
      <div
        className={`flex items-start gap-1.5 break-words rounded-lg px-3.5 py-2.5 text-sm ${
          isUser
            ? 'whitespace-pre-wrap rounded-br-[4px] bg-ed-primary text-white'
            : `rounded-bl-[4px] border border-ed-border bg-ed-panel-sunk text-ed-text ${
                streaming ? "whitespace-pre-wrap after:ml-0.5 after:animate-pulse after:text-ed-primary after:content-['▋']" : ''
              } ${message.status === 'error' ? 'whitespace-pre-wrap text-ed-danger' : ''}`
        }`}
      >
        {message.status === 'error' ? <WarningIcon className="mt-0.5 size-3.5 flex-none" /> : null}
        {html === null ? (
          message.text
        ) : (
          <div
            className="pg-md min-w-0 flex-1"
            onClick={(event) => {
              const cite = (event.target as HTMLElement).closest('[data-cite]');
              if (cite) setFocusIndex(Number(cite.getAttribute('data-cite')));
            }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>

      {!isUser && !streaming && message.text.trim() && (
        <div className="mt-1 flex gap-1 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/message:opacity-100">
          <button
            type="button"
            onClick={() => void copy()}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-ed-text-faint transition-colors hover:bg-ed-panel-sunk hover:text-ed-text"
          >
            <CopyIcon className="size-3" />
            复制
          </button>
          <button
            type="button"
            onClick={onRegenerate}
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-ed-text-faint transition-colors hover:bg-ed-panel-sunk hover:text-ed-text disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowClockwiseIcon className="size-3" />
            重新生成
          </button>
        </div>
      )}

      {message.sources?.length ? (
        <AnswerSources
          sources={message.sources}
          focusIndex={focusIndex}
          onFocusHandled={() => setFocusIndex(null)}
          onPreview={onPreview}
        />
      ) : null}
      {message.trace ? <TraceCard trace={message.trace} question={question} /> : null}
    </motion.article>
  );
});
