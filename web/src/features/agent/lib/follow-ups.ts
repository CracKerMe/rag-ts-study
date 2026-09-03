import type { AgentMode } from '@/types/agent';
import type { TurnData } from '@/features/agent/hooks/useAgentSession';

export interface FollowUp {
  id: string;
  label: string;
  prompt: string;
  mode: AgentMode;
}

/**
 * 一轮跑完之后的「下一步」。
 *
 * 存在的理由：Agent 答完就没下文，用户得自己从零想下一句说什么——这是把 Agent 当搜索框用。
 * 一个像样的协作者会顺着刚才的结果往下接话，所以这里按**这一轮实际产出了什么**给出接话口子：
 * 提了改动就问依据、换写法；只给了结论就问要不要落到正文；跑砸了就给缩小范围重试。
 *
 * 刻意做成本地启发式而不是再问一次模型：多一次往返换几个按钮不划算，而且用户点之前
 * 就得看见它们。规则只依赖 TurnData 里已有的事实，不猜内容。
 */
export function followUpsFor(turn: TurnData): FollowUp[] {
  if (turn.statusKind === 'running') return [];

  const out: FollowUp[] = [];
  const pending = turn.edits.filter((e) => e.state === 'pending').length;
  const accepted = turn.edits.filter((e) => e.state === 'accepted').length;
  const unresolved = turn.edits.filter((e) => e.state === 'unresolved').length;

  if (turn.statusKind === 'error' || turn.statusKind === 'stopped') {
    out.push({
      id: 'retry-narrow',
      label: '缩小范围重试',
      prompt: '刚才那一轮没跑完。请只挑其中最关键的一处来做，给出单独一条修改建议就够。',
      mode: 'agent',
    });
    out.push({
      id: 'why-failed',
      label: '先说说卡在哪',
      prompt: '刚才那一轮没能完成。请说明你当时在做什么、卡在哪一步，以及需要我补充什么信息。',
      mode: 'ask',
    });
    return out.slice(0, 3);
  }

  if (unresolved > 0) {
    out.push({
      id: 'relocate',
      label: `重新定位 ${unresolved} 处`,
      prompt: '有几处改动没能落到正文里（原文没匹配上）。请重新读一遍当前正文，按现在的真实文字重新给出这几处修改建议。',
      mode: 'agent',
    });
  }

  if (pending > 0) {
    out.push({
      id: 'explain',
      label: '逐条说明依据',
      prompt: '逐条说明你刚才提出的每一处改动分别基于什么依据——是知识库里的哪份资料，还是文中的哪处矛盾。不要再提新的改动。',
      mode: 'ask',
    });
    out.push({
      id: 'conservative',
      label: '换一版更保守的',
      prompt: '刚才那几处改动改得偏多。请针对同样的问题，重新给一版改动幅度更小、尽量保留原有措辞的方案。',
      mode: 'agent',
    });
  }

  if (pending === 0 && accepted > 0) {
    out.push({
      id: 'ripple',
      label: '检查改动的连带影响',
      prompt: '我刚采纳了你的改动。请通读全文，检查这些改动有没有让别处的表述、术语或数字变得前后不一致，有就逐处提出修正。',
      mode: 'agent',
    });
  }

  if (turn.edits.length === 0 && turn.answer.trim()) {
    out.push({
      id: 'apply',
      label: '把结论落到正文',
      prompt: '按你刚才的结论修改文档，逐处给出具体的修改建议。',
      mode: 'agent',
    });
    out.push({
      id: 'evidence',
      label: '在原文里指出依据',
      prompt: '指出支持你刚才结论的具体位置——文中的哪一段、知识库里的哪一份资料的哪一块。不要修改文档。',
      mode: 'ask',
    });
  }

  if (turn.sources.length === 0 && out.length < 3) {
    out.push({
      id: 'with-kb',
      label: '用知识库再核一遍',
      prompt: '这一轮没有检索知识库。请检索既往资料，核对刚才涉及的术语、数据与事实口径，发现不一致就逐处提出修正。',
      mode: 'agent',
    });
  }

  return out.slice(0, 3);
}
