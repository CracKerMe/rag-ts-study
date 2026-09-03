import { forwardRef, useEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { AgentMode, AgentPreset, SessionSummary, SourceDoc } from '@/types/agent';
import type { AgentSession } from '@/features/agent/hooks/useAgentSession';
import { MemoryPanel } from '@/features/memory/components/MemoryPanel';
import { StatsPanel } from '@/features/agent-stats/components/StatsPanel';
import { SourcesPanel, type SourcesPanelHandle } from '@/features/sources/components/SourcesPanel';
import { TurnCard } from '@/features/agent/components/TurnCard';
import { RailHeader, type RailTab } from '@/features/agent/components/RailHeader';
import { EmptyState } from '@/features/agent/components/EmptyState';
import { Composer } from '@/features/agent/components/Composer';

export interface ContextChip {
  label: string;
  warn?: boolean;
}

/** 未测量时的行高估算值——首屏滚动位置靠它算，测量到真实高度后会自动修正 */
const ESTIMATED_ROW_HEIGHT = 90;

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
    /** mentions 是用户用 `@` 显式圈定的来源 docId，空数组表示不收窄 */
    onSubmit: (message: string, mentions?: string[]) => void;
    onStop: () => void;
    onBeforeClear: () => Promise<boolean>;
    onClear: () => void;
    onEditAction: (proposalId: string, action: 'focus' | 'accept' | 'reject') => void;
    onEditHover: (proposalId: string, hovering: boolean) => void;
    onSourcesChange: () => void;
    onPreviewSource: (doc: SourceDoc) => void;
    inputRef: React.RefObject<HTMLTextAreaElement | null>;
    presets: AgentPreset[];
    activePresetId: string | null;
    onPresetChange: (id: string) => void;
    onOpenPresetSettings: () => void;
    onOpenSandbox: () => void;
    onOpenJobs: () => void;
    onEditActionMany?: (proposalIds: string[], action: 'accept' | 'reject') => void;
    onRegenerate?: (turnId: string) => void;
    /** 「下一步」建议：带着自己的模式直接开跑，不受侧栏当前模式影响 */
    onFollowUp?: (prompt: string, mode: AgentMode) => void;
    /** 把某轮结论沉淀回知识库 */
    onDistill?: (answer: string) => void | Promise<void>;
    sessionId: string | null;
    onSwitchSession: (id: string) => void;
    onNewSession: () => void;
    onDeleteSession: (session: SessionSummary) => void;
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
    onOpenJobs,
    onEditActionMany,
    onRegenerate,
    onFollowUp,
    onDistill,
    sessionId,
    onSwitchSession,
    onNewSession,
    onDeleteSession,
  },
  sourcesRef,
) {
  const [tab, setTab] = useState<RailTab>('chat');
  const threadRef = useRef<HTMLDivElement>(null);

  // 虚拟滚动：长会话只挂载视口附近的几条消息，DOM 节点数量不随整段历史线性增长。
  // 每条消息高度不固定（用户气泡矮、TurnCard 随 trace/编辑卡片展开或流式回答增长而变），
  // 所以用 measureElement 做真实 DOM 测量，estimateSize 只是首次渲染前的占位猜测。
  const rowVirtualizer = useVirtualizer({
    count: session.messages.length,
    getScrollElement: () => threadRef.current,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: 6,
    getItemKey: (index) => session.messages[index]?.id ?? index,
  });

  useEffect(() => {
    if (session.messages.length === 0) return;
    rowVirtualizer.scrollToIndex(session.messages.length - 1, { align: 'end' });
    // session.turns 在流式增量到达时才会变化（session.messages 本身不变），靠它触发「贴底」重新滚动
  }, [session.messages.length, session.turns, rowVirtualizer]);

  return (
    <aside className="agent-rail flex flex-none flex-col overflow-hidden rounded-xl border border-ed-border bg-ed-panel shadow-ed" style={{ width: 'var(--rail-w)' }}>
      <RailHeader
        tab={tab}
        onTabChange={setTab}
        onSourcesChange={onSourcesChange}
        presets={presets}
        activePresetId={activePresetId}
        onPresetChange={onPresetChange}
        onOpenPresetSettings={onOpenPresetSettings}
        onOpenSandbox={onOpenSandbox}
        onOpenJobs={onOpenJobs}
        hasMessages={session.messages.length > 0}
        onBeforeClear={onBeforeClear}
        onClear={onClear}
        mode={mode}
        onModeChange={onModeChange}
        projectId={projectId}
        sessionId={sessionId}
        busy={busy}
        onSwitchSession={onSwitchSession}
        onNewSession={onNewSession}
        onDeleteSession={onDeleteSession}
      />

      <div className={tab === 'sources' ? 'flex flex-1 flex-col overflow-hidden' : 'hidden'}>
        <SourcesPanel ref={sourcesRef} projectId={projectId} onChange={onSourcesChange} onPreview={onPreviewSource} />
      </div>

      {tab === 'memory' && <MemoryPanel projectId={projectId} />}

      {tab === 'stats' && <StatsPanel projectId={projectId} />}

      {tab === 'chat' && (
        <>
          <div ref={threadRef} className="rail-thread ed-scroll flex-1 overflow-y-auto p-3.5">
            {session.messages.length === 0 ? (
              <EmptyState busy={busy} onModeChange={onModeChange} onSubmit={onSubmit} />
            ) : (
              <div style={{ position: 'relative', width: '100%', height: rowVirtualizer.getTotalSize() }}>
                {rowVirtualizer.getVirtualItems().map((vItem) => {
                  const m = session.messages[vItem.index];
                  if (!m) return null;
                  const turnId = m.turnId;
                  const turn = turnId ? session.turns[turnId] : undefined;
                  const isLatest = vItem.index === session.messages.length - 1;
                  return (
                    <div
                      key={m.id}
                      ref={rowVirtualizer.measureElement}
                      data-index={vItem.index}
                      className="pb-3.5"
                      style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vItem.start}px)` }}
                    >
                      {m.role === 'user' ? (
                        <div className="flex justify-end">
                          <div className="msg user max-w-[92%] rounded-tl-xl rounded-tr-xl rounded-bl-xl rounded-br-[4px] bg-ed-primary px-3 py-[9px] text-[13px] leading-[1.6] text-white">
                            {m.contextLabel && <div className="mb-[3px] text-[11px] opacity-75">{m.contextLabel}</div>}
                            <div className="whitespace-pre-wrap break-words">{m.text}</div>
                          </div>
                        </div>
                      ) : turnId && turn ? (
                        <TurnCard
                          turn={turn}
                          now={turn.statusKind === 'running' ? now : 0}
                          onEditAction={onEditAction}
                          onEditHover={onEditHover}
                          onEditActionMany={onEditActionMany}
                          onToggleTrace={(open) => session.setTraceOpen(turnId, open)}
                          isLatest={isLatest}
                          onRegenerate={onRegenerate ? () => onRegenerate(turnId) : undefined}
                          onFollowUp={onFollowUp}
                          followUpsDisabled={busy}
                          onDistill={onDistill}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <Composer
            contextChips={contextChips}
            mode={mode}
            busy={busy}
            onStop={onStop}
            onSubmit={onSubmit}
            inputRef={inputRef}
            listSources={() => (sourcesRef && 'current' in sourcesRef ? sourcesRef.current?.list() ?? [] : [])}
          />
        </>
      )}
    </aside>
  );
});
