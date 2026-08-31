import { config } from '../config.js';
import { fetchWithRetry, postJson } from '../http.js';
import { logger } from '../logger.js';
import { assertEmbeddingIndexConfig, initDb } from './db.js';

export interface Embedder {
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
  embedOne(text: string, signal?: AbortSignal): Promise<number[]>;
}

/**
 * `pdftotext` 偶尔会在损坏或字体编码特殊的 PDF 中产出孤立 UTF-16 代理项。
 * JavaScript 字符串可容纳它们，但 JSON 接收端（尤其 Python tokenizer）无法编码，
 * 会以不直观的 TextEncodeInput 错误拒绝整个 embedding 批次。逐码元修复可保留
 * 正常的代理对（如 emoji），只把不合法的单个高/低代理项替换为 U+FFFD。
 */
function sanitizeEmbeddingText(text: string): string {
  let sanitized = '';
  let changed = false;

  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        sanitized += text[i]! + text[i + 1]!;
        i += 1;
      } else {
        sanitized += '\ufffd';
        changed = true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      sanitized += '\ufffd';
      changed = true;
    } else {
      sanitized += text[i]!;
    }
  }

  if (changed) logger.warn('[embedder] 检测到 PDF 提取产生的非法 Unicode 代理项，已替换后再向量化');
  return sanitized;
}

export function createEmbedder(): Embedder {
  const { baseUrl, apiKey, model, dimensions } = config.embedding;
  const url = `${baseUrl.replace(/\/+$/, '')}/embeddings`;
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

  function buildBody(texts: string[], includeDimensions: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = { model, input: texts.map(sanitizeEmbeddingText) };
    // 仅 text-embedding-3-* 系列支持显式降维，避免第三方端点因未知字段报错
    if (includeDimensions && dimensions && /^text-embedding-3/i.test(model)) body.dimensions = dimensions;
    return body;
  }

  async function parseEmbeddingResponse(response: Response, texts: string[]): Promise<number[][]> {
    const json = (await response.json()) as { data?: Array<{ index?: number; embedding?: unknown }> };
    const data = json?.data;
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error(`[embedder] 响应缺少 data 数组: ${JSON.stringify(json).slice(0, 500)}`);
    }
    // 供应商偶尔会返回比请求条数少的批次（限流/部分失败）。不校验的话，下游按下标把
    // vectors[i] 与 chunks[i] 位置对齐，会把分块悄悄存进错误的向量——检索结果永久污染
    // 且全程不会报任何错，比直接抛错更难排查。
    if (data.length !== texts.length) {
      throw new Error(`[embedder] 响应条数（${data.length}）与请求条数（${texts.length}）不一致，拒绝按下标对齐`);
    }

    const sorted = [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = sorted.map((item) => {
      if (!Array.isArray(item.embedding)) {
        throw new Error('[embedder] 响应项缺少 embedding 向量');
      }
      const vector = item.embedding as number[];
      if (vector.length === 0 || vector.some((value) => typeof value !== 'number' || !Number.isFinite(value))) {
        throw new Error('[embedder] 响应包含空向量或非有限数值');
      }
      return vector;
    });
    const actualDimensions = vectors[0]!.length;
    if (vectors.some((vector) => vector.length !== actualDimensions)) {
      throw new Error('[embedder] 同一批响应的向量维度不一致');
    }
    initDb();
    assertEmbeddingIndexConfig(baseUrl.replace(/\/+$/, ''), model, actualDimensions);
    return vectors;
  }

  async function embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];

    const request = async (includeDimensions: boolean): Promise<number[][]> => {
      const body = buildBody(texts, includeDimensions);
      const res = await fetchWithRetry(() =>
        postJson(url, headers, body, `Embedding（${texts.length} 条）`, { timeoutMs: config.retrieval.timeoutMs, signal }),
      );
      return parseEmbeddingResponse(res, texts);
    };

    try {
      return await request(true);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        dimensions &&
        /^text-embedding-3/i.test(model) &&
        /dimensions|unsupported|unknown parameter|not supported/i.test(message)
      ) {
        logger.warn(`[embedder] Embedding 端点拒绝 dimensions 参数，重试不带降维字段 (${model})`);
        return await request(false);
      }
      throw error;
    }
  }

  return {
    embed,
    embedOne: async (text: string, signal?: AbortSignal) => (await embed([text], signal))[0],
  };
}

export const embedder = createEmbedder();
