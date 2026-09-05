import type { Editor } from '@tiptap/core';
import { memo, useMemo } from 'react';
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CodeIcon,
  CodeBlockIcon,
  ColumnsPlusLeftIcon,
  ColumnsPlusRightIcon,
  EraserIcon,
  FileTextIcon,
  ImageIcon,
  LinkSimpleIcon,
  ListBulletsIcon,
  ListChecksIcon,
  ListNumbersIcon,
  MinusIcon,
  PlusIcon,
  QuotesIcon,
  RowsPlusBottomIcon,
  RowsPlusTopIcon,
  PaintBucketIcon,
  SparkleIcon,
  TableIcon,
  TextAaIcon,
  TextAlignCenterIcon,
  TextAlignJustifyIcon,
  TextAlignLeftIcon,
  TextAlignRightIcon,
  TextBIcon,
  TextItalicIcon,
  TextStrikethroughIcon,
  TextSubscriptIcon,
  TextSuperscriptIcon,
  TextUnderlineIcon,
  TrashSimpleIcon,
} from '@phosphor-icons/react';
import { buildCommandMap } from '@/features/editor/lib/editor-setup';
import { fontLabel } from '@/features/editor/lib/fonts';
import type { PageSetup } from '@/features/editor/lib/page-setup';
import { FontPicker } from '@/components/common/FontPicker';
import { FontSizePicker } from '@/components/common/FontSizePicker';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ColorPicker, type ColorSwatch } from '@/components/common/ColorPicker';
import { DropGroup, Dropdown } from '@/components/common/Dropdown';

const TEXT_COLORS: ColorSwatch[] = [
  { label: '黑', value: '#16181f' },
  { label: '灰', value: '#6b7280' },
  { label: '红', value: '#e5484d' },
  { label: '橙', value: '#d97a3d' },
  { label: '琥珀', value: '#b7791f' },
  { label: '绿', value: '#17936b' },
  { label: '青', value: '#0f9b8e' },
  { label: '蓝', value: '#2f6fed' },
  { label: '靛', value: '#5b54d6' },
  { label: '紫', value: '#9b59d0' },
  { label: '粉', value: '#d6409f' },
  { label: '玫瑰', value: '#e0527a' },
];

const HIGHLIGHT_COLORS: ColorSwatch[] = [
  { label: '黄', value: '#fef3c7' },
  { label: '橙', value: '#fde3cf' },
  { label: '红', value: '#fbdcdc' },
  { label: '玫瑰', value: '#fbdce6' },
  { label: '紫', value: '#ece9fe' },
  { label: '靛', value: '#e3e4fb' },
  { label: '蓝', value: '#dbeafe' },
  { label: '青', value: '#d7f5f0' },
  { label: '绿', value: '#dcfce7' },
  { label: '灰绿', value: '#e3e8e3' },
  { label: '灰', value: '#eceef2' },
  { label: '米', value: '#f1e6d8' },
];

/** 普通命令按钮（非下拉）：图标统一走 Phosphor，和面板其余部分对齐，不再各画各的 SVG。 */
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
        'tb relative h-8 min-w-8 px-1.5 transition-transform duration-150 ease-out active:scale-[0.92]',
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

/** 分组容器：把一簇强相关的命令按钮收进同一张浅浮卡片里。
 * 光靠背景色阶（ed-panel-sunk vs ed-panel-soft）在部分主题下反差太弱，几乎看不出分组，
 * 因此额外叠一圈描边 + 极浅阴影，靠「卡片边界」而不是「色块深浅」来划清「这几个是一伙的」。 */
function ToolGroup({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex items-center gap-0.5 rounded-lg border border-ed-border/80 bg-ed-panel/80 p-[3px] shadow-ed-sm', className)}>
      {children}
    </div>
  );
}

const Sep = () => <span className="mx-1 h-5 w-px flex-none rounded-[1px] bg-ed-border-soft" />;

function ItemIcon({ children }: { children: React.ReactNode }) {
  return <span className="grid size-5 flex-none place-items-center rounded-md bg-ed-panel-sunk text-ed-text-secondary">{children}</span>;
}

/**
 * 工具栏。整栏有 40 多个按钮 + 25 次 editor.isActive() 查询，是编辑器里最贵的一次渲染，
 * 所以外面包了 memo：只有「选区/正文变了」（revision）或页面设置变了才重画，
 * 后台校对、AI 流式写入这类只改装饰的事务不会把它带着一起重渲染。
 */
