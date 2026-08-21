import { forwardRef, useEffect, useRef, useState } from 'react';
import { FlaskIcon, PaperPlaneTiltIcon, SparkleIcon } from '@phosphor-icons/react';
import type { AgentMode, AgentPreset } from '@/types/agent';
import type { AgentSession } from '@/features/agent/hooks/useAgentSession';
import { PresetPicker } from '@/features/agent-presets/components/PresetPicker';
import { MemoryPanel } from '@/features/memory/components/MemoryPanel';
import { StatsPanel } from '@/features/agent-stats/components/StatsPanel';
import { SourcesPanel, type SourcesPanelHandle } from '@/features/sources/components/SourcesPanel';
import { TurnCard } from '@/features/agent/components/TurnCard';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export interface ContextChip {
  label: string;
  warn?: boolean;
}

const EXAMPLES = [
  { title: '全文纠错', hint: '逐块检查错别字、语病与标点', prompt: '通读全文，逐块检查错别字、语病、标点与数字单位问题，对每一处问题分别提出最小改动的修改建议。' },
  { title: '对齐知识库口径', hint: '检索既往资料，找出不一致', prompt: '通读全文，用知识库检索核对其中的术语、数据与事实口径，找出与既往资料不一致的地方并逐处提出修改建议。' },
  { title: '在开头补一段摘要', hint: '读完全文后插入新段落', prompt: '通读全文后写一段 3–5 句的摘要，作为新段落插入到文档最前面。' },
];

export const AgentRail = forwardRef<
  SourcesPanelHandle,
  {
    projectId: string;
    session: AgentSession;
    now: number;
    busy: boolean;
    mode: AgentMode;
    onModeChange: (mode: AgentMode) => void;
    contextChips: ContextChip[];
    onSubmit: (message: string) => void;
    onStop: () => void;
    onBeforeClear: () => Promise<boolean>;
    onClear: () => void;
    onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
    onEditHover: (proposalId: string, hovering: boolean) => void;
    onSourcesChange: () => void;
    onPreviewSource: (source: string) => void;
    inputRef: React.RefObject<HTMLTextAreaElement | null>;
    presets: AgentPreset[];
    activePresetId: string | null;
    onPresetChange: (id: string) => void;
    onOpenPresetSettings: () => void;
    onOpenSandbox: () => void;
    onEditActionMany?: (proposalIds: string[], action: 'accept' | 'reject') => void;
    onRegenerate?: (turnId: string) => void;
  }
