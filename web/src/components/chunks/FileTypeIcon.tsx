import type { Icon } from '@phosphor-icons/react';
import { FileCsvIcon, FileDocIcon, FileMdIcon, FilePdfIcon, FileTextIcon, FileTxtIcon } from '@phosphor-icons/react';
import { sourceExt } from '@/lib/sourceLabel';

const EXT_ICON: Record<string, Icon> = {
  pdf: FilePdfIcon,
  docx: FileDocIcon,
  doc: FileDocIcon,
  md: FileMdIcon,
  markdown: FileMdIcon,
  csv: FileCsvIcon,
  txt: FileTxtIcon,
};

/** 按文件扩展名挑选对应的 Phosphor 图标，未知类型回退到通用文档图标 */
export function FileTypeIcon({ filename, className }: { filename: string; className?: string }) {
  const IconComp = EXT_ICON[sourceExt(filename)] ?? FileTextIcon;
  return <IconComp weight="fill" className={className} />;
}
