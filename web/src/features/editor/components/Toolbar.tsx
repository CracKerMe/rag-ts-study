import type { Editor } from '@tiptap/core';
import { useMemo } from 'react';
import { buildCommandMap } from '@/features/editor/lib/editor-setup';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DropGroup, Dropdown } from '@/components/common/Dropdown';

function Icon({ children, className = 'h-[17px] w-[17px]' }: { children: React.ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`flex-none stroke-current ${className}`} fill="none" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

/** 普通命令按钮（非下拉） */
function ToolButton({
  active,
  tooltip,
  onClick,
  children,
  className = '',
}: {
  active?: boolean;
  tooltip: string;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      className={cn(
        'tb relative h-[30px] min-w-[30px] px-1.5 active:scale-[0.94]',
        active
          ? 'bg-ed-primary text-white shadow-[0_3px_9px_rgba(91,84,214,0.34)] hover:bg-ed-primary hover:text-white'
          : 'text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text',
        className,
      )}
      data-tooltip={tooltip}
      title={tooltip}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

const Sep = () => <span className="mx-[7px] h-[18px] w-px flex-none rounded-[1px] bg-ed-border-soft" />;

export function Toolbar({
  editor,
  onSetLink,
  onInsertImage,
  onAskAI,
}: {
  editor: Editor;
  onSetLink: () => void;
  onInsertImage: () => void;
  onAskAI: () => void;
}) {
  const cmd = useMemo(() => buildCommandMap(editor, { setLink: onSetLink, insertImage: onInsertImage }), [editor, onSetLink, onInsertImage]);
  const run = (name: string, ownsFocus = false): void => {
    cmd[name]?.();
    if (!ownsFocus) editor.commands.focus();
  };

  const is = (name: string, attrs?: Record<string, unknown>) => editor.isActive(name, attrs);
  const isAttrs = (attrs: Record<string, unknown>) => editor.isActive(attrs);
  const paragraphActive = is('paragraph');
  const h1 = is('heading', { level: 1 });
  const h2 = is('heading', { level: 2 });
  const h3 = is('heading', { level: 3 });
  const styleLabel = h1 ? '标题 1' : h2 ? '标题 2' : h3 ? '标题 3' : '正文';
  const styleGlyph = h1 ? 'H1' : h2 ? 'H2' : h3 ? 'H3' : '¶';
  const inTable = is('table');

  const alignActive = { left: isAttrs({ textAlign: 'left' }), center: isAttrs({ textAlign: 'center' }), right: isAttrs({ textAlign: 'right' }), justify: isAttrs({ textAlign: 'justify' }) };
  const alignIcon = alignActive.center ? (
    <Icon className="h-4 w-4"><path d="M21 6H3" /><path d="M17 12H7" /><path d="M19 18H5" /></Icon>
  ) : alignActive.right ? (
    <Icon className="h-4 w-4"><path d="M21 6H3" /><path d="M21 12H9" /><path d="M21 18H7" /></Icon>
  ) : alignActive.justify ? (
    <Icon className="h-4 w-4"><path d="M21 6H3" /><path d="M21 12H3" /><path d="M21 18H3" /></Icon>
  ) : (
    <Icon className="h-4 w-4"><path d="M21 6H3" /><path d="M15 12H3" /><path d="M17 18H3" /></Icon>
  );

  return (
    <DropGroup>
      <div className="toolbar relative z-[5] flex flex-none flex-wrap items-center gap-0.5 border-b border-ed-border bg-ed-panel-soft px-3 py-2 select-none">
        <div className="flex items-center gap-0.5">
          <ToolButton tooltip="撤销 ⌘Z" onClick={() => run('undo')}>
            <Icon><path d="M3 7v6h6" /><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" /></Icon>
          </ToolButton>
          <ToolButton tooltip="重做 ⇧⌘Z" onClick={() => run('redo')}>
            <Icon><path d="M21 7v6h-6" /><path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13" /></Icon>
          </ToolButton>
        </div>
        <Sep />

        <Dropdown
          tooltip={`段落样式：${styleLabel}`}
          label={<span className={`grid size-5 flex-none place-items-center rounded-[6px] text-[10px] font-extrabold ${styleGlyph === '¶' ? 'text-[13px]' : ''}`}>{styleGlyph}</span>}
          triggerClassName="px-1.5"
          items={[
            { key: 'paragraph', active: paragraphActive, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-[11px] font-extrabold text-ed-text-secondary">¶</span>正文</>, onSelect: () => run('paragraph') },
            { key: 'h1', active: h1, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-[11px] font-extrabold text-ed-text-secondary">H1</span>标题 1</>, onSelect: () => run('h1') },
            { key: 'h2', active: h2, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-[11px] font-extrabold text-ed-text-secondary">H2</span>标题 2</>, onSelect: () => run('h2') },
            { key: 'h3', active: h3, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-[11px] font-extrabold text-ed-text-secondary">H3</span>标题 3</>, onSelect: () => run('h3') },
          ]}
        />
        <Sep />

        <div className="flex items-center gap-0.5">
          <ToolButton tooltip="加粗 ⌘B" active={is('bold')} onClick={() => run('bold')}>
            <span className="text-[14px] font-extrabold leading-none">B</span>
          </ToolButton>
          <ToolButton tooltip="斜体 ⌘I" active={is('italic')} onClick={() => run('italic')}>
            <span className="font-serif text-[14px] italic leading-none">I</span>
          </ToolButton>
          <ToolButton tooltip="下划线 ⌘U" active={is('underline')} onClick={() => run('underline')}>
            <span className="text-[14px] font-bold leading-none underline underline-offset-2">U</span>
          </ToolButton>
        </div>

        <Dropdown
          tooltip="更多文字样式"
          label={<span className="line-through decoration-[1.5px]">A</span>}
          items={[
            { key: 'strike', active: is('strike'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-[11px] font-extrabold text-ed-text-secondary line-through">S</span>删除线</>, onSelect: () => run('strike') },
            { key: 'code', active: is('code'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk font-mono text-[9.5px] font-extrabold tracking-tight text-ed-text-secondary">&lt;/&gt;</span>行内代码</>, onSelect: () => run('code') },
            { key: 'clearFormat', content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M4 7V4h16v3" /><path d="M9 20h6" /><path d="M12 4v16" /></Icon></span>清除格式</>, onSelect: () => run('clearFormat') },
          ]}
        />
        <Sep />

        <Dropdown
          tooltip="列表与引用"
          label={<Icon className="h-4 w-4"><path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" /><path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" /></Icon>}
          items={[
            { key: 'bulletList', active: is('bulletList'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M8 6h13" /><path d="M8 12h13" /><path d="M8 18h13" /><path d="M3 6h.01" /><path d="M3 12h.01" /><path d="M3 18h.01" /></Icon></span>无序列表</>, onSelect: () => run('bulletList') },
            { key: 'orderedList', active: is('orderedList'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M10 6h11" /><path d="M10 12h11" /><path d="M10 18h11" /><path d="M4 6h1v4" /><path d="M4 10h2" /><path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" /></Icon></span>有序列表</>, onSelect: () => run('orderedList') },
            { key: 'blockquote', active: is('blockquote'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M10 11H6a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4" /><path d="M19 11h-4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4" /></Icon></span>引用</>, onSelect: () => run('blockquote') },
            { key: 'codeBlock', active: is('codeBlock'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="m10 10-2 2 2 2" /><path d="m14 14 2-2-2-2" /><rect width="18" height="18" x="3" y="3" rx="2" /></Icon></span>代码块</>, onSelect: () => run('codeBlock') },
          ]}
        />
        <Sep />

        <Dropdown tooltip="对齐方式" label={alignIcon} items={[
          { key: 'alignLeft', active: alignActive.left, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M21 6H3" /><path d="M15 12H3" /><path d="M17 18H3" /></Icon></span>左对齐</>, onSelect: () => run('alignLeft') },
          { key: 'alignCenter', active: alignActive.center, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M21 6H3" /><path d="M17 12H7" /><path d="M19 18H5" /></Icon></span>居中</>, onSelect: () => run('alignCenter') },
          { key: 'alignRight', active: alignActive.right, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M21 6H3" /><path d="M21 12H9" /><path d="M21 18H7" /></Icon></span>右对齐</>, onSelect: () => run('alignRight') },
          { key: 'alignJustify', active: alignActive.justify, content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M21 6H3" /><path d="M21 12H3" /><path d="M21 18H3" /></Icon></span>两端对齐</>, onSelect: () => run('alignJustify') },
        ]} />
        <Sep />

        <Dropdown tooltip="插入" label={<Icon className="h-4 w-4"><path d="M12 5v14" /><path d="M5 12h14" /></Icon>} items={[
          { key: 'link', active: is('link'), content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></Icon></span>链接</>, onSelect: () => run('link', true) },
          { key: 'image', content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><rect width="18" height="18" x="3" y="3" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" /></Icon></span>图片</>, onSelect: () => run('image', true) },
          { key: 'table', content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M12 3v18" /><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M3 9h18" /><path d="M3 15h18" /></Icon></span>表格</>, onSelect: () => run('table') },
          { key: 'horizontalRule', content: <><span className="grid size-5.5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary"><Icon className="h-3.5 w-3.5"><path d="M5 12h14" /></Icon></span>分割线</>, onSelect: () => run('horizontalRule') },
        ]} align="right" />

        {inTable && (
          <>
            <Sep />
            <Dropdown tooltip="表格编辑" label={<Icon className="h-4 w-4"><path d="M12 3v18" /><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M3 9h18" /><path d="M3 15h18" /></Icon>} items={[
              { key: 'addRowBefore', content: '在上方插入行', onSelect: () => run('addRowBefore') },
              { key: 'addRowAfter', content: '在下方插入行', onSelect: () => run('addRowAfter') },
              { key: 'addColumnBefore', content: '在左侧插入列', onSelect: () => run('addColumnBefore') },
              { key: 'addColumnAfter', content: '在右侧插入列', onSelect: () => run('addColumnAfter') },
              { key: 'deleteRow', danger: true, content: '删除选中行', onSelect: () => run('deleteRow') },
              { key: 'deleteColumn', danger: true, content: '删除选中列', onSelect: () => run('deleteColumn') },
              { key: 'deleteTable', danger: true, content: '删除表格', onSelect: () => run('deleteTable') },
            ]} />
          </>
        )}

        <span className="flex-1" />
        <Button
          type="button"
          className="ask-ai h-[30px] gap-1.5 rounded-full bg-[image:var(--ed-grad)] px-3.5 text-[12.5px] font-bold text-white shadow-[0_4px_12px_rgba(109,91,252,0.32)] transition-[transform,box-shadow,filter] hover:bg-[image:var(--ed-grad)] hover:shadow-[0_6px_16px_rgba(109,91,252,0.42)] hover:brightness-105 active:scale-[0.97]"
          onClick={onAskAI}
        >
          ✦ Ask AI <span className="rounded bg-white/20 px-1 text-[10.5px] font-bold opacity-85">⌘K</span>
        </Button>
      </div>
    </DropGroup>
  );
}
