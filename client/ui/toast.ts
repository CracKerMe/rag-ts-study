import { $ } from '../lib/dom.js';

let timer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string, type?: 'ok' | 'err'): void {
  const node = $('#toast');
  node.textContent = message;
  node.className = `toast ${type ?? ''}`;
  node.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => {
    node.hidden = true;
  }, 3200);
}
