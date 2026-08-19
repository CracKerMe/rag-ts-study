import { complete, type ChatMessage } from './services/llm.js';

export interface CompleteInput {
  /** 光标之前的正文（调用方已截断到合理长度） */
  before: string;
  /** 当前段落所属的最近标题，帮模型判断这段在写什么 */
  heading?: string;
  signal?: AbortSignal;
}

/** 续写长度上限：行内幽灵文字太长会盖住正文，也会让人不敢按 Tab */
const MAX_CHARS = 60;

const SYSTEM = [
  '你是文档编辑器里的行内续写助手。用户的光标停在一个段落的末尾，你要接着往下写。',
  '规则：',
  '1. 只输出续写的内容本身，不要复述已有文字，不要解释，不要加引号或 Markdown 标记。',
  '2. 最多写一句话（约 30 字以内），能自然收尾就收尾，不要展开成一整段。',
  '3. 与上文保持同一语言、同一人称、同一语气。',
  '4. 如果上文刚好是一句完整的话，就另起一句自然承接；如果上文是半句，就把这半句补完。',
  '5. 如果上文信息太少、无法合理续写，输出空字符串。',
].join('\n');

/**
 * 清洗模型输出，让它能安全地当作行内幽灵文字插进段落里。
 *
 * 模型经常会带上包裹引号、代码块围栏，或者不听话地重复一遍原文；
 * 这些在"直接插入光标处"的场景下都是破坏性的，必须在服务端就削掉。
 */
export function sanitizeCompletion(raw: string, before: string): string {
  let text = raw.replace(/```[a-z]*\n?/gi, '').trim();
  // 整体被引号包住时脱掉一层
  const quoted = /^([「『"'“‘])([\s\S]+)([」』"'”’])$/.exec(text);
  if (quoted) text = quoted[2].trim();
  // 只取第一行：多段续写不适合行内展示
  text = text.split(/\r?\n/)[0].trim();
  if (!text) return '';

  // 模型把原文抄了一遍再续写时，去掉重复的前缀
  const tail = before.slice(-40).trim();
  if (tail && text.startsWith(tail)) text = text.slice(tail.length).trim();

  if (text.length > MAX_CHARS) {
    // 超长时在最近的句末标点处截断，截不到就硬截
    const cut = text.slice(0, MAX_CHARS);
    const stop = Math.max(...['。', '！', '？', '；', '.', '!', '?', ';'].map((p) => cut.lastIndexOf(p)));
    text = stop > 8 ? cut.slice(0, stop + 1) : cut;
  }

  // 上文末尾已有空白时不要再带一个前导空格，否则接出来是双空格
  if (/\s$/.test(before)) text = text.replace(/^\s+/, '');
  return text;
}

/** 生成一小段行内续写；无法续写时返回空串 */
export async function completeInline(input: CompleteInput): Promise<string> {
  const before = input.before.slice(-1200);
  if (before.trim().length < 4) return '';

  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content:
        (input.heading ? `当前小节标题：${input.heading}\n\n` : '') +
        `光标之前的正文：\n${before}\n\n请续写（只输出续写内容）：`,
    },
  ];

  // 推理模型（如 deepseek）在给出正式回答前会先流式吐一段 reasoning_content，
  // 这段思考本身也占 max_tokens 预算——实测这条提示词平均要消耗 60~120 个推理 token，
  // 预算给到 80 时经常整段额度都耗在思考上，content 字段最终只剩几个字甚至是空的。
  // 220 留出了"思考 + 一句话续写"的余量，sanitizeCompletion 仍会把结果收在 60 字以内。
  const raw = await complete(messages, { maxTokens: 220, temperature: 0.4, signal: input.signal });
  return sanitizeCompletion(raw, before);
}
