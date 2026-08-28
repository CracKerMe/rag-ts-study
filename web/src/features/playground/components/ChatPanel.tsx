import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { PaperPlaneRightIcon, StopIcon } from '@phosphor-icons/react';
import type { PlaygroundSource } from '@/features/playground/api/playground';
import type { ChatMessage } from '@/features/playground/storage';
import { MessageItem } from '@/features/playground/components/MessageItem';
import { sourceLabel } from '@/lib/sourceLabel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/** 从已入库的文件名造几个开场问题——空白输入框是新用户最容易卡住的地方 */
function suggestionsFor(sources: PlaygroundSource[]): string[] {
  const [head, second] = sources;
  if (!head) return [];
  const first = sourceLabel(head);
  return [
    `总结一下《${first}》的要点`,
    `《${first}》里有哪些关键结论？`,
    second ? `对比《${first}》和《${sourceLabel(second)}》的差异` : `《${first}》里有哪些还没讲清楚的地方？`,
  ];
}

export function ChatPanel({
  messages,
  busy,
  sources,
  enabledCount,
  onAsk,
  onStop,
  onRegenerate,
  onPreview,
}: {
  messages: ChatMessage[];
  busy: boolean;
  sources: PlaygroundSource[];
  enabledCount: number;
  onAsk: (question: string) => void;
  onStop: () => void;
  onRegenerate: (assistantMessageId: number) => void;
  onPreview: (source: { docId: string; filename: string }) => void;
}) {
  const [question, setQuestion] = useState('');
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages]);

  const hasDocs = sources.length > 0;
  const canSend = hasDocs && !busy && question.trim().length > 0;

  function send(raw?: string) {
    const text = (raw ?? question).trim();
    if (!hasDocs || busy || !text) return;
    onAsk(text);
    setQuestion('');
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) send();
  }

  return (
    <section className="flex min-h-[420px] flex-col overflow-hidden rounded-lg border border-ed-border bg-ed-panel lg:h-[calc(100vh-140px)]">
      <div className="flex items-center gap-2 border-b border-ed-border px-[18px] py-3.5 text-sm font-semibold">
        <span className={`h-2 w-2 flex-none rounded-full ${hasDocs && enabledCount > 0 ? 'bg-ed-success' : 'bg-ed-text-faint'}`} />
        基于已入库文档问答
        {hasDocs && (
          <span className="ml-auto text-[11.5px] font-normal tabular-nums text-ed-text-faint">
            检索范围 {enabledCount}/{sources.length} 份文档
          </span>
        )}
      </div>

      <div className="ed-scroll flex flex-1 flex-col gap-3.5 overflow-y-auto p-[18px]" ref={list} aria-live="polite">
        {messages.length === 0 ? (
          <div className="mx-auto my-auto flex w-full max-w-[440px] flex-col items-center gap-3 text-center">
            <p className="m-0 text-[13px] leading-relaxed text-ed-text-secondary">
              {hasDocs ? '知识库已就绪，从一个问题开始吧。' : '先在左侧上传一份文档，入库后就能提问。'}
            </p>
            {hasDocs && (
              <div className="flex w-full flex-wrap justify-center gap-2">
                {suggestionsFor(sources).map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => send(suggestion)}
                    className="min-w-0 max-w-full truncate rounded-full border border-ed-border bg-ed-panel-soft px-3 py-1.5 text-[12px] text-ed-text-secondary transition-colors hover:border-ed-primary/50 hover:bg-ed-primary-tint hover:text-ed-primary"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((message, index) => (
            <MessageItem
              key={message.id}
              message={message}
              question={messages[index - 1]?.text ?? ''}
              busy={busy}
              onRegenerate={() => onRegenerate(message.id)}
              onPreview={onPreview}
            />
          ))
        )}
      </div>

      <div className="flex gap-2.5 border-t border-ed-border px-[18px] py-3.5">
        <Input
          className="h-10 min-w-0 flex-1 px-3.5 text-sm"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={hasDocs ? '输入你的问题…' : '请先上传文档'}
          disabled={!hasDocs}
          autoComplete="off"
        />
        {busy ? (
          <Button variant="outline" size="lg" className="h-10 gap-1.5 px-4 text-sm" onClick={onStop}>
            <StopIcon className="size-4" weight="fill" />
            停止
          </Button>
        ) : (
          <Button size="lg" className="h-10 gap-1.5 px-4 text-sm" disabled={!canSend} onClick={() => send()}>
            <PaperPlaneRightIcon className="size-4" />
            发送
          </Button>
        )}
      </div>
    </section>
  );
}
