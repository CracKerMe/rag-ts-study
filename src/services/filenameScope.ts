import { basename } from 'node:path';
import { logger } from '../logger.js';
import { initDb, listDocumentsIn, type DocumentRow } from './db.js';

/**
 * 「用文件名找文档」的前置解析。
 *
 * 向量库里只有 docId 与正文，文件名一个字都没进去——BM25 只搜 `text`、向量也只由正文生成，
 * 所以拿文件名当 query 是召回不到对应文档的（正文里恰好写了同样的字才会命中，那是巧合）。
 * 文件名是业务属性，就该在业务层解决：先拿 query 去 SQLite 的 documents 表匹配文件名，
 * 命中了就把这次检索限定在这几份文档里，再走正常的向量/混合检索。
 */

/** 命中片段的最小长度。太短（「项目」「报告」）满大街都是，不足以说明用户在指某份文档 */
const MIN_MATCH_CHARS = 4;

/**
 * 纯数字/标点的片段要更长才算数：年份（2026）、月份这种四位数字太容易在 query 里出现，
 * 拿它去匹配「20260810 T项目周报.docx」会把整个检索范围错误地缩到这一份文档上。
 * 而真正靠编号指认文档的场景（arXiv 号 2608.09867v1）片段本来就长，不受影响。
 */
const MIN_NUMERIC_MATCH_CHARS = 8;

export interface FilenameMatch {
  docId: string;
  filename: string;
  /** query 与文件名重合的最长片段，用于日志与排序 */
  matched: string;
}

/**
 * 已知的文档扩展名。刻意列全（含当前不支持入库、但用户可能打进 query 的格式）：
 * 这份表只用来「认出后缀并剔掉」，不参与能不能入库的判断（那是 services/document.ts 的事）。
 */
const KNOWN_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.wps',
  '.rtf',
  '.odt',
  '.md',
  '.markdown',
  '.txt',
  '.html',
  '.htm',
  '.ppt',
  '.pptx',
  '.key',
  '.xls',
  '.xlsx',
  '.csv',
  '.epub',
]);

/** 匹配 query 里出现的扩展名：后面必须不是字母数字，避免把「.mdx」的前半截当成「.md」剔掉 */
const EXTENSION_IN_TEXT = new RegExp(
  `(${[...KNOWN_EXTENSIONS].map((ext) => ext.replace('.', '\\.')).join('|')})(?![a-z0-9])`,
  'gi',
);

/**
 * 只在「确实命中已知后缀」时才剔除，不能拿 node:path 的 extname 一刀切——它会把最后一个点
 * 后面的任何东西都当扩展名，`方案.v2`、`2608.09867v1` 这类名字会被砍掉有意义的尾巴。
 */
function stripKnownExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return name;
  return KNOWN_EXTENSIONS.has(name.slice(dot).toLowerCase()) ? name.slice(0, dot) : name;
}

/** 去掉路径与已知扩展名：CLI 入库的文件名是整条路径，用户不会把路径打进 query */
function stemOf(filename: string): string {
  // 兼容 Windows 风格路径：basename 在 POSIX 上不认反斜杠
  const name = basename(filename.replace(/\\/g, '/'));
  return stripKnownExtension(name) || name;
}

/** 最长公共子串（连续），返回重合的那一段 */
function longestCommonSubstring(a: string, b: string): string {
  if (!a || !b) return '';
  // 滚动一维 DP：dp[j] = 以 a[i]、b[j] 结尾的公共后缀长度
  let dp = new Array<number>(b.length + 1).fill(0);
  let bestLen = 0;
  let bestEnd = 0;
  for (let i = 1; i <= a.length; i++) {
    const next = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      next[j] = dp[j - 1]! + 1;
      if (next[j]! > bestLen) {
        bestLen = next[j]!;
        bestEnd = i;
      }
    }
    dp = next;
  }
  return a.slice(bestEnd - bestLen, bestEnd);
}

function isStrongEnough(matched: string): boolean {
  if (matched.length >= MIN_NUMERIC_MATCH_CHARS) return true;
  if (matched.length < MIN_MATCH_CHARS) return false;
  // 含至少一个「有信息量」的字符（中日韩文字或字母）才算短片段也能指认文档
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}a-zA-Z]/u.test(matched);
}