>(function AgentRail(
  {
    projectId,
    session,
    now,
    busy,
    mode,
    onModeChange,
    contextChips,
    onSubmit,
    onStop,
    onBeforeClear,
    onClear,
    onEditAction,
    onEditHover,
    onSourcesChange,
    onPreviewSource,
    inputRef,
    presets,
    activePresetId,
    onPresetChange,
    onOpenPresetSettings,
    onOpenSandbox,
    onEditActionMany,
    onRegenerate,
  },
  sourcesRef,
) {
  const [tab, setTab] = useState<'chat' | 'sources' | 'memory' | 'stats'>('chat');
  const [text, setText] = useState('');
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    requestAnimationFrame(() => {
      if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
    });
  }, [session.messages, session.turns]);

  function submit(): void {
    const t = text.trim();
    if (!t) return;
    if (busy) return;
    setText('');
    onSubmit(t);
  }

  return (
    <aside className="agent-rail flex flex-none flex-col overflow-hidden rounded-xl border border-ed-border bg-ed-panel shadow-ed" style={{ width: 'var(--rail-w)' }}>
      <div className="rail-head flex flex-none items-center gap-2.5 border-b border-ed-border px-3.5 py-3">
        <div className="flex items-center gap-1.5 text-[13.5px] font-bold">
          <SparkleIcon className="h-3.5 w-3.5 text-ed-accent" aria-hidden="true" /> Agent
        </div>
        <PresetPicker presets={presets} activeId={activePresetId} onChange={onPresetChange} onOpenSettings={onOpenPresetSettings} />
        <div className="flex-1" />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
          title="独立预览模式（不影响正式文档）"
          aria-label="独立预览模式"
          onClick={onOpenSandbox}
        >
          <FlaskIcon className="h-4 w-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-ed-text-secondary hover:bg-ed-primary-tint hover:text-ed-text-secondary"
          title="清空会话"
          onClick={() => void (async () => {
            if (session.messages.length > 0 && !(await onBeforeClear())) return;
            onClear();
          })()}
        >
          清空
        </Button>
        <div role="tablist" className="inline-flex gap-0.5">
          {(['chat', 'sources', 'memory', 'stats'] as const).map((t) => (
            <Button
              key={t}
              type="button"
              variant="ghost"
              role="tab"
              aria-selected={tab === t}
              size="sm"
              className={cn(
                'relative font-semibold after:absolute after:bottom-0 after:left-2.5 after:right-2.5 after:h-0.5 after:rounded-full after:bg-transparent',
                tab === t
                  ? 'text-ed-primary hover:text-ed-primary after:bg-ed-primary'
                  : 'text-ed-text-secondary hover:bg-ed-panel-sunk hover:text-ed-text',
              )}
              onClick={() => {
                setTab(t);
                if (t === 'sources') onSourcesChange();
              }}
            >
              {t === 'chat' ? '对话' : t === 'sources' ? '来源' : t === 'memory' ? '记忆' : '统计'}
            </Button>
          ))}
        </div>
      </div>

      {tab === 'chat' && (
        <div className="rail-subhead flex flex-none px-3.5 pt-2.5">
          <div className="seg inline-flex gap-0.5 rounded-[9px] border border-ed-border-soft bg-ed-panel-sunk p-[3px]">
            {(['agent', 'ask'] as const).map((m) => (
              <Button
                key={m}
                type="button"
                variant="ghost"
                size="sm"
                className={cn(
                  'rounded-md px-[11px] font-bold',
                  mode === m
                    ? 'bg-ed-panel text-ed-primary shadow-[0_1px_3px_rgba(20,24,45,0.12),0_1px_2px_rgba(91,84,214,0.14)] hover:bg-ed-panel hover:text-ed-primary'
                    : 'text-ed-text-secondary hover:bg-transparent hover:text-ed-text-secondary',
                )}
                onClick={() => onModeChange(m)}
              >
                {m === 'agent' ? '改写' : '问答'}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div className={tab === 'sources' ? 'flex flex-1 flex-col overflow-hidden' : 'hidden'}>
        <SourcesPanel ref={sourcesRef} projectId={projectId} onChange={onSourcesChange} onPreview={onPreviewSource} />
      </div>

      {tab === 'memory' && <MemoryPanel />}

      {tab === 'stats' && <StatsPanel projectId={projectId} />}

      {tab === 'chat' && (
        <>
          <div ref={threadRef} className="rail-thread ed-scroll flex flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
            {session.messages.length === 0 ? (
              <div className="rail-empty text-[13px] leading-[1.8] text-ed-text-secondary">
                <svg viewBox="0 0 160 120" className="mx-auto mb-3 h-[104px] w-[132px]" fill="none" aria-hidden="true">
                  <rect x="30" y="10" width="72" height="94" rx="8" className="fill-ed-panel stroke-ed-border-strong" strokeWidth="1.5" />
                  <path d="M42 32h48M42 44h48M42 56h32M42 68h40" className="stroke-ed-border-strong" strokeWidth="2.5" strokeLinecap="round" />
                  <rect x="74" y="46" width="66" height="52" rx="9" className="fill-ed-panel stroke-ed-primary" strokeWidth="1.5" />
                  <path d="M87 66h40M87 76h28" className="stroke-ed-primary-soft" strokeWidth="3" strokeLinecap="round" />
                  <circle cx="107" cy="57" r="3.5" className="fill-ed-primary" />
                  <path d="M124 20 L127 27 L134 30 L127 33 L124 40 L121 33 L114 30 L121 27 Z" className="fill-ed-accent-2" />
                  <path d="M28 88 L29.6 92 L34 93.5 L29.6 95 L28 99 L26.4 95 L22 93.5 L26.4 92 Z" className="fill-ed-accent" />
                </svg>
                <h3 className="mb-2 text-center text-[13.5px] text-ed-text">把文档交给 Agent</h3>
                它会自己读文档、检索知识库，然后把改动<b className="font-semibold text-ed-text">以 diff 提案的形式</b>放进编辑器，每一处都要你点头才生效。
                <ul className="mt-2.5 flex flex-col gap-[7px]">
                  {EXAMPLES.map((ex) => (
                    <li key={ex.title} className="flex">
                      <Button
                        type="button"
                        variant="outline"
                        className="ex group h-auto flex-1 items-center justify-start gap-2 rounded-[9px] border-ed-border bg-ed-panel-soft px-[11px] py-[9px] text-left text-[12.5px] font-normal leading-[1.55] text-ed-text-secondary transition-[background,border-color,transform] hover:border-[rgba(91,91,214,0.3)] hover:bg-ed-primary-soft hover:text-ed-text active:translate-y-px"
                        onClick={() => {
                          if (busy) return;
                          onModeChange('agent');
                          onSubmit(ex.prompt);
                        }}
                      >
                        <span>
                          <b className="font-semibold text-ed-text">{ex.title}</b>：{ex.hint}
                        </span>
                        <span className="go ml-auto flex-none font-bold text-ed-primary opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true">
                          ↩
                        </span>
                      </Button>
                    </li>
                  ))}
                </ul>
                <div className="mt-2.5 text-xs text-ed-text-faint">
                  切到<b className="font-semibold text-ed-text">问答</b>模式可以只提问，不改文档。
                </div>
              </div>
            ) : (
              session.messages.map((m, i) => {
                const turnId = m.turnId;
                const turn = turnId ? session.turns[turnId] : undefined;
                const isLatest = i === session.messages.length - 1;
                return m.role === 'user' ? (
                  <div key={m.id} className="msg user max-w-[92%] self-end rounded-tl-xl rounded-tr-xl rounded-bl-xl rounded-br-[4px] bg-ed-primary px-3 py-[9px] text-[13px] leading-[1.6] text-white">
                    {m.contextLabel && <div className="mb-[3px] text-[11px] opacity-75">{m.contextLabel}</div>}
                    <div className="whitespace-pre-wrap break-words">{m.text}</div>
                  </div>
                ) : turnId && turn ? (
                  <TurnCard
                    key={m.id}
                    turn={turn}
                    now={now}
                    onEditAction={onEditAction}
                    onEditHover={onEditHover}
                    onEditActionMany={onEditActionMany}
                    onToggleTrace={(open) => session.setTraceOpen(turnId, open)}
                    isLatest={isLatest}
                    onRegenerate={onRegenerate ? () => onRegenerate(turnId) : undefined}
                  />
                ) : null;
              })
            )}
          </div>

          <div className="composer flex-none border-t border-ed-border bg-ed-panel-soft px-3.5 pb-3 pt-2.5">
            <div className="ctx mb-[7px] flex min-h-5 flex-wrap gap-1.5">
              {contextChips.map((c, i) => (
                <span key={i} className={`chip max-w-full overflow-hidden text-ellipsis whitespace-nowrap rounded-full border px-[9px] py-0.5 text-[11px] font-semibold ${c.warn ? 'border-[rgba(183,121,31,0.3)] bg-ed-warn-bg text-ed-warn' : 'border-ed-border bg-ed-panel-sunk text-ed-text-secondary'}`}>
                  {c.label}
                </span>
              ))}
            </div>
            <div className="box flex items-end gap-2 rounded-xl border border-ed-border-strong bg-ed-panel py-2 pl-3 pr-2 transition-[border-color,box-shadow] focus-within:border-ed-primary focus-within:shadow-[0_0_0_3px_rgba(91,91,214,0.12)]">
              <Textarea
                ref={inputRef}
                rows={1}
                className="max-h-[168px] min-h-[22px] flex-1 resize-none border-none bg-transparent p-0 text-[13px] leading-[1.6] text-ed-text shadow-none outline-none placeholder:text-ed-text-faint focus-visible:ring-0"
                placeholder={mode === 'agent' ? '让 Agent 改文档，例如「按知识库口径核对第二节」' : '就这篇文档提问，Agent 不会改动内容'}
                value={text}
                onChange={(e) => {
                  setText(e.target.value);
                  e.target.style.height = 'auto';
                  e.target.style.height = `${Math.min(e.target.scrollHeight, 168)}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              {busy ? (
                <Button
                  type="button"
                  size="sm"
                  className="stop flex-none bg-ed-danger text-white hover:bg-ed-danger"
                  onClick={onStop}
                >
                  停止
                </Button>
              ) : (
                <Button
                  type="button"
                  size="icon-sm"
                  className="send flex-none bg-ed-primary text-white transition-[background,transform] hover:bg-ed-primary-hover active:scale-[0.92] disabled:opacity-45"
                  title="发送（↩）"
                  aria-label="发送"
                  onClick={submit}
                >
                  <PaperPlaneTiltIcon className="h-4 w-4" weight="bold" aria-hidden="true" />
                </Button>
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  );
});
