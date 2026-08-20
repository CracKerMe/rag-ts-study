import type { EditProposal } from '@/types/agent';

function clip(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** 提案的 before/after 片段展示——从 TurnCard 的 EditCard 抽出，供审阅卡片与「编辑历史」列表共用 */
export function DiffSnippet({ edit, max = 220 }: { edit: EditProposal; max?: number }) {
  const before = edit.kind === 'insert' ? '' : (edit.find ?? edit.blockText);
  const after = edit.kind === 'delete' ? '' : edit.replacement;
  return (
    <>
      {before && (
        <div className="mb-1 break-words rounded-md bg-ed-diff-del-bg px-2 py-[5px] text-[11.5px] leading-[1.6] text-ed-diff-del-text line-through decoration-ed-diff-del-line">
          {clip(before, max)}
        </div>
      )}
      {after && <div className="mb-1 break-words rounded-md bg-ed-diff-add-bg px-2 py-[5px] text-[11.5px] leading-[1.6] text-ed-diff-add-text">{clip(after, max)}</div>}
    </>
  );
}