/** 找出 query 里提到了哪些已入库文档（按重合片段从长到短） */
export function matchDocumentsByFilename(query: string, projectIds: string[], docs?: DocumentRow[]): FilenameMatch[] {
  // query 里的扩展名同样剔掉：用户可能写「周报.doc」而库里存的是 .docx，
  // 也可能写「报告.MD」——后缀不该影响这份文档能不能被认出来
  const q = query.toLowerCase().replace(EXTENSION_IN_TEXT, '').trim();
  if (!q) return [];
  initDb();
  const rows = docs ?? listDocumentsIn(projectIds);

  const matches: FilenameMatch[] = [];
  for (const row of rows) {
    if (!row.filename) continue;
    // 两侧都剥掉扩展名再比。扩展名绝不能参与匹配：「.docx」「.markdown」本身就够长，
    // 留着会让一句「xxx.pdf 讲了什么」把库里所有 PDF 都算成命中。
    const matched = longestCommonSubstring(q, stemOf(row.filename).toLowerCase());
    if (isStrongEnough(matched)) matches.push({ docId: row.docId, filename: row.filename, matched });
  }
  return matches.sort((a, b) => b.matched.length - a.matched.length);
}

/**
 * 把文件名匹配的结果收敛成一次检索的文档白名单。
 *
 * - 没匹配到：返回调用方原本的范围，行为与之前完全一致
 * - 匹配到了：与调用方给的范围取交集——「来源」面板里没勾选的文档，不能因为 query
 *   里提了个名字就被偷偷放回检索范围
 * - 交集为空：说明用户提到的文档正好是被禁用的那份，此时尊重面板的选择，不做收窄
 */
export function narrowByFilename(
  query: string,
  projectIds: string[],
  docIds: string[] | undefined,
): { docIds: string[] | undefined; matches: FilenameMatch[] } {
  const matches = matchDocumentsByFilename(query, projectIds);
  if (matches.length === 0) return { docIds, matches: [] };

  const matchedIds = matches.map((m) => m.docId);
  const scoped = docIds ? matchedIds.filter((id) => docIds.includes(id)) : matchedIds;
  if (scoped.length === 0) return { docIds, matches: [] };

  logger.debug(
    `[retrieve] query 命中文件名，检索范围收窄到 ${scoped.length} 份文档：${matches
      .filter((m) => scoped.includes(m.docId))
      .map((m) => `${basename(m.filename)}（匹配「${m.matched}」）`)
      .join('、')}`,
  );
  return { docIds: scoped, matches };
}

/** 剥掉文件名后残留的空壳标点：《》「」引号括号本来是包着文件名的，留着只会干扰分词 */
const EMPTY_WRAPPERS = /[《》〈〉「」『』“”"'（）()\[\]【】]/g;

/** 剩下的内容还够不够检索：至少要有两个有信息量的字符，否则等于把 query 删空了 */
function hasSearchableContent(text: string): boolean {
  const informative = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}a-zA-Z0-9]/gu);
  return (informative?.length ?? 0) >= 2;
}

/**
 * 把已经用于收窄检索范围的文件名片段从 query 里剔掉。
 *
 * 文件名一旦命中就已经完成了它的使命——检索范围被限定到那几份文档了。此时若还把它留在
 * 检索式里，就是纯噪声：像「2608.09867v1」这种编号会主导 embedding，让 query 向量偏向
 * 「数字密集」的分块（附录里的数值表格、带年份与页码的参考文献），真正回答问题的正文
 * 反而排不进 topK；BM25 那一路同样会被这些数字带偏。
 *
 * 剥完若没剩下可检索的内容（用户就只打了个文件名），退回原 query——那种问法本来就只能靠
 * 文件名定位，没有别的语义可用。
 */
export function stripFilenameMentions(query: string, matches: FilenameMatch[]): string {
  if (matches.length === 0) return query;

  let out = query;
  for (const { matched } of matches) {
    // matched 取自小写化后的 query，原串大小写可能不同，按位置逐个剔除而不是直接 replace
    for (;;) {
      const at = out.toLowerCase().indexOf(matched);
      if (at < 0) break;
      out = `${out.slice(0, at)} ${out.slice(at + matched.length)}`;
    }
  }
  const stripped = out.replace(EXTENSION_IN_TEXT, ' ').replace(EMPTY_WRAPPERS, ' ').replace(/\s+/g, ' ').trim();
  return hasSearchableContent(stripped) ? stripped : query;
}
