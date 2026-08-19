import { useRef } from 'react';
import { DropGroup, Dropdown } from './Dropdown.js';

export interface DocStatus {
  name: string;
  loaded: boolean;
  running: boolean;
  statusText: string;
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
}: {
  doc: DocStatus;
  agentRailOpen: boolean;
  onToggleAgentRail: () => void;
  onOpenHelp: () => void;
  onUploadDoc: (file: File) => void;
  onAddSource: () => void;
  onExportMd: () => void;
  onExportHtml: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <header className="topbar relative z-30 flex h-[58px] flex-none items-center gap-3 border-b border-ed-border bg-white/85 px-[18px] backdrop-blur-md">
      <div className="flex flex-none items-center gap-[11px]">
        <div className="grid h-8 w-8 place-items-center rounded-[10px] bg-ed-primary text-sm font-extrabold tracking-wide text-white shadow-[0_2px_8px_rgba(91,84,214,0.22)]">
          AE
        </div>
        <div className="text-[14.5px] font-bold tracking-wide text-ed-text-strong">Agent Editor</div>
      </div>

      <div className="relative flex max-w-[320px] items-center gap-2 rounded-full border border-ed-border bg-ed-panel-sunk py-1.5 pr-3 pl-[30px] text-[12.5px] text-ed-text-secondary">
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
          className="inline-flex items-center gap-[7px] rounded-full border border-[rgba(91,84,214,0.14)] bg-ed-primary-tint px-3 py-[5px] text-[12.5px] font-semibold text-ed-primary"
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
          triggerClassName="h-8 rounded-lg border border-ed-border bg-white px-[10px_10px_10px_14px] hover:border-ed-border-strong hover:bg-[#f6f7fb]"
          items={[
            { key: 'upload', content: '导入文档…', onSelect: () => fileInputRef.current?.click() },
            { key: 'add-source', content: '添加知识库来源…', onSelect: onAddSource },
            { key: 'export-md', content: '导出为 Markdown', onSelect: onExportMd },
            { key: 'export-html', content: '导出为 HTML', onSelect: onExportHtml },
          ]}
        />
      </DropGroup>

      <button
        type="button"
        className="btn grid h-8 w-8 flex-none place-items-center rounded-lg border border-ed-border bg-white text-ed-text transition-colors hover:border-ed-border-strong hover:bg-ed-panel-sunk"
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
        className={`btn inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-ed-border px-3 text-ed-text transition-colors hover:border-ed-border-strong hover:bg-ed-panel-sunk ${
          agentRailOpen ? 'bg-ed-primary-soft text-ed-primary' : 'bg-white'
        }`}
        aria-pressed={agentRailOpen}
        title={agentRailOpen ? '收起 Agent 面板（⌘\\）' : '展开 Agent 面板（⌘\\）'}
        onClick={onToggleAgentRail}
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 stroke-current" fill="none" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </svg>
        <span>面板</span>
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