function ToolbarImpl({
  editor,
  pageSetup,
  onSetLink,
  onInsertImage,
  onAskAI,
  onOpenPageSetup,
}: {
  editor: Editor;
  /** 只用来触发重渲染（按钮 active 态活在 ProseMirror 里，React 感知不到） */
  revision: number;
  pageSetup: PageSetup;
  onSetLink: () => void;
  onInsertImage: () => void;
  onAskAI: () => void;
  onOpenPageSetup: () => void;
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
  const AlignIcon = alignActive.center ? TextAlignCenterIcon : alignActive.right ? TextAlignRightIcon : alignActive.justify ? TextAlignJustifyIcon : TextAlignLeftIcon;

  const activeFont = (editor.getAttributes('textStyle').fontFamily as string | undefined) ?? null;
  const activeFontSize = (editor.getAttributes('textStyle').fontSize as string | undefined) ?? null;
  // 没显式设字号时，显示的是「页面设置里这一级别的字号」，而不是一个写死的 16
  const inheritedStyle = h1
    ? pageSetup.typography.headings.h1
    : h2
      ? pageSetup.typography.headings.h2
      : h3
        ? pageSetup.typography.headings.h3
        : pageSetup.typography.body;
  const activeColor = (editor.getAttributes('textStyle').color as string | undefined) ?? null;
  const activeHighlight = (editor.getAttributes('highlight').color as string | undefined) ?? null;

  function pickFont(value: string | null): void {
    if (value) editor.chain().focus().setFontFamily(value).run();
    else editor.chain().focus().unsetFontFamily().run();
  }
  function pickFontSize(value: string | null): void {
    if (value) editor.chain().focus().setFontSize(value).run();
    else editor.chain().focus().unsetFontSize().run();
  }
  function pickColor(value: string): void {
    editor.chain().focus().setColor(value).run();
  }
  function clearColor(): void {
    editor.chain().focus().unsetColor().run();
  }
  function pickHighlight(value: string): void {
    editor.chain().focus().setHighlight({ color: value }).run();
  }
  function clearHighlight(): void {
    editor.chain().focus().unsetHighlight().run();
  }

  return (
    <DropGroup>
      <div className="toolbar relative z-[5] flex flex-none flex-wrap items-center gap-1 border-b border-ed-border bg-ed-panel-soft px-3 py-2.5 select-none">
        <ToolGroup>
          <ToolButton tooltip="撤销 ⌘Z" onClick={() => run('undo')}>
            <ArrowCounterClockwiseIcon className="size-4" />
          </ToolButton>
          <ToolButton tooltip="重做 ⇧⌘Z" onClick={() => run('redo')}>
            <ArrowClockwiseIcon className="size-4" />
          </ToolButton>
        </ToolGroup>
        <Sep />

        <ToolGroup>
          <Dropdown
            tooltip={`段落样式：${styleLabel}`}
            label={<span className={`grid size-5 flex-none place-items-center rounded-md text-[11px] font-extrabold leading-none ${styleGlyph === '¶' ? 'text-[13px]' : ''}`}>{styleGlyph}</span>}
            triggerClassName="px-1.5 !bg-transparent hover:!bg-ed-panel"
            triggerActive={h1 || h2 || h3}
            items={[
              { key: 'paragraph', active: paragraphActive, content: <><ItemIcon><span className="text-[11px] font-extrabold">¶</span></ItemIcon>正文</>, onSelect: () => run('paragraph') },
              { key: 'h1', active: h1, content: <><ItemIcon><span className="text-[10px] font-extrabold">H1</span></ItemIcon>标题 1</>, onSelect: () => run('h1') },
              { key: 'h2', active: h2, content: <><ItemIcon><span className="text-[10px] font-extrabold">H2</span></ItemIcon>标题 2</>, onSelect: () => run('h2') },
              { key: 'h3', active: h3, content: <><ItemIcon><span className="text-[10px] font-extrabold">H3</span></ItemIcon>标题 3</>, onSelect: () => run('h3') },
            ]}
          />
          <FontPicker
            value={activeFont}
            onChange={pickFont}
            tooltip={`字体：${fontLabel(activeFont)}`}
            trigger={
              <span className="flex items-center gap-1">
                <TextAaIcon className="size-4" />
                <span className="hidden max-w-[76px] truncate text-[12.5px] font-semibold lg:inline">{fontLabel(activeFont)}</span>
              </span>
            }
          />
          <FontSizePicker value={activeFontSize} fallbackPt={inheritedStyle.fontSizePt} onChange={pickFontSize} />
        </ToolGroup>
        <Sep />

        <ToolGroup>
          <ToolButton tooltip="加粗 ⌘B" active={is('bold')} onClick={() => run('bold')}>
            <TextBIcon className="size-4" weight="bold" />
          </ToolButton>
          <ToolButton tooltip="斜体 ⌘I" active={is('italic')} onClick={() => run('italic')}>
            <TextItalicIcon className="size-4" weight="bold" />
          </ToolButton>
          <ToolButton tooltip="下划线 ⌘U" active={is('underline')} onClick={() => run('underline')}>
            <TextUnderlineIcon className="size-4" weight="bold" />
          </ToolButton>
          <ColorPicker
            tooltip="字体颜色"
            icon={<TextAaIcon className="size-4" />}
            swatches={TEXT_COLORS}
            activeColor={activeColor}
            onPick={pickColor}
            onClear={clearColor}
            clearLabel="默认颜色"
            underlineColor={activeColor}
          />
          <ColorPicker
            tooltip="背景颜色"
            icon={<PaintBucketIcon className="size-4" />}
            swatches={HIGHLIGHT_COLORS}
            activeColor={activeHighlight}
            onPick={pickHighlight}
            onClear={clearHighlight}
            clearLabel="清除背景色"
            underlineColor={activeHighlight}
          />
          <Dropdown
            tooltip="更多文字样式"
            label={<TextStrikethroughIcon className="size-4" />}
            triggerClassName="px-1.5 !bg-transparent hover:!bg-ed-panel"
            items={[
              { key: 'strike', active: is('strike'), content: <><ItemIcon><TextStrikethroughIcon className="size-3.5" /></ItemIcon>删除线</>, onSelect: () => run('strike') },
              { key: 'code', active: is('code'), content: <><ItemIcon><CodeIcon className="size-3.5" /></ItemIcon>行内代码</>, onSelect: () => run('code') },
              { key: 'subscript', active: is('subscript'), content: <><ItemIcon><TextSubscriptIcon className="size-3.5" /></ItemIcon>下标</>, onSelect: () => run('subscript') },
              { key: 'superscript', active: is('superscript'), content: <><ItemIcon><TextSuperscriptIcon className="size-3.5" /></ItemIcon>上标</>, onSelect: () => run('superscript') },
              { key: 'clearFormat', content: <><ItemIcon><EraserIcon className="size-3.5" /></ItemIcon>清除格式</>, onSelect: () => run('clearFormat') },
            ]}
          />
        </ToolGroup>
        <Sep />

        <ToolGroup>
          <Dropdown
            tooltip="列表与引用"
            label={<ListBulletsIcon className="size-4" />}
            triggerClassName="px-1.5 !bg-transparent hover:!bg-ed-panel"
            items={[
              { key: 'bulletList', active: is('bulletList'), content: <><ItemIcon><ListBulletsIcon className="size-3.5" /></ItemIcon>无序列表</>, onSelect: () => run('bulletList') },
              { key: 'orderedList', active: is('orderedList'), content: <><ItemIcon><ListNumbersIcon className="size-3.5" /></ItemIcon>有序列表</>, onSelect: () => run('orderedList') },
              { key: 'taskList', active: is('taskList'), content: <><ItemIcon><ListChecksIcon className="size-3.5" /></ItemIcon>任务清单</>, onSelect: () => run('taskList') },
              { key: 'blockquote', active: is('blockquote'), content: <><ItemIcon><QuotesIcon className="size-3.5" /></ItemIcon>引用</>, onSelect: () => run('blockquote') },
              { key: 'codeBlock', active: is('codeBlock'), content: <><ItemIcon><CodeBlockIcon className="size-3.5" /></ItemIcon>代码块</>, onSelect: () => run('codeBlock') },
            ]}
          />
          <Dropdown
            tooltip="对齐方式"
            label={<AlignIcon className="size-4" />}
            triggerClassName="px-1.5 !bg-transparent hover:!bg-ed-panel"
            items={[
              { key: 'alignLeft', active: alignActive.left, content: <><ItemIcon><TextAlignLeftIcon className="size-3.5" /></ItemIcon>左对齐</>, onSelect: () => run('alignLeft') },
              { key: 'alignCenter', active: alignActive.center, content: <><ItemIcon><TextAlignCenterIcon className="size-3.5" /></ItemIcon>居中</>, onSelect: () => run('alignCenter') },
              { key: 'alignRight', active: alignActive.right, content: <><ItemIcon><TextAlignRightIcon className="size-3.5" /></ItemIcon>右对齐</>, onSelect: () => run('alignRight') },
              { key: 'alignJustify', active: alignActive.justify, content: <><ItemIcon><TextAlignJustifyIcon className="size-3.5" /></ItemIcon>两端对齐</>, onSelect: () => run('alignJustify') },
            ]}
          />
        </ToolGroup>
        <Sep />

        <ToolGroup>
          <Dropdown
            tooltip="插入"
            label={<PlusIcon className="size-4" />}
            triggerClassName="px-1.5 !bg-transparent hover:!bg-ed-panel"
            items={[
              { key: 'link', active: is('link'), content: <><ItemIcon><LinkSimpleIcon className="size-3.5" /></ItemIcon>链接 <span className="ml-auto pl-3 text-[11px] text-ed-text-secondary">⌘K</span></>, onSelect: () => run('link', true) },
              { key: 'image', content: <><ItemIcon><ImageIcon className="size-3.5" /></ItemIcon>图片</>, onSelect: () => run('image', true) },
              { key: 'table', content: <><ItemIcon><TableIcon className="size-3.5" /></ItemIcon>表格</>, onSelect: () => run('table') },
              { key: 'horizontalRule', content: <><ItemIcon><MinusIcon className="size-3.5" /></ItemIcon>分割线</>, onSelect: () => run('horizontalRule') },
            ]}
          />
          {inTable && (
            <Dropdown
              tooltip="表格编辑"
              label={<TableIcon className="size-4" />}
              triggerClassName="px-1.5 !bg-transparent hover:!bg-ed-panel"
              items={[
                { key: 'addRowBefore', content: <><ItemIcon><RowsPlusTopIcon className="size-3.5" /></ItemIcon>在上方插入行</>, onSelect: () => run('addRowBefore') },
                { key: 'addRowAfter', content: <><ItemIcon><RowsPlusBottomIcon className="size-3.5" /></ItemIcon>在下方插入行</>, onSelect: () => run('addRowAfter') },
                { key: 'addColumnBefore', content: <><ItemIcon><ColumnsPlusLeftIcon className="size-3.5" /></ItemIcon>在左侧插入列</>, onSelect: () => run('addColumnBefore') },
                { key: 'addColumnAfter', content: <><ItemIcon><ColumnsPlusRightIcon className="size-3.5" /></ItemIcon>在右侧插入列</>, onSelect: () => run('addColumnAfter') },
                { key: 'deleteRow', danger: true, content: <><ItemIcon><TrashSimpleIcon className="size-3.5" /></ItemIcon>删除选中行</>, onSelect: () => run('deleteRow') },
                { key: 'deleteColumn', danger: true, content: <><ItemIcon><TrashSimpleIcon className="size-3.5" /></ItemIcon>删除选中列</>, onSelect: () => run('deleteColumn') },
                { key: 'deleteTable', danger: true, content: <><ItemIcon><TrashSimpleIcon className="size-3.5" /></ItemIcon>删除表格</>, onSelect: () => run('deleteTable') },
              ]}
            />
          )}
        </ToolGroup>

        <Sep />
        <ToolGroup>
          <ToolButton tooltip="页面设置：纸张 / 页边距 / 版式 / 标题与正文样式" onClick={onOpenPageSetup}>
            <FileTextIcon className="size-4" />
          </ToolButton>
        </ToolGroup>

        <span className="flex-1" />
        <Button
          type="button"
          className="ask-ai h-10 gap-1.5 rounded-full bg-[image:var(--ed-grad)] px-3.5 font-bold text-white shadow-[0_4px_12px_rgba(109,91,252,0.32)] transition-[transform,box-shadow,filter] hover:bg-[image:var(--ed-grad)] hover:shadow-[0_6px_16px_rgba(109,91,252,0.42)] hover:brightness-105 active:scale-[0.97]"
          onClick={onAskAI}
        >
          <SparkleIcon className="h-3.5 w-3.5" weight="fill" /> Ask AI <kbd className="rounded bg-white/20 px-1 py-px font-sans text-[10.5px] font-bold opacity-85">⌘⇧K</kbd>
        </Button>
      </div>
    </DropGroup>
  );
}

export const Toolbar = memo(ToolbarImpl);
