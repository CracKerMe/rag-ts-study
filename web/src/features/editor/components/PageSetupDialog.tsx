import { useState } from 'react';
import {
  ArrowsHorizontalIcon,
  ArrowUUpLeftIcon,
  FileTextIcon,
  PaletteIcon,
  TextAlignCenterIcon,
  TextAlignJustifyIcon,
  TextAlignLeftIcon,
  TextAlignRightIcon,
} from '@phosphor-icons/react';

import {
  CN_FONT_SIZES,
  MARGIN_PRESETS,
  PAPERS,
  STYLE_PRESETS,
  cnSizeLabel,
  estimateLinesPerPage,
  resolvePage,
  type BlockStyle,
  type HeadingLevel,
  type PageSetup,
  type PaperKey,
} from '@/features/editor/lib/page-setup';
import {
  RUNNING_FIELDS,
  RUNNING_SLOTS,
  renderRunningText,
  type RunningBox,
  type RunningContext,
} from '@/features/editor/lib/running-head';
import { FontPicker } from '@/components/common/FontPicker';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';

/* ---------------- 表单原子：统一「标签在左、控件在右」的紧凑排布 ---------------- */

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-[11.5px] font-semibold text-ed-text-secondary">{label}</span>
      {children}
      {hint && <span className="text-[10.5px] text-ed-text-faint">{hint}</span>}
    </label>
  );
}

function Num({
  value,
  onChange,
  step = 1,
  min,
  max,
  unit,
}: {
  value: number;
  onChange: (n: number) => void;
  step?: number;
  min?: number;
  max?: number;
  unit?: string;
}) {
  return (
    <span className="relative flex items-center">
      <Input
        type="number"
        className="h-8 pr-9"
        value={Number.isFinite(value) ? value : 0}
        step={step}
        min={min}
        max={max}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isNaN(n)) return;
          onChange(min !== undefined && n < min ? min : max !== undefined && n > max ? max : n);
        }}
      />
      {unit && <span className="pointer-events-none absolute right-2.5 text-[10.5px] text-ed-text-faint">{unit}</span>}
    </span>
  );
}

