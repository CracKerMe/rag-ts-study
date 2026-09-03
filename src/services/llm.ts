import { config } from '../config.js';
import { fetchWithRetry, postJson, readSSE } from '../http.js';

export interface ToolCall {
  id: string;
  name: string;
  /** 原始 JSON 字符串参数（可能是模型拼接出来的，调用方负责解析容错） */
  arguments: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** assistant 发起的工具调用 */
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  /** role=tool 时，对应的 tool_call id */
  tool_call_id?: string;
  /** role=tool 时的工具名（部分网关要求） */
  name?: string;
}

/** OpenAI 兼容的函数工具定义 */
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface StreamOptions {
  onToken?: (token: string) => void;
  /**
   * 推理模型（如 deepseek 系列）会先流式吐 `reasoning_content` 再给正式内容或工具调用。
   * 单独回调出来，UI 才能在长时间"思考"期间显示进展，而不是一片空白。
   */
  onReasoning?: (token: string) => void;
  /** 上游返回 usage 时回调（需要网关支持 stream_options.include_usage）；轨迹据此记录 token 消耗 */
  onUsage?: (usage: TokenUsage) => void;
  signal?: AbortSignal;
  /** 覆盖 config.llm.* 里的对应字段；缺省沿用全局配置。供 Agent 预设按项目定制模型/参数使用 */
  model?: string | null;
  temperature?: number | null;
  maxTokens?: number | null;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ToolStreamResult {
  content: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage?: TokenUsage;
}

function endpoint(): { url: string; headers: Record<string, string> } {
  const { baseUrl, apiKey } = config.llm;
  const url = `${baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return { url, headers };
}

async function ensureOk(res: Response): Promise<void> {
  if (res.ok) return;
  const body = await res.text().catch(() => '');
  throw new Error(`[llm] 请求失败 (HTTP ${res.status}): ${body.slice(0, 500)}`);
}

/** 流式对话：逐 token 回调，返回完整回答文本 */
export async function streamChat(messages: ChatMessage[], opts: StreamOptions = {}): Promise<string> {
  const { url, headers } = endpoint();
  const { model, temperature, maxTokens } = config.llm;
  // include_usage 让上游在流末尾多发一条只带 usage 的 chunk（choices 为空数组）：
  // 不订阅 onUsage 的调用方读不到它，行为与之前完全一致。
  const body = { model, messages, stream: true, temperature, max_tokens: maxTokens, stream_options: { include_usage: true } };

  const res = await fetchWithRetry(() => fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: opts.signal }));
  await ensureOk(res);

  let full = '';
  for await (const data of readSSE(res, config.agent.llmIdleTimeoutMs)) {
    let json: {
      choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    try {
      json = JSON.parse(data);
    } catch {
      continue;
    }
    if (json?.usage) {
      opts.onUsage?.({
        promptTokens: json.usage.prompt_tokens ?? 0,
        completionTokens: json.usage.completion_tokens ?? 0,
        totalTokens: json.usage.total_tokens ?? 0,
      });
    }
    const reasoning = json?.choices?.[0]?.delta?.reasoning_content;
    if (typeof reasoning === 'string' && reasoning) opts.onReasoning?.(reasoning);
    const delta = json?.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta) {
      full += delta;
      opts.onToken?.(delta);
    }
  }
  return full;
}

interface DeltaPayload {
  content?: string;
  reasoning_content?: string;
  tool_calls?: StreamToolDelta[];
}

interface StreamToolDelta {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

/**
 * 带工具调用的流式对话（Agent 主循环的底座）。
 *
 * OpenAI 兼容协议下，tool_calls 是按 `index` 分片流式下发的：
 * 首片带 `id` 与 `function.name`，后续片只带 `function.arguments` 的增量字符串。
 * 这里按 index 归并成完整的 ToolCall 列表；同时把 assistant 的自然语言内容逐 token 回调出去。
 */
export async function streamChatWithTools(
  messages: ChatMessage[],
  tools: ToolDefinition[],
  opts: StreamOptions = {},
): Promise<ToolStreamResult> {
  const { url, headers } = endpoint();
  const model = opts.model || config.llm.model;
  const temperature = opts.temperature ?? config.llm.temperature;
  const maxTokens = opts.maxTokens ?? config.llm.maxTokens;
  const body: Record<string, unknown> = {
    model,
    messages,
    stream: true,
    temperature,
    max_tokens: maxTokens,
    stream_options: { include_usage: true },
  };
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  const res = await fetchWithRetry(() => fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: opts.signal }));
  await ensureOk(res);

  let content = '';
  let finishReason = '';
  let usage: TokenUsage | undefined;
  const partials = new Map<number, { id: string; name: string; args: string }>();

  for await (const data of readSSE(res, config.agent.llmIdleTimeoutMs)) {
    let json: {
      choices?: Array<{ delta?: DeltaPayload; finish_reason?: string | null }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    try {
      json = JSON.parse(data);
    } catch {
      continue;
    }
    // 带 usage 的最后一条 chunk 通常 choices 为空数组，需单独接住
    if (json?.usage) {
      usage = {
        promptTokens: json.usage.prompt_tokens ?? 0,
        completionTokens: json.usage.completion_tokens ?? 0,
        totalTokens: json.usage.total_tokens ?? 0,
      };
    }
    const choice = json?.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;

    const reasoning = choice.delta?.reasoning_content;
    if (typeof reasoning === 'string' && reasoning) opts.onReasoning?.(reasoning);

    const text = choice.delta?.content;
    if (typeof text === 'string' && text) {
      content += text;
      opts.onToken?.(text);
    }

    for (const tc of choice.delta?.tool_calls ?? []) {
      const idx = tc.index ?? 0;
      const slot = partials.get(idx) ?? { id: '', name: '', args: '' };
      if (tc.id) slot.id = tc.id;
      if (tc.function?.name) slot.name = tc.function.name;
      if (tc.function?.arguments) slot.args += tc.function.arguments;
      partials.set(idx, slot);
    }
  }

  const toolCalls: ToolCall[] = [...partials.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([idx, slot], i) => ({
      id: slot.id || `call_${idx}_${i}`,
      name: slot.name,
      arguments: slot.args || '{}',
    }))
    .filter((c) => c.name);

  return { content, toolCalls, finishReason, usage };
}

/** 非流式对话：一次性返回完整回答 */
export async function chat(messages: ChatMessage[]): Promise<string> {
  const { url, headers } = endpoint();
  const { model, temperature, maxTokens } = config.llm;
  const body = { model, messages, stream: false, temperature, max_tokens: maxTokens };

  const res = await fetchWithRetry(() => postJson(url, headers, body, 'LLM chat'));
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json?.choices?.[0]?.message?.content ?? '';
}

export interface CompletionOptions {
  /** 续写只要一小段，单独给上限，避免走 LLM_MAX_TOKENS 那个为长回答准备的额度 */
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
  /**
   * 覆盖模型。默认走 LLM_FAST_MODEL（未配置时即主模型）——complete 的调用方
   * 全是高频短任务（续写 / 校对 / 巡检 / 查询改写），拿主模型跑纯属浪费额度，
   * 而且慢下来会直接伤交互。需要更强判断力的调用点显式传 model 覆盖。
   */
  model?: string;
}

/**
 * 短文本补全：非流式、可中断、低 token 上限。
 *
 * 行内续写是"打字间隙里跑一次"的交互，用户随时会继续敲键盘把它作废，
 * 所以这里既不流式（一小段没必要），也必须支持 abort（否则废弃的请求会一直占额度）。
 */
export async function complete(messages: ChatMessage[], opts: CompletionOptions = {}): Promise<string> {
  const { url, headers } = endpoint();
  const body = {
    model: opts.model ?? config.llm.fastModel,
    messages,
    stream: false,
    temperature: opts.temperature ?? 0.4,
    max_tokens: opts.maxTokens ?? 80,
  };

  const res = await fetchWithRetry(() => fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: opts.signal }));
  await ensureOk(res);
  const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json?.choices?.[0]?.message?.content ?? '';
}
