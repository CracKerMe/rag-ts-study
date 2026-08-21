import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { FlaskIcon, PaperPlaneTiltIcon } from '@phosphor-icons/react';
import type { AgentMode, AgentPreset } from '@/types/agent';
import { PresetPicker } from '@/features/agent-presets/components/PresetPicker';
import { useAgentRunner } from '@/features/agent/hooks/useAgentRunner';
import { useAgentSession } from '@/features/agent/hooks/useAgentSession';
import type { ProposalBridge } from '@/features/agent/hooks/useProposalBridge';
import { TurnCard } from '@/features/agent/components/TurnCard';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';

/**
 * 独立测试/预览模式：跑同一个 Agent 主循环（同一套工具/prompt 解析逻辑），
 * 但提案永不落进真实文档——apply 恒定返回 true（让卡片按「pending」正常渲染），
 * accept/reject 也只是本地状态翻转 + 上报决定（sandbox session 会被后端统计排除）。
 * 这样切换预设时用户能立刻看到"这个预设会怎么改"，而不用真的改一次文档再撤销。
 */
function makeSandboxProposals(): ProposalBridge {
  return {
    apply: () => true,
    onDecision: () => {},
    onEditAction: () => {},
    onEditActionMany: () => {},
    onEditHover: () => {},
    reset: () => {},
  };
}

export function SandboxPanel({
  open,
  onClose,
  editor,
  projectId,
  presets,
}: {
  open: boolean;
  onClose: () => void;
  editor: Editor | null;
  projectId: string;
  presets: AgentPreset[];
}) {
  const [presetId, setPresetId] = useState<string | null>(null);
  const [mode, setMode] = useState<AgentMode>('agent');
  const [text, setText] = useState('');
  const threadRef = useRef<HTMLDivElement>(null);
  const session = useAgentSession();
  const proposalsRef = useRef(makeSandboxProposals());

  const agent = useAgentRunner(editor, projectId, session, proposalsRef.current, {
    enabledSources: () => undefined,
    presetId: () => presetId ?? undefined,
    persistSession: false,
    onBeforeRun: () => {},
    onSettled: () => {},
    onStatus: () => {},
  });

  useEffect(() => {
    if (open && presets.length > 0 && !presetId) setPresetId(presets.find((p) => p.isDefault)?.id ?? presets[0]?.id ?? null);
  }, [open, presets, presetId]);

  useEffect(() => {
    requestAnimationFrame(() => {
      if (threadRef.current) threadRef.current.scrollTop = threadRef.current.scrollHeight;
    });
  }, [session.messages, session.turns]);

  function submit(): void {
    const t = text.trim();
    if (!t || agent.busy) return;
    setText('');
    agent.run(t, mode, { sandbox: true });
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[80vh] w-[min(640px,92vw)] max-w-[min(640px,92vw)] flex-col gap-0 overflow-hidden rounded-xl border border-ed-border bg-ed-panel p-0 shadow-ed-lg">
        <DialogHeader className="flex-row items-center gap-2 border-b border-ed-border px-4 py-3">
          <FlaskIcon className="h-4 w-4 text-ed-accent" />
          <DialogTitle className="text-[14px] font-bold text-ed-text">独立预览模式</DialogTitle>
          <span className="text-[11px] text-ed-text-faint">不会影响正式文档，也不计入统计</span>
          <div className="flex-1" />
          <PresetPicker presets={presets} activeId={presetId} onChange={setPresetId} onOpenSettings={() => {}} />
        </DialogHeader>

        <div ref={threadRef} className="ed-scroll flex flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
          {session.messages.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-ed-border bg-ed-panel-soft px-6 py-10 text-center text-[12.5px] leading-[1.7] text-ed-text-faint">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-ed-primary-tint text-ed-accent">
                <FlaskIcon className="h-6 w-6" aria-hidden="true" />
              </span>
              <div>在这里试跑选中的预设，看它会怎么读文档、怎么提改动。放心发送，不会真的改到正式文档。</div>
            </div>
          ) : (
            session.messages.map((m) => {
              const turnId = m.turnId;
              const turn = turnId ? session.turns[turnId] : undefined;
              return m.role === 'user' ? (
                <div key={m.id} className="msg user max-w-[92%] self-end rounded-tl-xl rounded-tr-xl rounded-bl-xl rounded-br-[4px] bg-ed-primary px-3 py-[9px] text-[13px] leading-[1.6] text-white">
                  <div className="whitespace-pre-wrap break-words">{m.text}</div>
                </div>
              ) : turnId && turn ? (
                <TurnCard key={m.id} turn={turn} now={agent.now} onEditAction={() => {}} onEditHover={() => {}} onToggleTrace={(o) => session.setTraceOpen(turnId, o)} />
              ) : null;
            })
          )}
        </div>

        <div className="flex-none border-t border-ed-border bg-ed-panel-soft px-3 pb-3 pt-2.5">
          <div className="mb-1.5 inline-flex gap-0.5 rounded-[9px] border border-ed-border-soft bg-ed-panel-sunk p-[3px]">
            {(['agent', 'ask'] as const).map((m) => (
              <Button
                key={m}
                type="button"
                variant="ghost"
                size="sm"
                className={mode === m ? 'rounded-md bg-ed-panel px-[11px] font-bold text-ed-primary hover:bg-ed-panel hover:text-ed-primary' : 'rounded-md px-[11px] font-bold text-ed-text-secondary hover:bg-transparent'}
                onClick={() => setMode(m)}
              >
                {m === 'agent' ? '改写' : '问答'}
              </Button>
            ))}
          </div>
          <div className="box flex items-end gap-2 rounded-xl border border-ed-border-strong bg-ed-panel py-2 pl-3 pr-2">
            <Textarea
              rows={1}
              className="max-h-[168px] min-h-[22px] flex-1 resize-none border-none bg-transparent p-0 text-[13px] leading-[1.6] text-ed-text shadow-none outline-none placeholder:text-ed-text-faint focus-visible:ring-0"
              placeholder="在沙盒里试一试这个预设…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            {agent.busy ? (
              <Button type="button" size="sm" className="flex-none bg-ed-danger text-white hover:bg-ed-danger" onClick={agent.stop}>
                停止
              </Button>
            ) : (
              <Button type="button" size="icon-sm" className="flex-none bg-ed-primary text-white hover:bg-ed-primary-hover" aria-label="发送" onClick={submit}>
                <PaperPlaneTiltIcon className="h-[15px] w-[15px]" weight="bold" />
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