function Sel<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
}) {
  return (
    <select
      className="h-8 w-full rounded-lg border border-ed-border bg-ed-panel px-2 text-[12.5px] text-ed-text outline-none transition-colors focus-visible:border-ed-primary"
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

function Seg<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: React.ReactNode; title?: string }[];
}) {
  return (
    <div className="flex items-center gap-0.5 rounded-lg border border-ed-border bg-ed-panel-sunk p-[3px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex h-6 flex-1 items-center justify-center gap-1 rounded-md px-2 text-[11.5px] font-semibold transition-colors',
            value === o.value ? 'bg-ed-primary text-white shadow-[0_2px_6px_rgba(91,84,214,0.28)]' : 'text-ed-text-secondary hover:bg-ed-panel',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center justify-between gap-3 rounded-lg border border-ed-border bg-ed-panel-soft px-2.5 py-2">
      <span className="min-w-0">
        <span className="block text-[12px] font-semibold text-ed-text">{label}</span>
        {hint && <span className="block text-[10.5px] text-ed-text-faint">{hint}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

function Section({ title, children, cols = 3 }: { title: string; children: React.ReactNode; cols?: number }) {
  return (
    <section className="flex flex-col gap-2">
      <h4 className="text-[11px] font-bold tracking-wide text-ed-text-faint uppercase">{title}</h4>
        <div
        className={cn(
          'grid gap-2.5',
          cols === 1 ? 'grid-cols-1' : cols === 2 ? 'grid-cols-2' : cols === 4 ? 'grid-cols-4' : 'grid-cols-3',
        )}
      >
        {children}
      </div>
    </section>
  );
}

const ALIGN_OPTIONS = [
  { value: 'left' as const, label: <TextAlignLeftIcon className="size-3.5" />, title: '左对齐' },
  { value: 'center' as const, label: <TextAlignCenterIcon className="size-3.5" />, title: '居中' },
  { value: 'right' as const, label: <TextAlignRightIcon className="size-3.5" />, title: '右对齐' },
  { value: 'justify' as const, label: <TextAlignJustifyIcon className="size-3.5" />, title: '两端对齐' },
];

const SIZE_OPTIONS = CN_FONT_SIZES.map((s) => ({ value: String(s.pt), label: `${s.label}（${s.pt}pt）` }));

/* ---------------- 段落样式编辑器：正文与 H1/H2/H3 复用同一张表单 ---------------- */

function BlockStyleForm({
  style,
  onChange,
  showBreaks,
}: {
  style: BlockStyle;
  onChange: (patch: Partial<BlockStyle>) => void;
  showBreaks: boolean;
}) {
  const sizeMatched = SIZE_OPTIONS.some((o) => Number(o.value) === style.fontSizePt);
  return (
    <div className="flex flex-col gap-3.5">
      <Section title="字体">
        <Field label="字体" hint="留空即跟随文档默认字体">
          <FontPicker
            variant="field"
            value={style.fontFamily || null}
            onChange={(stack) => onChange({ fontFamily: stack ?? '' })}
            clearLabel="跟随文档默认"
          />
        </Field>
        <Field label="字号" hint={cnSizeLabel(style.fontSizePt) ?? '自定义磅值'}>
          <div className="flex gap-1.5">
            <Sel
              value={sizeMatched ? String(style.fontSizePt) : ''}
              onChange={(v) => v && onChange({ fontSizePt: Number(v) })}
              options={sizeMatched ? SIZE_OPTIONS : [{ value: '', label: '自定义' }, ...SIZE_OPTIONS]}
            />
            <div className="w-20 flex-none">
              <Num value={style.fontSizePt} onChange={(n) => onChange({ fontSizePt: n })} step={0.5} min={5} max={72} unit="pt" />
            </div>
          </div>
        </Field>
        <Field label="字体颜色" hint="留空则跟随主题">
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              className="h-8 w-10 flex-none cursor-pointer rounded-lg border border-ed-border bg-ed-panel p-1"
              value={style.color || '#16181f'}
              onChange={(e) => onChange({ color: e.target.value })}
            />
            <Input className="h-8" value={style.color} placeholder="继承" onChange={(e) => onChange({ color: e.target.value })} />
          </div>
        </Field>
      </Section>

      <Section title="字形与对齐">
        <Field label="字形">
          <div className="flex items-center gap-0.5 rounded-lg border border-ed-border bg-ed-panel-sunk p-[3px]">
            {([
              ['bold', 'B', '加粗'],
              ['italic', 'I', '斜体'],
              ['underline', 'U', '下划线'],
            ] as const).map(([key, glyph, title]) => (
              <button
                key={key}
                type="button"
                title={title}
                aria-pressed={style[key]}
                onClick={() => onChange({ [key]: !style[key] } as Partial<BlockStyle>)}
                className={cn(
                  'h-6 flex-1 rounded-md text-[12px] font-bold transition-colors',
                  key === 'italic' && 'italic',
                  key === 'underline' && 'underline',
                  style[key] ? 'bg-ed-primary text-white' : 'text-ed-text-secondary hover:bg-ed-panel',
                )}
              >
                {glyph}
              </button>
            ))}
          </div>
        </Field>
        <Field label="对齐方式">
          <Seg value={style.align} onChange={(v) => onChange({ align: v })} options={ALIGN_OPTIONS} />
        </Field>
        <Field label="字间距" hint="以 em 为单位，0 为默认">
          <Num value={style.letterSpacingEm} onChange={(n) => onChange({ letterSpacingEm: n })} step={0.01} min={-0.2} max={1} unit="em" />
        </Field>
      </Section>

      <Section title="间距与缩进">
        <Field label="行距" hint="倍数，如 1.5 / 1.75">
          <Num value={style.lineHeight} onChange={(n) => onChange({ lineHeight: n })} step={0.05} min={0.8} max={4} unit="×" />
        </Field>
        <Field label="段前间距">
          <Num value={style.spaceBeforePt} onChange={(n) => onChange({ spaceBeforePt: n })} step={1} min={0} max={120} unit="pt" />
        </Field>
        <Field label="段后间距">
          <Num value={style.spaceAfterPt} onChange={(n) => onChange({ spaceAfterPt: n })} step={1} min={0} max={120} unit="pt" />
        </Field>
        <Field label="首行缩进" hint="负值即悬挂缩进">
          <Num value={style.firstLineIndentChars} onChange={(n) => onChange({ firstLineIndentChars: n })} step={0.5} min={-8} max={8} unit="字符" />
        </Field>
        <Field label="左缩进">
          <Num value={style.indentLeftChars} onChange={(n) => onChange({ indentLeftChars: n })} step={0.5} min={0} max={20} unit="字符" />
        </Field>
        <Field label="右缩进">
          <Num value={style.indentRightChars} onChange={(n) => onChange({ indentRightChars: n })} step={0.5} min={0} max={20} unit="字符" />
        </Field>
      </Section>

      {showBreaks && (
        <Section title="分页（打印 / 导出生效）" cols={2}>
          <Toggle label="与下段同页" hint="标题不会被留在页尾" checked={style.keepWithNext} onChange={(v) => onChange({ keepWithNext: v })} />
          <Toggle label="段前分页" hint="每次出现都另起一页" checked={style.pageBreakBefore} onChange={(v) => onChange({ pageBreakBefore: v })} />
        </Section>
      )}
    </div>
  );
}

/* ---------------- 页眉 / 页脚 ---------------- */

const SLOT_PLACEHOLDER: Record<'header' | 'footer', Record<string, string>> = {
  header: { left: '例如：{project}', center: '例如：{title}', right: '例如：{date}' },
  footer: { left: '例如：内部资料，请勿外传', center: '', right: '例如：第 {page} 页 / 共 {pages} 页' },
};

/**
 * 一条页眉或页脚的编辑器：三格文本 + 字段变量 + 字号/颜色/分隔线。
 *
 * 三格而不是「一段文字 + 对齐方式」，是因为「项目名 … 文档名 … 日期」这种最常见的排法
 * 用后者根本排不出来；字段变量则让页眉不必手抄文档名，改名之后自己跟着变。
 * 表单正下方直接给一条实时预览——页眉是少数「填的时候看不见效果」的设置，
 * 而它又恰好长在纸张最顶端，填错了要滚很远才发现。
 */
function RunningForm({
  kind,
  box,
  preview,
  onChange,
}: {
  kind: 'header' | 'footer';
  box: RunningBox;
  preview: RunningContext;
  onChange: (patch: Partial<RunningBox>) => void;
}) {
  const [focused, setFocused] = useState<'left' | 'center' | 'right'>('left');
  const title = kind === 'header' ? '页眉' : '页脚';

  /** 插入字段：落到最后一个获得焦点的格子里，省得用户先点框再点字段 */
  const insert = (token: string): void => onChange({ [focused]: `${box[focused]}${token}` } as Partial<RunningBox>);

  return (
    <Section title={title} cols={1}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Toggle label={`启用${title}`} checked={box.enabled} onChange={(v) => onChange({ enabled: v })} />
          <Toggle label="分隔线" checked={box.rule} onChange={(v) => onChange({ rule: v })} />
          <label className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ed-text-secondary">
            字号
            <div className="w-24">
              <Num value={box.fontSizePt} onChange={(n) => onChange({ fontSizePt: n })} step={0.5} min={5} max={24} unit="pt" />
            </div>
          </label>
          <label className="flex items-center gap-1.5 text-[11.5px] font-semibold text-ed-text-secondary">
            颜色
            <input
              type="color"
              className="h-7 w-9 cursor-pointer rounded border border-ed-border bg-ed-panel p-0.5"
              value={box.color || '#8a8f9c'}
              onChange={(e) => onChange({ color: e.target.value })}
            />
            <Button type="button" variant="outline" size="xs" onClick={() => onChange({ color: '' })}>
              跟随主题
            </Button>
          </label>
        </div>

        <div className="grid grid-cols-3 gap-2">
          {RUNNING_SLOTS.map((slot) => (
            <Field key={slot.key} label={slot.label}>
              <Input
                className="h-8"
                value={box[slot.key]}
                placeholder={SLOT_PLACEHOLDER[kind][slot.key]}
                onFocus={() => setFocused(slot.key)}
                onChange={(e) => onChange({ [slot.key]: e.target.value } as Partial<RunningBox>)}
              />
            </Field>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-ed-text-faint">插入字段（写进「{RUNNING_SLOTS.find((s) => s.key === focused)?.label}」格）：</span>
          {RUNNING_FIELDS.map((f) => (
            <button
              key={f.token}
              type="button"
              title={`${f.token} — ${f.hint}`}
              onClick={() => insert(f.token)}
              className="rounded-md border border-ed-border bg-ed-panel-soft px-2 py-0.5 text-[11px] font-semibold text-ed-text-secondary transition-colors hover:border-ed-primary hover:text-ed-primary"
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="rounded-lg border border-dashed border-ed-border bg-ed-panel-sunk px-3 py-2">
          <div className="mb-1 text-[10.5px] text-ed-text-faint">预览</div>
          <div
            className="grid grid-cols-3 items-baseline gap-x-3"
            style={{ fontSize: `${box.fontSizePt}pt`, color: box.color || 'var(--color-ed-text-faint)' }}
          >
            {RUNNING_SLOTS.map((slot, i) => (
              <span key={slot.key} className={cn('min-w-0 truncate', ['text-left', 'text-center', 'text-right'][i])}>
                {renderRunningText(box[slot.key], preview)}
              </span>
            ))}
          </div>
        </div>
      </div>
    </Section>
  );
}

/* ---------------- 纸张缩略预览 ---------------- */

function PagePreview({ setup }: { setup: PageSetup }) {
  const r = resolvePage(setup.page);
  const scale = 132 / Math.max(r.widthMm, r.heightMm);
  const w = r.widthMm * scale;
  const h = r.heightMm * scale;
  return (
    <div className="flex flex-col items-center gap-1.5">
      <div
        className="relative rounded-[2px] border border-ed-border bg-white shadow-[0_4px_14px_rgba(24,30,60,0.14)]"
        style={{ width: `${w}px`, height: `${h}px`, background: setup.page.paperColor || undefined }}
      >
        {/* 页眉/页脚位置线：这两个值改的是「距纸张边界多少」，画在纸上才看得出它们在页边距里的位置 */}
        {setup.layout.header.enabled && (
          <div className="absolute inset-x-0 border-t border-dotted border-ed-accent" style={{ top: `${setup.page.headerMm * scale}px` }} />
        )}
        {setup.layout.footer.enabled && (
          <div className="absolute inset-x-0 border-t border-dotted border-ed-accent" style={{ bottom: `${setup.page.footerMm * scale}px` }} />
        )}
        <div
          className="absolute border border-dashed border-ed-primary/45 bg-ed-primary/6"
          style={{
            top: `${r.margins.top * scale}px`,
            right: `${r.margins.right * scale}px`,
            bottom: `${r.margins.bottom * scale}px`,
            left: `${r.margins.left * scale}px`,
          }}
        >
          {setup.layout.columns > 1 && (
            <div className="flex h-full w-full" style={{ gap: `${setup.layout.columnGapMm * scale}px` }}>
              {Array.from({ length: setup.layout.columns }, (_, i) => (
                <div key={i} className="h-full flex-1 bg-ed-primary/10" />
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="text-center text-[10.5px] leading-4 text-ed-text-faint">
        版心 {r.contentWidthMm.toFixed(1)} × {r.contentHeightMm.toFixed(1)} mm
        <br />
        约 {estimateLinesPerPage(setup)} 行 / 页
      </div>
    </div>
  );
}

/* ---------------- 主对话框 ---------------- */

export function PageSetupDialog({
  open,
  setup,
  runningContext,
  onChange,
  onReset,
  onClose,
}: {
  open: boolean;
  setup: PageSetup;
  /** 页眉页脚预览要用真实的文档名 / 项目名 / 页数，填的时候就能看出字段展开成什么 */
  runningContext: RunningContext;
  onChange: (next: PageSetup) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const [level, setLevel] = useState<HeadingLevel>('h1');
  const previewContext = runningContext;

  const patchPage = (patch: Partial<PageSetup['page']>): void => onChange({ ...setup, page: { ...setup.page, ...patch } });
  const patchMargins = (patch: Partial<PageSetup['page']['margins']>): void =>
    patchPage({ margins: { ...setup.page.margins, ...patch } });
  const patchLayout = (patch: Partial<PageSetup['layout']>): void => onChange({ ...setup, layout: { ...setup.layout, ...patch } });
  const patchTypo = (patch: Partial<PageSetup['typography']>): void =>
    onChange({ ...setup, typography: { ...setup.typography, ...patch } });
  const patchBody = (patch: Partial<BlockStyle>): void => patchTypo({ body: { ...setup.typography.body, ...patch } });
  const patchHeading = (lv: HeadingLevel, patch: Partial<BlockStyle>): void =>
    patchTypo({ headings: { ...setup.typography.headings, [lv]: { ...setup.typography.headings[lv], ...patch } } });

  function pickPaper(key: PaperKey): void {
    const spec = PAPERS.find((p) => p.key === key)!;
    patchPage(key === 'custom' ? { paper: key } : { paper: key, widthMm: spec.width, heightMm: spec.height });
  }

  const activeMarginPreset = MARGIN_PRESETS.find((p) =>
    (['top', 'right', 'bottom', 'left'] as const).every((k) => Math.abs(p.margins[k] - setup.page.margins[k]) < 0.01),
  );

  // 关着的时候直接不渲染：这个对话框有 800 行 JSX，而它和编辑器同级常驻挂载，
  // 不拦一下的话用户每敲一个键就要把这 800 行元素重新造一遍。
  if (!open) return null;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="w-[min(920px,95vw)] max-w-[min(920px,95vw)] sm:max-w-[min(920px,95vw)] gap-0 overflow-hidden rounded-xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg">
        <DialogHeader className="flex-row items-center justify-between border-b border-ed-border px-4 py-3.5">
          <DialogTitle className="flex items-center gap-2 text-[14px] font-bold text-ed-text">
            <FileTextIcon className="size-4 text-ed-primary" />
            页面设置
          </DialogTitle>
          <Button type="button" variant="ghost" size="xs" className="mr-7 gap-1 text-ed-text-faint" onClick={onReset}>
            <ArrowUUpLeftIcon className="size-3.5" />
            恢复默认
          </Button>
        </DialogHeader>

        <Tabs defaultValue="page" className="gap-0">
          <TabsList variant="line" className="w-full flex-none justify-start gap-1 border-b border-ed-border px-4 py-2">
            <TabsTrigger value="page">页面</TabsTrigger>
            <TabsTrigger value="layout">版式</TabsTrigger>
            <TabsTrigger value="paragraph">缩进与行距</TabsTrigger>
            <TabsTrigger value="styles">样式</TabsTrigger>
            <TabsTrigger value="preset">行文风格</TabsTrigger>
          </TabsList>

          {/* ---------- 页面 ---------- */}
          <TabsContent value="page" className="ed-scroll max-h-[64vh] overflow-y-auto p-4">
            <div className="flex gap-5">
              <div className="flex min-w-0 flex-1 flex-col gap-3.5">
                <Section title="纸张">
                  <Field label="纸张大小">
                    <Sel value={setup.page.paper} onChange={pickPaper} options={PAPERS.map((p) => ({ value: p.key, label: p.label }))} />
                  </Field>
                  <Field label="宽度">
                    <Num
                      value={setup.page.widthMm}
                      onChange={(n) => patchPage({ paper: 'custom', widthMm: n })}
                      step={1}
                      min={50}
                      max={1200}
                      unit="mm"
                    />
                  </Field>
                  <Field label="高度">
                    <Num
                      value={setup.page.heightMm}
                      onChange={(n) => patchPage({ paper: 'custom', heightMm: n })}
                      step={1}
                      min={50}
                      max={1200}
                      unit="mm"
                    />
                  </Field>
                  <Field label="方向">
                    <Seg
                      value={setup.page.orientation}
                      onChange={(v) => patchPage({ orientation: v })}
                      options={[
                        { value: 'portrait', label: '纵向' },
                        { value: 'landscape', label: '横向' },
                      ]}
                    />
                  </Field>
                  <Field label="纸张颜色" hint="留空则跟随主题">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="color"
                        className="h-8 w-10 flex-none cursor-pointer rounded-lg border border-ed-border bg-ed-panel p-1"
                        value={setup.page.paperColor || '#ffffff'}
                        onChange={(e) => patchPage({ paperColor: e.target.value })}
                      />
                      <Input
                        className="h-8"
                        value={setup.page.paperColor}
                        placeholder="继承"
                        onChange={(e) => patchPage({ paperColor: e.target.value })}
                      />
                    </div>
                  </Field>
                </Section>

                <Section title="页边距" cols={4}>
                  <Field label="上">
                    <Num value={setup.page.margins.top} onChange={(n) => patchMargins({ top: n })} step={1} min={0} max={120} unit="mm" />
                  </Field>
                  <Field label="下">
                    <Num value={setup.page.margins.bottom} onChange={(n) => patchMargins({ bottom: n })} step={1} min={0} max={120} unit="mm" />
                  </Field>
                  <Field label="左">
                    <Num value={setup.page.margins.left} onChange={(n) => patchMargins({ left: n })} step={1} min={0} max={120} unit="mm" />
                  </Field>
                  <Field label="右">
                    <Num value={setup.page.margins.right} onChange={(n) => patchMargins({ right: n })} step={1} min={0} max={120} unit="mm" />
                  </Field>
                </Section>

                <div className="flex flex-wrap gap-1.5">
                  {MARGIN_PRESETS.map((p) => (
                    <button
                      key={p.key}
                      type="button"
                      title={p.hint}
                      onClick={() => patchPage({ margins: { ...p.margins } })}
                      className={cn(
                        'rounded-full border px-2.5 py-1 text-[11.5px] font-semibold transition-colors',
                        activeMarginPreset?.key === p.key
                          ? 'border-ed-primary bg-ed-primary-tint text-ed-primary'
                          : 'border-ed-border bg-ed-panel-soft text-ed-text-secondary hover:border-ed-border-strong hover:text-ed-text',
                      )}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <Section title="装订与页眉页脚">
                  <Field label="装订线">
                    <Num value={setup.page.gutterMm} onChange={(n) => patchPage({ gutterMm: n })} step={1} min={0} max={60} unit="mm" />
                  </Field>
                  <Field label="装订线位置">
                    <Seg
                      value={setup.page.gutterPosition}
                      onChange={(v) => patchPage({ gutterPosition: v })}
                      options={[
                        { value: 'left', label: '左侧' },
                        { value: 'top', label: '顶端' },
                      ]}
                    />
                  </Field>
                  <Field label="页眉距边界">
                    <Num value={setup.page.headerMm} onChange={(n) => patchPage({ headerMm: n })} step={1} min={0} max={60} unit="mm" />
                  </Field>
                  <Field label="页脚距边界">
                    <Num value={setup.page.footerMm} onChange={(n) => patchPage({ footerMm: n })} step={1} min={0} max={60} unit="mm" />
                  </Field>
                </Section>
              </div>

              <div className="flex-none pt-5">
                <PagePreview setup={setup} />
              </div>
            </div>
          </TabsContent>

          {/* ---------- 版式 ---------- */}
          <TabsContent value="layout" className="ed-scroll max-h-[64vh] overflow-y-auto p-4">
            <div className="flex flex-col gap-3.5">
              <Section title="分栏">
                <Field label="栏数">
                  <Seg
                    value={String(setup.layout.columns)}
                    onChange={(v) => patchLayout({ columns: Number(v) })}
                    options={[
                      { value: '1', label: '一栏' },
                      { value: '2', label: '两栏' },
                      { value: '3', label: '三栏' },
                    ]}
                  />
                </Field>
                <Field label="栏间距">
                  <Num value={setup.layout.columnGapMm} onChange={(n) => patchLayout({ columnGapMm: n })} step={1} min={0} max={60} unit="mm" />
                </Field>
                <Field label="分隔线">
                  <Seg
                    value={setup.layout.columnRule ? 'on' : 'off'}
                    onChange={(v) => patchLayout({ columnRule: v === 'on' })}
                    options={[
                      { value: 'off', label: '无' },
                      { value: 'on', label: '有' },
                    ]}
                  />
                </Field>
              </Section>

              <Section title="视图" cols={3}>
                <Toggle
                  label="页面视图"
                  hint="把正文画成一张纸，含页边距留白"
                  checked={setup.layout.paperView}
                  onChange={(v) => patchLayout({ paperView: v })}
                />
                <Toggle
                  label="页边距参考线"
                  hint="虚线标出版心边界"
                  checked={setup.layout.marginGuides}
                  onChange={(v) => patchLayout({ marginGuides: v })}
                />
                <Toggle
                  label="分页参考线"
                  hint="按页高画出换页位置（估算）"
                  checked={setup.layout.pageBreakGuides}
                  onChange={(v) => patchLayout({ pageBreakGuides: v })}
                />
              </Section>

              <p className="rounded-lg border border-ed-border bg-ed-panel-soft px-3 py-2 text-[11.5px] leading-relaxed text-ed-text-secondary">
                页眉页脚是<b>左 / 中 / 右三格</b>，各写各的；花括号字段会自动求值。
                <br />
                <b>{'{pages}'}</b> 按版心高度估算；<b>{'{page}'}</b> 在编辑器与导出 HTML 里恒为 <b>1</b>——
                两者都是连续长页、没有真正的分页，逐页页码需要分页引擎才能给出。要页码请用浏览器打印对话框自带的页眉页脚。
              </p>
              <RunningForm
                kind="header"
                box={setup.layout.header}
                preview={previewContext}
                onChange={(patch) => patchLayout({ header: { ...setup.layout.header, ...patch } })}
              />
              <RunningForm
                kind="footer"
                box={setup.layout.footer}
                preview={previewContext}
                onChange={(patch) => patchLayout({ footer: { ...setup.layout.footer, ...patch } })}
              />
            </div>
          </TabsContent>

          {/* ---------- 缩进与行距（正文行文规则） ---------- */}
          <TabsContent value="paragraph" className="ed-scroll max-h-[64vh] overflow-y-auto p-4">
            <div className="flex flex-col gap-3.5">
              <p className="rounded-lg border border-ed-border bg-ed-panel-soft px-3 py-2 text-[11.5px] leading-relaxed text-ed-text-secondary">
                这里设的是<b>正文段落</b>的缩进与间距；标题各自的缩进在「样式」页里单独配置。缩进以「字符」为单位，随该段字号缩放，和 Word 的字符缩进一致。
              </p>
              <BlockStyleForm style={setup.typography.body} onChange={patchBody} showBreaks={false} />

              <Section title="列表" cols={2}>
                <Field label="列表缩进">
                  <Num value={setup.typography.listIndentChars} onChange={(n) => patchTypo({ listIndentChars: n })} step={0.5} min={0} max={12} unit="字符" />
                </Field>
                <Field label="列表项间距">
                  <Num value={setup.typography.listItemSpacingPt} onChange={(n) => patchTypo({ listItemSpacingPt: n })} step={1} min={0} max={40} unit="pt" />
                </Field>
              </Section>

              <Section title="中文断行规则" cols={3}>
                <Toggle
                  label="标点悬挂"
                  hint="行尾标点挂到版心外（部分浏览器支持）"
                  checked={setup.typography.hangingPunctuation}
                  onChange={(v) => patchTypo({ hangingPunctuation: v })}
                />
                <Toggle
                  label="严格禁则"
                  hint="不让「，。）」等标点出现在行首"
                  checked={setup.typography.strictLineBreak}
                  onChange={(v) => patchTypo({ strictLineBreak: v })}
                />
                <Toggle
                  label="西文单词内断行"
                  hint="长英文/链接不再撑破版心"
                  checked={setup.typography.breakAllWords}
                  onChange={(v) => patchTypo({ breakAllWords: v })}
                />
              </Section>
            </div>
          </TabsContent>

          {/* ---------- 样式：正文 + 各级标题 ---------- */}
          <TabsContent value="styles" className="ed-scroll max-h-[64vh] overflow-y-auto p-4">
            <div className="flex flex-col gap-3.5">
              <Section title="文档默认" cols={2}>
                <Field label="默认字体" hint="正文与标题字体留空时回落到它">
                  <FontPicker
                    variant="field"
                    value={setup.typography.baseFontFamily || null}
                    onChange={(stack) => patchTypo({ baseFontFamily: stack ?? '' })}
                    clearLabel="浏览器默认"
                  />
                </Field>
                <Field label="标题编号" hint="用 CSS 计数器自动编号，等价于 Word 的多级列表">
                  <Sel
                    value={setup.typography.headingNumbering}
                    onChange={(v) => patchTypo({ headingNumbering: v })}
                    options={[
                      { value: 'none', label: '无编号' },
                      { value: 'decimal', label: '1 / 1.1 / 1.1.1' },
                      { value: 'legal', label: '1. / 1.1 / 1.1.1' },
                      { value: 'chinese', label: '第一章 / 一、/（一）' },
                    ]}
                  />
                </Field>
              </Section>

              <div className="flex items-center gap-1.5">
                {(['h1', 'h2', 'h3'] as HeadingLevel[]).map((lv) => (
                  <button
                    key={lv}
                    type="button"
                    onClick={() => setLevel(lv)}
                    className={cn(
                      'rounded-lg border px-3 py-1.5 text-[12px] font-bold transition-colors',
                      level === lv
                        ? 'border-ed-primary bg-ed-primary text-white'
                        : 'border-ed-border bg-ed-panel-soft text-ed-text-secondary hover:text-ed-text',
                    )}
                  >
                    {lv === 'h1' ? '标题 1' : lv === 'h2' ? '标题 2' : '标题 3'}
                  </button>
                ))}
                <span className="ml-1 text-[11px] text-ed-text-faint">每级标题的字体、字号、缩进、段间距互相独立</span>
              </div>

              <BlockStyleForm
                style={setup.typography.headings[level]}
                onChange={(patch) => patchHeading(level, patch)}
                showBreaks
              />
            </div>
          </TabsContent>

          {/* ---------- 行文风格预设 ---------- */}
          <TabsContent value="preset" className="ed-scroll max-h-[64vh] overflow-y-auto p-4">
            <div className="flex flex-col gap-2.5">
              <p className="text-[11.5px] text-ed-text-secondary">
                一次换掉整套排版：字体族、字号、行距、缩进、标题层级与编号方式，以及配套的页边距。套用后仍可在各页里继续微调。
              </p>
              {STYLE_PRESETS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => onChange(p.apply(setup))}
                  className="group flex items-center gap-3 rounded-lg border border-ed-border bg-ed-panel-soft px-3 py-2.5 text-left transition-all duration-200 ease-out hover:-translate-y-px hover:border-ed-border-strong hover:bg-ed-panel hover:shadow-[0_6px_18px_rgba(24,30,60,0.08)]"
                >
                  <span className="grid size-8 flex-none place-items-center rounded-md bg-ed-primary-tint text-ed-primary transition-transform duration-200 group-hover:scale-105">
                    <PaletteIcon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-semibold text-ed-text">{p.label}</span>
                    <span className="block text-[11.5px] text-ed-text-faint">{p.hint}</span>
                  </span>
                  <span className="flex-none text-[11.5px] font-semibold text-ed-primary opacity-0 transition-opacity group-hover:opacity-100">套用</span>
                </button>
              ))}
            </div>
          </TabsContent>
        </Tabs>

        <div className="flex items-center justify-between gap-3 border-t border-ed-border px-4 py-3">
          <span className="flex items-center gap-1.5 text-[11px] text-ed-text-faint">
            <ArrowsHorizontalIcon className="size-3.5" />
            改动即时生效，并按项目记住；导出 HTML 与打印会沿用同一套设置。
          </span>
          <Button type="button" size="sm" onClick={onClose}>
            完成
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
