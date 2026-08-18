import { config } from '../config.js';
import { postJson } from '../http.js';

export interface Embedder {
  embed(texts: string[]): Promise<number[][]>;
  embedOne(text: string): Promise<number[]>;
}

export function createEmbedder(): Embedder {
  const { baseUrl, apiKey, model, dimensions } = config.embedding;
  const url = `${baseUrl.replace(/\/+$/, '')}/embeddings`;
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

  async function embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];

    const body: Record<string, unknown> = { model, input: texts };
    // 仅 text-embedding-3-* 系列支持显式降维，避免第三方端点因未知字段报错
    if (dimensions && /^text-embedding-3/i.test(model)) body.dimensions = dimensions;

    const res = await postJson(url, headers, body, `Embedding（${texts.length} 条）`);
    const json = (await res.json()) as { data?: Array<{ index?: number; embedding?: unknown }> };
    const data = json?.data;
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error(`[embedder] 响应缺少 data 数组: ${JSON.stringify(json).slice(0, 500)}`);
    }

    const sorted = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    return sorted.map((item) => {
      if (!Array.isArray(item.embedding)) {
        throw new Error('[embedder] 响应项缺少 embedding 向量');
      }
      return item.embedding as number[];
    });
  }

  return {
    embed,
    embedOne: async (text: string) => (await embed([text]))[0],
  };
}

export const embedder = createEmbedder();
