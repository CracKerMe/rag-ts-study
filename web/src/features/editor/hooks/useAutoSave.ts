import { useCallback, useEffect, useRef, useState } from 'react';
import { DocumentConflictError, saveDocument, type SavedDocument, type SaveDocumentPatch } from '@/features/editor/api/document';
import { toast } from '@/components/overlays/ToastHost';

/**
 * 正文自动保存。
 *
 * 之前这套逻辑是 EditorPage 里的一个裸 setTimeout + `.catch(() => {})`：能存上，
 * 但用户看不到任何反馈，存失败也无声无息，关标签页时最后一秒的输入直接丢掉。
 * 这里把它收成一个有状态机的 hook，补齐四件事：
 *
 * 1. 可见状态——「未保存 / 保存中 / 已保存 hh:mm / 保存失败」都摊在状态栏上；
 * 2. 兜底落盘——切项目、页面隐藏、组件卸载都会把待写的内容先冲出去；
 * 3. 失败重试——退避重试，并在关页面时用浏览器原生确认拦一下；
 * 4. 空转抑制——内容和上次存的一模一样时不发请求（Agent 采纳/拒绝会触发大量 update）。
 */

export type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error' | 'conflict';

export interface AutoSaveOptions {
  /** 取此刻要保存的内容；返回 null 表示编辑器还没就绪，本次跳过 */
  payload: () => SaveDocumentPatch | null;
  /** 停手多久后落盘 */
  debounceMs?: number;
  /** 连续输入时的强制落盘上限——一直不停手也不能一直不存 */
  maxWaitMs?: number;
  /**
   * 服务端那份正文比本地新（409）。这不是传输错误，重试多少次都没用，
   * 必须由用户决定「用我的覆盖」还是「加载对方的」，所以交回给调用方处理。
   */
  onConflict?: (remote: SavedDocument) => void;
}

/** 失败后的退避重试间隔，最后一档循环使用 */
const RETRY_BACKOFF_MS = [4_000, 10_000, 30_000, 60_000];

export interface AutoSaveController {
  state: SaveState;
  /** 最近一次成功保存的时间戳；从未成功过为 null */
  lastSavedAt: number | null;
  /** 有未落盘的改动 */
  dirty: boolean;
  /** 最近一次失败的原因，成功后清空 */
  error: string | null;
  /** 正文变了，安排一次防抖保存 */
  markDirty: () => void;
  /** 立刻保存（⌘S / 切项目 / 页面隐藏）；无改动时是空操作 */
  flush: () => Promise<void>;
  /**
   * 把某份 HTML 认作「已经和服务端一致」的基线：
   * 加载、导入、版本回退都是先 setContent 再由调用方保存，不认基线就会白发一次请求。
   * `updatedAt` 是服务端那份的版本号，冲突检测靠它。
   */
  markSaved: (html: string, updatedAt?: number) => void;
  /** 冲突后「用我的覆盖」：这一次不带版本号，无条件写进去 */
  overwrite: () => Promise<void>;
}

