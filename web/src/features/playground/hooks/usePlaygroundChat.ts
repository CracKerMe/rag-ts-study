import { useCallback, useEffect, useRef, useState } from 'react';
import type { SourceChunk, RetrieveTrace } from '@/types/agent';
import { askQuestion } from '@/features/playground/api/playground';
import type { ChatMessage } from '@/features/playground/storage';
import { clearSession, loadSession, saveSession } from '@/features/playground/storage';
import type { RetrievalSettings } from '@/features/playground/storage';
import { readSSELines } from '@/lib/sse';

interface AskContext {
  docIds?: string[];
  retrieval: RetrievalSettings;
}

/**
 * Playground 对话状态机：消息列表、SSE 消费、中止、重生成、本地持久化。
 *
 * 两个必须保留的既有实现：
 * 1. token delta 按帧合并 flush——逐条 setState 是 O(消息数 × token 数) 的整表重渲染；
 * 2. 没收到 done 事件即视为连接中断，否则「回答被截断」会伪装成正常结束。
 */
export function usePlaygroundChat() {
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadSession());
  const [busy, setBusy] = useState(false);
  const nextId = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const latest = useRef(messages);

  // id 计数器要接着上次的会话往下走，否则恢复出来的历史消息会和新消息撞 key
  if (nextId.current === 0) nextId.current = messages.reduce((max, message) => Math.max(max, message.id), 0) + 1;

  latest.current = messages;
  useEffect(() => saveSession(messages), [messages]);
  useEffect(() => () => abort.current?.abort(), []);

  const updateMessage = useCallback((id: number, update: Partial<ChatMessage>) => {
    setMessages((current) => current.map((message) => (message.id === id ? { ...message, ...update } : message)));
  }, []);

  /** 把已完成的消息整理成给服务端的对话历史：流式中/出错/空的都不该进上下文 */
  function historyOf(messages: ChatMessage[]) {
    return messages
      .filter((message) => message.status !== 'streaming' && message.status !== 'error' && message.text.trim())
      .map((message) => ({ role: message.role === 'user' ? ('user' as const) : ('assistant' as const), content: message.text }));
  }

  const run = useCallback(
    async (question: string, history: ReturnType<typeof historyOf>, assistantId: number, context: AskContext) => {
      const controller = new AbortController();
      abort.current = controller;
      setBusy(true);

      let answer = '';
      let frame = 0;
      const flush = () => {
        frame = 0;
        updateMessage(assistantId, { text: answer });
      };
      const schedule = () => {
        if (!frame) frame = requestAnimationFrame(flush);
      };

      try {
        const response = await askQuestion(question, {
          history,
          docIds: context.docIds,
          topK: context.retrieval.topK,
          searchMode: context.retrieval.searchMode,
          signal: controller.signal,
        });
        let sources: SourceChunk[] = [];
        let trace: RetrieveTrace | undefined;
        let completed = false;
        for await (const line of readSSELines(response)) {
          let data: { type?: string; content?: string; message?: string; sources?: SourceChunk[]; trace?: RetrieveTrace };
          try {
            data = JSON.parse(line);
          } catch {
            continue;
          }
          if (data.type === 'delta') {
            answer += data.content ?? '';
            schedule();
          } else if (data.type === 'trace') trace = data.trace;
          else if (data.type === 'sources') sources = data.sources ?? [];
          else if (data.type === 'error') throw new Error(data.message || '回答生成失败');
          else if (data.type === 'done') completed = true;
        }
        if (!completed) throw new Error('连接意外中断，本轮回答可能不完整');
        if (frame) cancelAnimationFrame(frame);
        updateMessage(assistantId, { sources, trace, status: undefined, text: answer.trim() ? answer : '（未生成回答）' });
      } catch (error) {
        if (frame) cancelAnimationFrame(frame);
        // 用户主动停止：已经打出来的内容是有价值的，留着并标记「已停止」，不要报错吓人。
        // fetch 与 reader.read() 在 abort 时抛的都是 AbortError。
        if (controller.signal.aborted) {
          updateMessage(assistantId, { status: 'aborted', text: answer.trim() ? answer : '（已停止，未生成内容）' });
        } else {
          updateMessage(assistantId, {
            status: 'error',
            text: `出错了：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      } finally {
        if (abort.current === controller) abort.current = null;
        setBusy(false);
      }
    },
    [updateMessage],
  );

  const ask = useCallback(
    (raw: string, context: AskContext) => {
      const question = raw.trim();
      if (!question || abort.current) return;
      const history = historyOf(latest.current);
      const userId = nextId.current++;
      const assistantId = nextId.current++;
      setMessages((current) => [
        ...current,
        { id: userId, role: 'user', text: question },
        { id: assistantId, role: 'ai', text: '', status: 'streaming' },
      ]);
      void run(question, history, assistantId, context);
    },
    [run],
  );

  /** 重跑某条回答：丢弃它本身，历史只取到对应提问之前，避免把旧答案又喂回去 */
  const regenerate = useCallback(
    (assistantMessageId: number, context: AskContext) => {
      if (abort.current) return;
      const current = latest.current;
      const index = current.findIndex((message) => message.id === assistantMessageId);
      if (index < 1) return;
      const question = current[index - 1];
      if (question?.role !== 'user') return;
      const history = historyOf(current.slice(0, index - 1));
      setMessages(current.map((message) => (message.id === assistantMessageId ? { ...message, text: '', sources: undefined, trace: undefined, status: 'streaming' as const } : message)));
      void run(question.text, history, assistantMessageId, context);
    },
    [run],
  );

  const stop = useCallback(() => abort.current?.abort(), []);

  const clear = useCallback(() => {
    abort.current?.abort();
    setMessages([]);
    clearSession();
  }, []);

  return { messages, busy, ask, regenerate, stop, clear };
}
