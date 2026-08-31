import { SlidersHorizontalIcon } from '@phosphor-icons/react';
import type { RetrievalSettings } from '@/features/playground/storage';
import { TOP_K_MAX, TOP_K_MIN } from '@/features/playground/storage';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const MODES: Array<{ value: RetrievalSettings['searchMode']; label: string; hint: string }> = [
  { value: 'vector', label: '向量检索', hint: '纯语义相似度。问法和原文措辞差别大时更稳。' },
  { value: 'hybrid', label: '混合检索', hint: '语义 + BM25 关键词融合。找专名、编号、代码符号更准。' },
];

const RECALL_MODES: Array<{ value: RetrievalSettings['recallMode']; label: string; hint: string }> = [
  { value: 'chunk', label: '分块召回', hint: '适用于精确事实问答，答案更贴近原句。' },
  { value: 'document', label: '文档召回', hint: '适用于概览、总结、长文档判断，先命中文档再给出结论。' },
  { value: 'chunk+document', label: '分块 + 文档混合', hint: '默认兜底：先找文档，再补最相关分块，兼顾稳定和精度。' },
];

/** 顶栏按钮上的摘要，让用户不打开弹窗也知道当前是什么档位 */
export function retrievalSummary(settings: RetrievalSettings): string {
  const recallLabel = settings.recallMode === 'document' ? 'document' : settings.recallMode === 'chunk' ? 'chunk' : 'chunk+document';
  return `topK ${settings.topK} · ${recallLabel}`;
}

export function RetrievalSettingsButton({ settings, onOpen }: { settings: RetrievalSettings; onOpen: () => void }) {
  return (
    <Button variant="outline" size="lg" className="gap-1.5 px-3 text-[13px]" onClick={onOpen}>
      <SlidersHorizontalIcon className="size-4" />
      <span className="tabular-nums">{retrievalSummary(settings)}</span>
    </Button>
  );
}

/**
 * 检索参数弹窗。这两个参数原本只能改环境变量再重启服务；放到界面上逐次请求传，
 * 才谈得上「试验场」——同一个问题调不同 topK / 检索模式对比召回，是这个页面最有价值的用法。
 */
export function RetrievalSettingsDialog({
  open,
  settings,
  onChange,
  onClose,
}: {
  open: boolean;
  settings: RetrievalSettings;
  onChange: (settings: RetrievalSettings) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="w-[min(460px,92vw)] sm:max-w-[min(460px,92vw)]">
        <DialogHeader>
          <DialogTitle>检索设置</DialogTitle>
          <DialogDescription>只影响本浏览器里的提问，不改动服务端配置。</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-5 py-1">
          <div>
            <div className="mb-2 flex items-baseline justify-between">
              <label htmlFor="pg-topk" className="text-[13px] font-semibold text-ed-text">
                召回分块数（topK）
              </label>
              <span className="text-[13px] font-bold tabular-nums text-ed-primary">{settings.topK}</span>
            </div>
            <input
              id="pg-topk"
              type="range"
              min={TOP_K_MIN}
              max={TOP_K_MAX}
              step={1}
              value={settings.topK}
              onChange={(event) => onChange({ ...settings, topK: Number(event.target.value) })}
              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-ed-panel-sunk accent-ed-primary"
            />
            <p className="m-0 mt-2 text-[11.5px] leading-relaxed text-ed-text-faint">
              喂给模型的分块上限。调小更聚焦但容易漏；调大覆盖更全，但无关内容会稀释上下文，回答也更慢。
            </p>
          </div>

          <div>
            <div className="mb-2 text-[13px] font-semibold text-ed-text">检索模式</div>
            <div className="flex flex-col gap-2">
              {MODES.map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  onClick={() => onChange({ ...settings, searchMode: mode.value })}
                  aria-pressed={settings.searchMode === mode.value}
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    settings.searchMode === mode.value
                      ? 'border-ed-primary bg-ed-primary-tint'
                      : 'border-ed-border bg-ed-panel hover:border-ed-border-strong'
                  }`}
                >
                  <div className={`text-[13px] font-semibold ${settings.searchMode === mode.value ? 'text-ed-primary' : 'text-ed-text'}`}>
                    {mode.label}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-relaxed text-ed-text-secondary">{mode.hint}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="mb-2 text-[13px] font-semibold text-ed-text">召回方式</div>
            <div className="flex flex-col gap-2">
              {RECALL_MODES.map((mode) => (
                <button
                  key={mode.value}
                  type="button"
                  onClick={() => onChange({ ...settings, recallMode: mode.value })}
                  aria-pressed={settings.recallMode === mode.value}
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${
                    settings.recallMode === mode.value
                      ? 'border-ed-primary bg-ed-primary-tint'
                      : 'border-ed-border bg-ed-panel hover:border-ed-border-strong'
                  }`}
                >
                  <div className={`text-[13px] font-semibold ${settings.recallMode === mode.value ? 'text-ed-primary' : 'text-ed-text'}`}>
                    {mode.label}
                  </div>
                  <div className="mt-0.5 text-[11.5px] leading-relaxed text-ed-text-secondary">{mode.hint}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
