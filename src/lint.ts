import { complete, type ChatMessage } from './services/llm.js';
import { buildProjectContextPrompt } from './services/db.js';
import { logger } from './logger.js';

export interface LintInput {
  /** 待检查的一个自然段（不是全文——后台校对按段增量跑，不做整篇一次性检查） */
  text: string;
  heading?: string;
  projectId?: string;
  signal?: AbortSignal;
}

export interface LintIssue {
  /** 问题所在的原文原样子串，前端用 indexOf 在段落里定位下划线范围；必须是 text 里逐字能找到的片段 */
  quote: string;
  message: string;
  severity: 'suggestion' | 'warning';
}

const MAX_ISSUES = 5;
const MAX_CHARS = 1200;

const SYSTEM = [
  '你是文档编辑器里的后台校对助手。你会收到正文中的一个自然段，找出其中明显的问题：错别字、语病、',
  '标点误用、数字或单位不一致、前后矛盾的表述。',
  '规则：',
  '1. 只标出你有把握的问题，模棱两可、纯风格偏好的地方不要标。没有问题就返回空数组。',
  `2. 最多给 ${MAX_ISSUES} 条，优先给最明显的。`,
  '3. quote 字段必须是原文中逐字出现的一段连续文字（不超过 20 字），用于定位，不要改写或省略。',
  '4. message 一句话说清问题和建议，10~30 字。',
  '5. severity：明显错误（错别字/语病）用 warning，风格类建议用 suggestion。',
  '6. 只输出 JSON，格式为 {"issues":[{"quote":"...","message":"...","severity":"warning"}]}，不要任何其他文字。',
].join('\n');

function parseIssues(raw: string, text: string): LintIssue[] {
  let jsonText = raw.trim();
  const fence = /```(?:json)?\n?([\s\S]*?)```/.exec(jsonText);
  if (fence) jsonText = fence[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  const list = (parsed as { issues?: unknown })?.issues;
  if (!Array.isArray(list)) return [];
  const issues: LintIssue[] = [];
  for (const item of list) {
    if (issues.length >= MAX_ISSUES) break;
    const quote = typeof (item as { quote?: unknown })?.quote === 'string' ? (item as { quote: string }).quote : '';
    const message = typeof (item as { message?: unknown })?.message === 'string' ? (item as { message: string }).message : '';
    const severity = (item as { severity?: unknown })?.severity === 'warning' ? 'warning' : 'suggestion';
    // quote 必须能在原文里逐字找到，找不到就是模型编的位置，直接丢弃——总比划错地方强
    if (!quote || !message || !text.includes(quote)) continue;
    issues.push({ quote, message, severity });
  }
  return issues;
}

/** 对一个自然段做一次校对；段落太短、模型没发现问题，或输出解析失败都返回空数组 */
export async function lintParagraph(input: LintInput): Promise<LintIssue[]> {
  const text = input.text.trim().slice(0, MAX_CHARS);
  if (text.length < 20) return [];

  const projectContext = input.projectId ? buildProjectContextPrompt(input.projectId) : '';
  const messages: ChatMessage[] = [
    { role: 'system', content: projectContext ? `${SYSTEM}\n\n${projectContext}` : SYSTEM },
    {
      role: 'user',
      content: (input.heading ? `所属小节标题：${input.heading}\n\n` : '') + `待检查段落：\n${text}`,
    },
  ];

  try {
    const raw = await complete(messages, { maxTokens: 500, temperature: 0.2, signal: input.signal });
    return parseIssues(raw, text);
  } catch (err) {
    logger.error(`[lint] 校对失败：${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
