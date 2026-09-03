import { useEffect, useState } from 'react';
import {
  ExportIcon,
  FileDocIcon,
  FileHtmlIcon,
  FileMdIcon,
  FilePdfIcon,
  FileTextIcon,
} from '@phosphor-icons/react';

import type { ExportFormat } from '@/features/editor/hooks/useDocIo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import type { ProvenanceSummary } from '@/features/editor/extensions/citation';

/**
 * 各格式的差别只有「保真到什么程度」这一条，所以选项里写清楚各自保得住什么：
 * 光看后缀名（.docx / .html / .md）看不出来页眉页脚、字体、排版会不会跟着走。
 */
const FORMATS: {
  key: ExportFormat;
  ext: string;
  label: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  {
    key: 'docx',
    ext: 'docx',
    label: 'Word 文档',
    hint: '每页重复页眉页脚，页码是真实页码；Word / WPS 里可继续编辑',
    icon: FileDocIcon,
  },
  {
    key: 'pdf',
    ext: 'pdf',
    label: 'PDF',
    hint: '走浏览器打印，在弹出的对话框里选「另存为 PDF」；纸张与页边距用当前页面设置',
    icon: FilePdfIcon,
  },
  {
    key: 'html',
    ext: 'html',
    label: '网页 HTML',
    hint: '自带整套页面设置与字体，打开就是一张纸，直接打印也保持版式',
    icon: FileHtmlIcon,
  },
  {
    key: 'md',
    ext: 'md',
    label: 'Markdown',
    hint: '只保留标题、列表、强调等结构，适合二次编辑或进版本库',
    icon: FileMdIcon,
  },
  {
    key: 'txt',
    ext: 'txt',
    label: '纯文本',
    hint: '只留文字与段落换行，样式、图片、排版一概不带',
    icon: FileTextIcon,
  },
];

/** 去掉已有后缀，作为文件名输入框的初值——后缀由所选格式决定，不该让用户手打 */
function stripExt(title: string): string {
  return title.replace(/\.[a-z0-9]+$/i, '').trim();
}

/**
 * 导出弹窗：原先「导出为 Word / HTML / Markdown / 打印」四个菜单项合并到这里，
 * 一处选格式、一处改文件名，各格式保真度的差别也当场看得见。
 */
export function ExportDialog({
  open,
  docTitle,
  onClose,
  onExport,
  provenance,
}: {
  open: boolean;
  /** 当前文档名：文件名默认跟着它走 */
  docTitle: string;
  onClose: () => void;
  onExport: (format: ExportFormat, name: string) => Promise<void>;
  /** 这份文档的引用溯源概览；缺省表示当前上下文算不出来（例如编辑器还没就绪） */
  provenance?: ProvenanceSummary | null;
}) {
  const [format, setFormat] = useState<ExportFormat>('docx');
  const [name, setName] = useState(() => stripExt(docTitle));
  const [busy, setBusy] = useState(false);

  // 每次打开都按当下的文档名重置：上次改过的名字留到下次，只会导出成上一份文档的名字
  useEffect(() => {
    if (open) {
      setName(stripExt(docTitle));
      setBusy(false);
    }
  }, [open, docTitle]);

  const active = FORMATS.find((f) => f.key === format)!;
  const filename = `${name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'document'}.${active.ext}`;

  async function submit(): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      await onExport(format, name);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="w-[min(560px,95vw)] max-w-[min(560px,95vw)] gap-0 overflow-hidden rounded-xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg sm:max-w-[min(560px,95vw)]">
        <DialogHeader className="flex-row items-center justify-between border-b border-ed-border px-4 py-3.5">
          <DialogTitle className="flex items-center gap-2 text-[14px] font-bold text-ed-text">
            <ExportIcon className="size-4 text-ed-primary" />
            导出文档
          </DialogTitle>
        </DialogHeader>

        <div className="ed-scroll flex max-h-[64vh] flex-col gap-3 overflow-y-auto p-4">
          {/* 溯源说明：引用绑定的直接副产品。文档要交出去之前，"这里面有多少话是有出处的、
              出处是哪几份"往往是对方第一个问的问题，而这份答案本来就躺在角标里。 */}
          {provenance && provenance.citedChars > 0 && (
            <div className="rounded-lg border border-ed-border bg-ed-panel-soft px-3 py-2.5 text-[11.5px] leading-[1.6] text-ed-text-secondary">
              <div className="mb-1 font-bold text-ed-text">
                本文约 {Math.round(provenance.ratio * 100)}% 的内容标注了知识库依据
              </div>
              <div className="text-ed-text-faint">
                共 {provenance.sources.length} 份来源：
                {provenance.sources.slice(0, 4).map((src) => src.filename || '未命名来源').join('、')}
                {provenance.sources.length > 4 && ` 等 ${provenance.sources.length} 份`}
              </div>
              <div className="mt-1 text-[11px] text-ed-text-faint">
                这个比例统计的是<b>有出处的内容</b>，不是「AI 写了多少」——没有检索依据的改动与你自己写的都不计入。
              </div>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            {FORMATS.map((f) => {
              const Icon = f.icon;
              const selected = f.key === format;
              return (
                <button
                  key={f.key}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setFormat(f.key)}
                  className={cn(
                    'flex items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
                    selected
                      ? 'border-ed-primary bg-ed-primary-tint'
                      : 'border-ed-border bg-ed-panel-soft hover:border-ed-border-strong hover:bg-ed-panel',
                  )}
                >
                  <span
                    className={cn(
                      'grid size-8 flex-none place-items-center rounded-md',
                      selected ? 'bg-ed-primary text-white' : 'bg-ed-primary-tint text-ed-primary',
                    )}
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold text-ed-text">
                      {f.label}
                      <span className="ml-1.5 font-mono text-[11px] font-normal text-ed-text-faint">.{f.ext}</span>
                    </span>
                    <span className="block text-[11.5px] leading-[1.5] text-ed-text-faint">{f.hint}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <label className="flex flex-col gap-1">
            <span className="text-[11.5px] font-semibold text-ed-text-secondary">文件名</span>
            <span className="relative flex items-center">
              <Input
                className="h-8 pr-16"
                value={name}
                placeholder="document"
                disabled={format === 'pdf'}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submit();
                }}
              />
              <span className="pointer-events-none absolute right-2.5 font-mono text-[11px] text-ed-text-faint">.{active.ext}</span>
            </span>
            <span className="text-[10.5px] text-ed-text-faint">
              {format === 'pdf' ? 'PDF 的文件名在浏览器的打印对话框里填' : `将保存为 ${filename}`}
            </span>
          </label>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-ed-border px-4 py-3">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button type="button" size="sm" disabled={busy} onClick={() => void submit()}>
            {busy ? '导出中…' : format === 'pdf' ? '打开打印' : '导出'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
