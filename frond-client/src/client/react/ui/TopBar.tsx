import { useRef } from 'react';
import type { ThemePref } from '../hooks/useTheme.js';
import { DropGroup, Dropdown } from './Dropdown.js';

export interface DocStatus {
  name: string;
  loaded: boolean;
  running: boolean;
  statusText: string;
}

const THEME_LABEL: Record<ThemePref, string> = { system: '跟随系统', light: '浅色', dark: '深色' };

function ThemeIcon({ theme }: { theme: ThemePref }) {
  if (theme === 'dark') {
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
      </svg>
    );
  }
  if (theme === 'light') {
    return (
      <svg viewBox="0 0 24 24" className="h-4 w-4 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2.5v2.2M12 19.3v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16.5V20" />
    </svg>
  );
}

export function TopBar({
  doc,
  agentRailOpen,
  onToggleAgentRail,
  onOpenHelp,
  onUploadDoc,
  onAddSource,
  onExportMd,
  onExportHtml,
  onScanDocument,
  theme,
  onCycleTheme,
}: {
  doc: DocStatus;
  agentRailOpen: boolean;
  onToggleAgentRail: () => void;
  onOpenHelp: () => void;
  onUploadDoc: (file: File) => void;
  onAddSource: () => void;
  onExportMd: () => void;
  onExportHtml: () => void;
  onScanDocument: () => void;
  theme: ThemePref;
  onCycleTheme: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <header className="topbar relative z-30 flex h-[58px] flex-none items-center gap-2 border-b border-ed-border bg-ed-panel/85 px-3 backdrop-blur-md sm:gap-3 sm:px-[18px]">
      <div className="flex flex-none items-center gap-[11px]">
        <div className="grid h-8 w-8 place-items-center rounded-[10px] bg-ed-primary text-sm font-extrabold tracking-wide text-white shadow-[0_2px_8px_rgba(91,84,214,0.22)]">
          AE
        </div>
        <div className="hidden text-[14.5px] font-bold tracking-wide text-ed-text-strong sm:block">Agent Editor</div>
      </div>

      <div className="relative flex min-w-0 max-w-[160px] flex-1 items-center gap-2 rounded-full border border-ed-border bg-ed-panel-sunk py-1.5 pr-3 pl-[30px] text-[12.5px] text-ed-text-secondary sm:max-w-[320px] sm:flex-none">
        <svg
          viewBox="0 0 24 24"
          className={`absolute left-[11px] top-1/2 h-[15px] w-[15px] -translate-y-1/2 stroke-current ${doc.loaded ? 'text-ed-primary' : 'text-ed-text-faint'}`}
          fill="none"
          strokeWidth={2}
          strokeLinejoin="round"
        >
          <path d="M6 2h8l4 4v16H6z" />
          <path d="M14 2v4h4" />
        </svg>
        <span className={`overflow-hidden text-ellipsis whitespace-nowrap ${doc.loaded ? 'font-semibold text-ed-text' : ''}`}>{doc.name}</span>
      </div>

      {doc.statusText && (
        <span
          role="status"
          aria-live="polite"
          className="hidden items-center gap-[7px] rounded-full border border-[rgba(91,84,214,0.14)] bg-ed-primary-tint px-3 py-[5px] text-[12.5px] font-semibold text-ed-primary md:inline-flex"
        >
          {doc.running && <span className="h-[7px] w-[7px] animate-[pulse_1.1s_ease-in-out_infinite] rounded-full bg-ed-primary" />}
          {doc.statusText}
        </span>
      )}

      <div className="flex-1" />

      <DropGroup>
        <Dropdown
          tooltip="导入 / 导出文档"
          label={<span>文档</span>}
          align="right"
          triggerClassName="h-8 rounded-lg border border-ed-border bg-ed-panel px-[10px_10px_10px_14px] hover:border-ed-border-strong hover:bg-ed-panel-sunk"
          items={[
            { key: 'upload', content: '导入文档…', onSelect: () => fileInputRef.current?.click() },
            { key: 'add-source', content: '添加知识库来源…', onSelect: onAddSource },
            { key: 'scan', content: 'AI 审阅全文…', onSelect: onScanDocument },
            { key: 'export-md', content: '导出为 Markdown', onSelect: onExportMd },
            { key: 'export-html', content: '导出为 HTML', onSelect: onExportHtml },
          ]}
        />
      </DropGroup>

      <button
        type="button"
        className="btn grid h-8 w-8 flex-none place-items-center rounded-lg border border-ed-border bg-ed-panel text-ed-text transition-colors hover:border-ed-border-strong hover:bg-ed-panel-sunk"
        title={`外观：${THEME_LABEL[theme]}（点击切换）`}
        onClick={onCycleTheme}
      >
        <ThemeIcon theme={theme} />
      </button>

      <button
        type="button"
        className="btn hidden h-8 w-8 flex-none place-items-center rounded-lg border border-ed-border bg-ed-panel text-ed-text transition-colors hover:border-ed-border-strong hover:bg-ed-panel-sunk sm:grid"
        title="操作说明与快捷键"
        aria-haspopup="dialog"
        onClick={onOpenHelp}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M9.5 9a2.5 2.5 0 0 1 4.9.8c0 1.7-2.4 2-2.4 3.6" />
          <path d="M12 17.2h.01" />
        </svg>
      </button>

      <button
        type="button"
        className={`btn inline-flex h-8 flex-none items-center justify-center gap-1.5 rounded-lg border border-ed-border px-2.5 text-ed-text transition-colors hover:border-ed-border-strong hover:bg-ed-panel-sunk sm:px-3 ${
          agentRailOpen ? 'bg-ed-primary-soft text-ed-primary' : 'bg-ed-panel'
        }`}
        aria-pressed={agentRailOpen}
        title={agentRailOpen ? '收起 Agent 面板（⌘\\）' : '展开 Agent 面板（⌘\\）'}
        onClick={onToggleAgentRail}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </svg>
        <span className="hidden sm:inline">面板</span>
      </button>

      <input
        ref={fileInputRef}
        type="file"
        hidden
        accept=".pdf,.docx,.md,.markdown,.txt"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onUploadDoc(file);
        }}
      />
    </header>
  );
}
