import { useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { FileTextIcon, ListBulletsIcon, QuestionIcon, SidebarSimpleIcon } from '@phosphor-icons/react';
import type { ThemePref } from '@/hooks/useTheme';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { DropGroup, Dropdown } from '@/components/common/Dropdown';
import { SUPPORTED_ACCEPT } from '@/lib/supportedFiles';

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
  projectName,
  agentRailOpen,
  onToggleAgentRail,
  outlineOpen,
  onToggleOutline,
  onOpenHelp,
  onUploadDoc,
  onAddSource,
  onOpenExport,
  onOpenPageSetup,
  onScanDocument,
  onOpenVersionHistory,
  onOpenGlossary,
  theme,
  onCycleTheme,
}: {
  doc: DocStatus;
  projectName: string;
  agentRailOpen: boolean;
  onToggleAgentRail: () => void;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  onOpenHelp: () => void;
  onUploadDoc: (file: File) => void;
  onAddSource: () => void;
  onOpenExport: () => void;
  onOpenPageSetup: () => void;
  onScanDocument: () => void;
  onOpenVersionHistory: () => void;
  onOpenGlossary: () => void;
  theme: ThemePref;
  onCycleTheme: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  return (
    <header className="topbar relative z-30 flex h-[58px] flex-none items-center gap-2 border-b border-ed-border bg-ed-panel/85 px-3 shadow-[0_4px_20px_rgba(20,24,45,0.04)] backdrop-blur-md sm:gap-3 sm:px-[18px]">
      <Link
        to="/projects"
        className="flex flex-none items-center gap-[11px]"
        title="返回项目列表"
      >
        <div className="grid h-8 w-8 place-items-center rounded-[10px] bg-[image:var(--ed-grad)] text-sm font-extrabold tracking-wide text-white shadow-[0_2px_10px_rgba(109,91,252,0.32)]">
          AE
        </div>
        <div className="hidden text-[14.5px] font-bold tracking-wide text-ed-text-strong sm:block">{projectName || 'Agent Editor'}</div>
      </Link>

      <div className="relative flex min-w-0 max-w-[160px] flex-1 items-center gap-2 rounded-full border border-ed-border bg-ed-panel-sunk py-1.5 pr-3 pl-[30px] text-[12.5px] text-ed-text-secondary sm:max-w-[320px] sm:flex-none">
        <FileTextIcon
          className={cn(
            'absolute left-[11px] top-1/2 h-4 w-4 -translate-y-1/2',
            doc.loaded ? 'text-ed-primary' : 'text-ed-text-faint',
          )}
          weight="bold"
        />
        <span className={cn('overflow-hidden text-ellipsis whitespace-nowrap', doc.loaded && 'font-semibold text-ed-text')}>{doc.name}</span>
      </div>

      {doc.statusText && (
        <span
          role="status"
          aria-live="polite"
          className="hidden items-center gap-[7px] rounded-full border border-[rgba(91,84,214,0.14)] bg-ed-primary-tint px-3 py-1.5 text-[12.5px] font-semibold text-ed-primary md:inline-flex"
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
          triggerClassName="h-8 rounded-lg border border-ed-border bg-ed-panel pl-[14px] pr-2.5 hover:border-ed-border-strong hover:bg-ed-panel-sunk"
          items={[
            { key: 'upload', content: '导入文档…', onSelect: () => fileInputRef.current?.click() },
            { key: 'add-source', content: '添加知识库来源…', onSelect: onAddSource },
            { key: 'scan', content: 'AI 审阅全文…', onSelect: onScanDocument },
            { key: 'version-history', content: '版本历史…', onSelect: onOpenVersionHistory },
            { key: 'glossary', content: '术语表与风格…', onSelect: onOpenGlossary },
            { key: 'export', content: '导出…', onSelect: onOpenExport },
            { key: 'page-setup', content: '页面设置…', onSelect: onOpenPageSetup },
          ]}
        />
      </DropGroup>

      <Button
        type="button"
        variant="outline"
        size="icon"
        className="flex-none border-ed-border bg-ed-panel text-ed-text hover:border-ed-border-strong hover:bg-ed-panel-sunk"
        title={`外观：${THEME_LABEL[theme]}（点击切换）`}
        onClick={onCycleTheme}
      >
        <ThemeIcon theme={theme} />
      </Button>

      <Button
        type="button"
        variant="outline"
        size="icon"
        className="hidden flex-none border-ed-border bg-ed-panel text-ed-text hover:border-ed-border-strong hover:bg-ed-panel-sunk sm:flex"
        title="操作说明与快捷键"
        aria-haspopup="dialog"
        onClick={onOpenHelp}
      >
        <QuestionIcon className="h-4 w-4" />
      </Button>

      <Button
        type="button"
        variant="outline"
        size="icon"
        className={cn(
          'flex-none border-ed-border text-ed-text hover:border-ed-border-strong hover:bg-ed-panel-sunk',
          outlineOpen ? 'bg-ed-primary-soft text-ed-primary' : 'bg-ed-panel',
        )}
        aria-pressed={outlineOpen}
        title={outlineOpen ? '收起大纲（⌘⇧O）' : '展开大纲（⌘⇧O）'}
        onClick={onToggleOutline}
      >
        <ListBulletsIcon className="h-4 w-4" aria-hidden="true" />
      </Button>

      <Button
        type="button"
        variant="outline"
        className={cn(
          'flex-none gap-1.5 border-ed-border px-2.5 font-semibold text-ed-text hover:border-ed-border-strong hover:bg-ed-panel-sunk sm:px-3',
          agentRailOpen ? 'bg-ed-primary-soft text-ed-primary' : 'bg-ed-panel',
        )}
        aria-pressed={agentRailOpen}
        title={agentRailOpen ? '收起 Agent 面板（⌘\\）' : '展开 Agent 面板（⌘\\）'}
        onClick={onToggleAgentRail}
      >
        <SidebarSimpleIcon className="h-4 w-4" aria-hidden="true" />
        <span className="hidden sm:inline">面板</span>
      </Button>

      <Input
        ref={fileInputRef}
        type="file"
        hidden
        accept={SUPPORTED_ACCEPT}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onUploadDoc(file);
        }}
      />
    </header>
  );
}