export function useAutoSave(projectId: string, options: AutoSaveOptions): AutoSaveController {
  const { debounceMs = 1_000, maxWaitMs = 15_000 } = options;

  const [state, setState] = useState<SaveState>('idle');
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const projectIdRef = useRef(projectId);

  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  /** 保存进行中又来了新改动：存完立刻再存一次，而不是丢掉 */
  const restartRef = useRef(false);
  const lastSavedHtmlRef = useRef<string | null>(null);
  /** 本地这份正文对应的服务端版本号；null 表示还不知道（不做冲突检测） */
  const baseUpdatedAtRef = useRef<number | null>(null);
  /** 下一次保存跳过冲突检测（用户选了「用我的覆盖」） */
  const forceRef = useRef(false);
  const failuresRef = useRef(0);
  /** 失败只吐一次 toast，重试期间不再打扰 */
  const toastedRef = useRef(false);
  const [dirty, setDirty] = useState(false);

  const clearTimers = useCallback(() => {
    for (const t of [debounceTimer, maxWaitTimer, retryTimer]) {
      if (t.current) clearTimeout(t.current);
      t.current = null;
    }
  }, []);

  const setDirtyFlag = useCallback((next: boolean) => {
    dirtyRef.current = next;
    setDirty(next);
  }, []);

  const markSaved = useCallback(
    (html: string, updatedAt?: number) => {
      lastSavedHtmlRef.current = html;
      if (updatedAt !== undefined) baseUpdatedAtRef.current = updatedAt;
      setDirtyFlag(false);
      clearTimers();
      failuresRef.current = 0;
      toastedRef.current = false;
      setError(null);
      setState((prev) => (prev === 'conflict' || prev === 'error' ? 'saved' : prev));
    },
    [clearTimers, setDirtyFlag],
  );

  /** 真正发请求的一环；scheduleRetry=false 时（卸载/切项目）失败就算了，没有下一轮 */
  const run = useCallback(
    async (opts: { keepalive?: boolean; scheduleRetry?: boolean } = {}): Promise<void> => {
      const { keepalive = false, scheduleRetry = true } = opts;
      if (savingRef.current) {
        restartRef.current = true;
        return;
      }
      const patch = optionsRef.current.payload();
      if (!patch) return;
      // Agent 采纳/拒绝、光标移动都会走 onUpdate，但内容未必真的变了
      if (patch.html === lastSavedHtmlRef.current) {
        setDirtyFlag(false);
        return;
      }

      const target = projectIdRef.current;
      savingRef.current = true;
      restartRef.current = false;
      setState('saving');
      // force 一直留到「真的写成功了」才清：run() 有好几条提前返回的路
      // （编辑器没就绪、内容和上次一样、正在保存中），中途清掉的话，
      // 用户点的那次「用我的覆盖」会静悄悄失效，而下一次普通保存反而带着 force 跑。
      const force = forceRef.current;
      try {
        const saved = await saveDocument(
          target,
          force || baseUpdatedAtRef.current === null
            ? patch
            : { ...patch, baseUpdatedAt: baseUpdatedAtRef.current },
          { keepalive },
        );
        lastSavedHtmlRef.current = patch.html;
        baseUpdatedAtRef.current = saved.updatedAt;
        forceRef.current = false;
        failuresRef.current = 0;
        toastedRef.current = false;
        setError(null);
        setLastSavedAt(saved.updatedAt);
        setDirtyFlag(false);
        setState('saved');
      } catch (err) {
        // 冲突不是传输故障：退避重试一万次也还是 409，只会把退避计时器空转到天亮
        if (err instanceof DocumentConflictError) {
          forceRef.current = false;
          savingRef.current = false;
          restartRef.current = false;
          if (retryTimer.current) clearTimeout(retryTimer.current);
          retryTimer.current = null;
          setError(err.message);
          setState('conflict');
          setDirtyFlag(true);
          optionsRef.current.onConflict?.(err.remote);
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        failuresRef.current += 1;
        setError(message);
        setState('error');
        setDirtyFlag(true);
        if (!toastedRef.current) {
          toastedRef.current = true;
          toast(`正文自动保存失败：${message}；会继续重试，先别关页面`, 'err');
        }
        if (scheduleRetry) {
          const wait = RETRY_BACKOFF_MS[Math.min(failuresRef.current - 1, RETRY_BACKOFF_MS.length - 1)];
          if (retryTimer.current) clearTimeout(retryTimer.current);
          retryTimer.current = setTimeout(() => void run(), wait);
        }
      } finally {
        savingRef.current = false;
        if (restartRef.current) {
          restartRef.current = false;
          void run({ scheduleRetry });
        }
      }
    },
    [setDirtyFlag],
  );

  const markDirty = useCallback(() => {
    setDirtyFlag(true);
    setState((prev) => (prev === 'error' ? prev : 'dirty'));
    if (debounceTimer.current) clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      if (maxWaitTimer.current) {
        clearTimeout(maxWaitTimer.current);
        maxWaitTimer.current = null;
      }
      void run();
    }, debounceMs);
    // 一直不停手（长段口述、Agent 连续改写）时也要有个上限，否则永远等不到那 1 秒空档
    if (!maxWaitTimer.current) {
      maxWaitTimer.current = setTimeout(() => {
        maxWaitTimer.current = null;
        void run();
      }, maxWaitMs);
    }
  }, [debounceMs, maxWaitMs, run, setDirtyFlag]);

  const flush = useCallback(async () => {
    clearTimers();
    if (!dirtyRef.current) return;
    await run();
  }, [clearTimers, run]);

  // 切项目：待写的内容属于「上一个项目」，必须用旧 projectId 冲出去之后再换目标，
  // 否则刚敲的那句话要么丢掉，要么被写进新项目的正文里。
  useEffect(() => {
    if (projectIdRef.current !== projectId) {
      if (dirtyRef.current) void run({ keepalive: true, scheduleRetry: false });
      clearTimers();
      projectIdRef.current = projectId;
      lastSavedHtmlRef.current = null;
      failuresRef.current = 0;
      toastedRef.current = false;
      setDirtyFlag(false);
      setLastSavedAt(null);
      setError(null);
      setState('idle');
    }
  }, [projectId, run, clearTimers, setDirtyFlag]);

  // 页面隐藏（切标签页、切到别的 App、iOS 上返回桌面）是关页面前最后一个可靠的时机：
  // beforeunload 里再发请求经常来不及，visibilitychange 时页面还活着，普通请求就能发完。
  useEffect(() => {
    function onHidden(): void {
      if (document.visibilityState === 'hidden' && dirtyRef.current) void run({ keepalive: true });
    }
    function onBeforeUnload(e: BeforeUnloadEvent): void {
      if (!dirtyRef.current && !savingRef.current) return;
      void run({ keepalive: true, scheduleRetry: false });
      // 请求可能来不及送达，交给浏览器原生确认框兜底
      e.preventDefault();
      e.returnValue = '';
    }
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onHidden);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onHidden);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [run]);

  // 卸载（路由跳走）同样是最后机会：keepalive 让请求不随页面一起被取消
  useEffect(
    () => () => {
      clearTimers();
      if (dirtyRef.current) void run({ keepalive: true, scheduleRetry: false });
    },
    [clearTimers, run],
  );

  /** 冲突后用户选「用我的覆盖」：跳过一次版本检查，直接写 */
  const overwrite = useCallback(async () => {
    forceRef.current = true;
    baseUpdatedAtRef.current = null;
    // 冲突可能发生在「本地内容和上次成功保存的一模一样」时（别处改了、我没改）。
    // 不清掉这个基线的话，run() 会当成空转直接返回，用户点了覆盖却什么也没发生。
    lastSavedHtmlRef.current = null;
    await run({ scheduleRetry: true });
  }, [run]);

  return { state, lastSavedAt, dirty, error, markDirty, flush, markSaved, overwrite };
}
