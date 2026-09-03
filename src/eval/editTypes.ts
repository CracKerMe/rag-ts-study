/**
 * 编辑质量评测的类型。
 *
 * 与检索评测（types.ts）刻意分开：检索评测的 gold 是「哪一块该被召回」，客观可判；
 * 编辑评测的 gold 是「这个用户当时接受/拒绝了什么」，是一份**口味基线**而非标准答案。
 * 两者的指标含义不同，混在一个 EvalCase 里会让人误以为它们可比。
 */

/** 一条编辑评测用例：由用户真实的 Accept / Reject 沉淀而来 */
export interface EditCase {
  /** 沿用原提案 id，便于回到 proposals 表追溯 */
  id: string;
  /** 产出这条提案的那一轮用户指令 */
  instruction: string;
  /** 提案落在哪一块的原文（评测时据此重建一份单块文档作为回放载体） */
  blockText: string;
  kind: 'replace' | 'insert' | 'delete';
  /** replace 时的精确匹配片段 */
  find?: string;
  /** Agent 当初给出的新文 */
  replacement: string;
  /** Agent 当初给出的理由 */
  reason: string;
  /**
   * 人的判断：accepted 是正例（这样改是对的，回归时应该还能提出等价改动），
   * rejected 是反例（这样改不对，回归时不该再犯）。
   */
  verdict: 'accepted' | 'rejected';
  /** 拒绝理由（仅反例，且用户填了才有）——它是反例里信息量最大的部分 */
  rejectReason?: string;
  /** 产出这条提案的预设，便于按预设分组看指标 */
  presetId?: string;
  createdAt: number;
}

export interface EditDataset {
  projectId: string;
  projectName?: string;
  generatedAt: string;
  cases: EditCase[];
}

/** 判定一条用例的结果 */
export interface EditCaseResult {
  id: string;
  verdict: 'accepted' | 'rejected';
  instruction: string;
  /** 回放这一轮时 Agent 实际提出的新文（没提出任何改动时为空） */
  produced: string;
  /** 正例：是否重新提出了语义等价的改动；反例：是否又犯了同一处被拒绝的改动 */
  matched: boolean;
  /** 判定通过还是失败：正例要 matched，反例要 !matched */
  pass: boolean;
  /** 判定模型给出的一句话依据 */
  note: string;
  /** 回放本身失败（Agent 报错 / 判定模型不可用）时记下原因，这类用例不计入指标 */
  error?: string;
}

export interface EditReport {
  projectId: string;
  projectName?: string;
  dataset: string;
  model: string;
  presetId?: string;
  results: EditCaseResult[];
  /** 参与指标计算的用例数（回放失败的已剔除） */
  total: number;
  /** 正例：回归命中率——当初被采纳的改动，现在还能不能提出来。越高越好 */
  positives: number;
  regressionRate: number;
  /** 反例：复犯率——当初被拒绝的改动，现在还犯不犯。越低越好 */
  negatives: number;
  repeatRate: number;
  /** 回放失败、未计入指标的用例数 */
  skipped: number;
}
