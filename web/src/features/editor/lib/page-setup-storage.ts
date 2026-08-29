import { DEFAULT_PAGE_SETUP, normalizePageSetup, type PageSetup } from '@/features/editor/lib/page-setup';

const KEY_PREFIX = 'agent-editor:page-setup:';

/** 页面设置按项目存本地，和 preset-storage 一样的命名空间/容错模式 */
export function loadPageSetup(projectId: string): PageSetup {
  try {
    const raw = localStorage.getItem(KEY_PREFIX + projectId);
    if (!raw) return structuredClone(DEFAULT_PAGE_SETUP);
    return normalizePageSetup(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULT_PAGE_SETUP);
  }
}

export function savePageSetup(projectId: string, setup: PageSetup): void {
  try {
    localStorage.setItem(KEY_PREFIX + projectId, JSON.stringify(setup));
  } catch {
    /* 隐私模式下写不了 localStorage，不影响本次会话 */
  }
}

export function clearPageSetup(projectId: string): void {
  try {
    localStorage.removeItem(KEY_PREFIX + projectId);
  } catch {
    /* 同上 */
  }
}
