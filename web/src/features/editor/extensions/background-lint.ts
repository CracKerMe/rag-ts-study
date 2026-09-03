import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/** 问题的成因分类：语言层来自 /lint，其余三类来自 /consistency（一致性巡检） */
export type LintIssueKind = 'language' | 'conflict' | 'glossary' | 'contradiction';

export interface LintDecoIssue {
  from: number;
  to: number;
  message: string;
  severity: 'suggestion' | 'warning';
  /** 缺省按语言层处理，兼容只发 /lint 结果的旧调用点 */
  kind?: LintIssueKind;
}

interface SetIssuesMeta {
  type: 'set';
  /** 本次检查覆盖的段落范围：落地前先清掉这个范围内的旧标注，再铺新的 */
  rangeFrom: number;
  rangeTo: number;
  issues: LintDecoIssue[];
}

interface ClearRangeMeta {
  type: 'clear-range';
  from: number;
  to: number;
}

interface ClearAllMeta {
  type: 'clear-all';
}

type LintMeta = SetIssuesMeta | ClearRangeMeta | ClearAllMeta;

export const backgroundLintPluginKey = new PluginKey<DecorationSet>('backgroundLint');

function buildDecoration(issue: LintDecoIssue): Decoration {
  const kind = issue.kind ?? 'language';
  // 两个维度分开挂 class：severity 决定下划线的轻重，kind 决定它是"写错了"还是"与资料对不上"。
  // 合成一个 class 会让"警告级的术语违规"没法既标红又标出成因。
  return Decoration.inline(issue.from, issue.to, {
    class: `lint-underline lint-${issue.severity} lint-kind-${kind}`,
    title: issue.message,
  });
}

/**
 * 后台增量校对的展示层：只负责"把一批 issue 铺成装饰、随文档编辑正确漂移"，
 * 触发时机、防抖、请求 /lint 全部交给外面的 BackgroundLint 控制器（背后是同一套
 * "决策在 JS 类里、ProseMirror 插件只管渲染"的分工，与 AiCompletion 的幽灵文字一致）。
 *
 * 装饰通过 tr.mapping 自动跟着别处的编辑走位；只有「本次检查覆盖的段落范围」会在
 * 落地新结果前被清空重铺，避免同一段旧结果与新结果重叠残留。
 */
export const BackgroundLint = Extension.create({
  name: 'backgroundLint',

  addCommands() {
    return {
      setLintIssues:
        (rangeFrom: number, rangeTo: number, issues: LintDecoIssue[]) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(backgroundLintPluginKey, { type: 'set', rangeFrom, rangeTo, issues } as SetIssuesMeta));
          return true;
        },
      clearLintRange:
        (from: number, to: number) =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(backgroundLintPluginKey, { type: 'clear-range', from, to } as ClearRangeMeta));
          return true;
        },
      clearAllLint:
        () =>
        ({ tr, dispatch }) => {
          if (dispatch) dispatch(tr.setMeta(backgroundLintPluginKey, { type: 'clear-all' } as ClearAllMeta));
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: backgroundLintPluginKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, prev) {
            let set = prev.map(tr.mapping, tr.doc);
            const meta = tr.getMeta(backgroundLintPluginKey) as LintMeta | undefined;
            if (meta?.type === 'clear-all') return DecorationSet.empty;
            if (meta?.type === 'clear-range') {
              set = set.remove(set.find(meta.from, meta.to));
              return set;
            }
            if (meta?.type === 'set') {
              set = set.remove(set.find(meta.rangeFrom, meta.rangeTo));
              set = set.add(tr.doc, meta.issues.map(buildDecoration));
              return set;
            }
            return set;
          },
        },
        props: {
          decorations(state) {
            return backgroundLintPluginKey.getState(state) ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    backgroundLint: {
      setLintIssues: (rangeFrom: number, rangeTo: number, issues: LintDecoIssue[]) => ReturnType;
      clearLintRange: (from: number, to: number) => ReturnType;
      clearAllLint: () => ReturnType;
    };
  }
}
