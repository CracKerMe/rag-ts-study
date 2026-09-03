import { runAgent } from '../agent/loop.js';
import { chat } from '../services/llm.js';
import type { AgentEvent, EditProposal } from '../agent/types.js';
import type { EditCase, EditCaseResult } from './editTypes.js';

/**
 * 回放一条编辑用例：拿当初那句指令，在当初那块原文上，用**现在**的提示词/预设/模型再跑一次 Agent，
 * 看它这次提出了什么。
 *
 * 载体刻意是一份「只有这一块」的文档，而不是当时的整篇正文：
 * 整篇正文没有存快照（proposals 只存了目标块），硬去重建只能得到一份残缺的上下文；
 * 而单块载体是确定的、可复现的，正好隔离出"针对这一处，模型会怎么改"这一个变量。
 * 代价是失去了跨块上下文——所以这套指标衡量的是**局部编辑口味**，不是全文改写能力。
 */
export async function replayCase(
  editCase: EditCase,
  projectId: string,
  presetId?: string,
): Promise<{ proposals: EditProposal[]; error?: string }> {
  const proposals: EditProposal[] = [];
  const emit = (event: AgentEvent): void => {
    if (event.type === 'edit') proposals.push(event.edit);
  };

  try {
    await runAgent(
      {
        projectId,
        message: editCase.instruction,
        mode: 'agent',
        blocks: [{ id: 0, type: 'paragraph', text: editCase.blockText }],
        // 当初这处改动多半是带着选区提的；不给选区会让模型把指令理解成全文范围
        selection: editCase.blockText.trim() ? { blockIds: [0], text: editCase.blockText } : null,
        presetId,
        // 回放绝不能留下痕迹：会话/提案的持久化在 server.ts 那层（runAgent 本身不落库），
        // 但 remember_preference 会直接写 memories 表——跑一次评测就往长期记忆里塞一堆
        // 模型自说自话的"用户偏好"，下一轮评测就不是在同一个基准上跑了。
        excludeTools: ['remember_preference'],
      },
      emit,
    );
    return { proposals };
  } catch (err) {
    return { proposals, error: err instanceof Error ? err.message : String(err) };
  }
}

const JUDGE_SYSTEM = [
  '你是文档编辑质量的判定员。你要判断的只有一件事：',
  '**这次新提出的改动，与作为基准的那处改动，是不是同一个意思上的同一处修改。**',
  '',
  '判定标准：',
  '- 措辞不同但改动意图与结果实质相同 -> 相同（true）。例如"营收增长 12%"与"营收同比增长了 12%"。',
  '- 改的是同一处，但方向/结论不同 -> 不同（false）。例如一个改成 12%、另一个改成 20%。',
  '- 改的根本不是同一处内容 -> 不同（false）。',
  '- 新提案为空（这次什么都没改） -> 不同（false）。',
  '',
  '只输出一个 JSON 对象，不要有任何其他文字：',
  '{"same": true 或 false, "note": "一句话说明依据，20 字以内"}',
].join('\n');

interface JudgeVerdict {
  same: boolean;
  note: string;
}

/** 从模型输出里抠出 JSON——推理模型爱在前后加解释，也常包一层 ``` 代码围栏 */
function parseVerdict(raw: string): JudgeVerdict | null {
  const fenced = raw.replace(/```(?:json)?/gi, '').trim();
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1)) as Partial<JudgeVerdict>;
    if (typeof parsed.same !== 'boolean') return null;
    return { same: parsed.same, note: typeof parsed.note === 'string' ? parsed.note : '' };
  } catch {
    return null;
  }
}

async function judgeSame(editCase: EditCase, produced: string): Promise<JudgeVerdict | null> {
  if (!produced.trim()) return { same: false, note: '这次没有提出任何改动' };
  const user = [
    `原文：${editCase.blockText}`,
    `用户指令：${editCase.instruction}`,
    '',
    `基准改动（作为对照）：${editCase.replacement}`,
    `本次新提出的改动：${produced}`,
  ].join('\n');
  const raw = await chat([
    { role: 'system', content: JUDGE_SYSTEM },
    { role: 'user', content: user },
  ]);
  return parseVerdict(raw);
}

/**
 * 判定一条用例。
 *
 * 正例（当初被采纳）：这次还能提出等价改动才算过——提不出来就是回归。
 * 反例（当初被拒绝）：这次**不再**提出同样的改动才算过——又提一遍就是复犯。
 *
 * 判定模型给不出可解析结果时不猜，标成 error 并从指标里剔除：
 * 拿一个瞎猜的判定去算通过率，比少算几条更有害。
 */
export async function scoreCase(
  editCase: EditCase,
  projectId: string,
  presetId?: string,
): Promise<EditCaseResult> {
  const base = {
    id: editCase.id,
    verdict: editCase.verdict,
    instruction: editCase.instruction,
  };

  const { proposals, error } = await replayCase(editCase, projectId, presetId);
  if (error) {
    return { ...base, produced: '', matched: false, pass: false, note: '', error: `回放失败：${error}` };
  }

  // 单块载体上，模型可能连提几处；只要其中任意一处与基准等价就算命中
  const candidates = proposals.map((p) => p.replacement).filter((r) => r.trim());
  const produced = candidates.join(' / ');

  let matched = false;
  let note = '这次没有提出任何改动';
  if (candidates.length > 0) {
    for (const candidate of candidates) {
      let verdict: JudgeVerdict | null;
      try {
        verdict = await judgeSame(editCase, candidate);
      } catch (err) {
        return {
          ...base,
          produced,
          matched: false,
          pass: false,
          note: '',
          error: `判定失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
      if (!verdict) {
        return { ...base, produced, matched: false, pass: false, note: '', error: '判定模型未按格式输出' };
      }
      note = verdict.note;
      if (verdict.same) {
        matched = true;
        break;
      }
    }
  }

  const pass = editCase.verdict === 'accepted' ? matched : !matched;
  return { ...base, produced, matched, pass, note };
}
