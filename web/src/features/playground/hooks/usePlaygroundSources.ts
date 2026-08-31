import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlaygroundSource } from '@/features/playground/api/playground';
import { deleteSource, ingestFile, listSources } from '@/features/playground/api/playground';
import { loadDisabledSources, saveDisabledSources } from '@/features/playground/storage';
import { toast } from '@/components/overlays/ToastHost';

export const SUPPORTED_EXTENSIONS = /\.(pdf|png|jpg|jpeg|bmp|gif|webp|docx|md|markdown|txt)$/i;

export type UploadStatus = 'pending' | 'uploading' | 'done' | 'skipped' | 'error';

export interface UploadItem {
  id: number;
  filename: string;
  status: UploadStatus;
  /** done 时是本次入库的分块数，skipped 时是库里已有的分块数 */
  chunks?: number;
  /** skipped 且重名时：库里那份的文件名 */
  duplicateOf?: string;
  message?: string;
  /** 失败重试用；成功后置空，让 File 引用能被回收 */
  file?: File;
}

/** 成功项在队列里停留多久后自动消失（毫秒）——失败项不自动清，用户得看见 */
const DONE_TTL = 3200;

/**
 * Playground 知识库面板的状态：文档列表、上传队列、启用/禁用集合。
 *
 * 上传串行执行：服务端 /ingest 本来就用 enqueueIngest 串行化了入库，
 * 前端并发发出去只会一起排队，还看不出「正在处理第几个」。
 */
export function usePlaygroundSources() {
  const [sources, setSources] = useState<PlaygroundSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [queue, setQueue] = useState<UploadItem[]>([]);
  const [disabled, setDisabled] = useState<string[]>(() => loadDisabledSources());
  const nextId = useRef(1);
  const uploading = useRef(false);
  const pending = useRef<UploadItem[]>([]);
  const timers = useRef<number[]>([]);

  useEffect(() => saveDisabledSources(disabled), [disabled]);
  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  const refresh = useCallback(async () => {
    try {
      setSources(await listSources());
    } catch (error) {
      toast(`加载知识库失败：${error instanceof Error ? error.message : String(error)}`, 'err');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const patchItem = useCallback((id: number, update: Partial<UploadItem>) => {
    setQueue((current) => current.map((item) => (item.id === id ? { ...item, ...update } : item)));
  }, []);

  const scheduleRemoval = useCallback((id: number) => {
    const timer = window.setTimeout(() => setQueue((current) => current.filter((item) => item.id !== id)), DONE_TTL);
    timers.current.push(timer);
  }, []);

  /** 串行消费 pending 队列，直到清空为止 */
  const drain = useCallback(async () => {
    if (uploading.current) return;
    uploading.current = true;
    try {
      while (pending.current.length > 0) {
        const item = pending.current.shift()!;
        patchItem(item.id, { status: 'uploading' });
        try {
          const result = await ingestFile(item.file!);
          patchItem(item.id, {
            status: result.skipped ? 'skipped' : 'done',
            chunks: result.chunks,
            duplicateOf: result.duplicateOf,
            file: undefined,
          });
          scheduleRemoval(item.id);
        } catch (error) {
          patchItem(item.id, { status: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      }
      await refresh();
    } finally {
      uploading.current = false;
      if (pending.current.length > 0) {
        void drain();
      }
    }
  }, [patchItem, refresh, scheduleRemoval]);

  const upload = useCallback(
    (files: File[]) => {
      const accepted: UploadItem[] = [];
      const rejected: string[] = [];
      for (const file of files) {
        if (SUPPORTED_EXTENSIONS.test(file.name)) {
          accepted.push({ id: nextId.current++, filename: file.name, status: 'pending', file });
        } else {
          rejected.push(file.name);
        }
      }
      if (rejected.length > 0) {
        toast(`已忽略 ${rejected.length} 个不支持的文件：仅支持 PDF / PNG / JPG / JPEG / BMP / GIF / WEBP / DOCX / MD / TXT`, 'err');
      }
      if (accepted.length === 0) return;
      setQueue((current) => [...current, ...accepted]);
      pending.current.push(...accepted);
      void drain();
    },
    [drain],
  );

  const retry = useCallback(
    (id: number) => {
      setQueue((current) => {
        const item = current.find((entry) => entry.id === id);
        if (item?.file) {
          pending.current.push(item);
          void drain();
        }
        return current.map((entry) => (entry.id === id ? { ...entry, status: 'pending', message: undefined } : entry));
      });
    },
    [drain],
  );

  const dismiss = useCallback((id: number) => setQueue((current) => current.filter((item) => item.id !== id)), []);

  const remove = useCallback(async (docId: string) => {
    const previous = sources;
    setSources((current) => current.filter((source) => source.docId !== docId));
    try {
      await deleteSource(docId);
      setDisabled((current) => current.filter((id) => id !== docId));
      toast('已从知识库删除', 'ok');
    } catch (error) {
      setSources(previous);
      toast(`删除失败：${error instanceof Error ? error.message : String(error)}`, 'err');
    }
  }, [sources]);

  const toggle = useCallback((docId: string, enabled: boolean) => {
    setDisabled((current) => (enabled ? current.filter((id) => id !== docId) : current.includes(docId) ? current : [...current, docId]));
  }, []);

  const toggleAll = useCallback(
    (enabled: boolean) => setDisabled(enabled ? [] : sources.map((source) => source.docId)),
    [sources],
  );

  const disabledSet = new Set(disabled);
  const enabledDocIds = sources.filter((source) => !disabledSet.has(source.docId)).map((source) => source.docId);

  return {
    sources,
    loading,
    queue,
    disabledSet,
    enabledDocIds,
    /** 传给 /ask 的 docIds：没有任何禁用时给 undefined（全库），否则给启用列表 */
    askDocIds: disabledSet.size === 0 ? undefined : enabledDocIds,
    upload,
    retry,
    dismiss,
    remove,
    toggle,
    toggleAll,
    refresh,
  };
}
