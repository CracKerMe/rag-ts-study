import { MOD } from "@/lib/dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface Row {
  label: string;
  keys: string[];
}

/** AI / 导航类：这套编辑器自己的键位 */
const AI_ROWS: Row[] = [
  { label: "就地问 AI（选中文字后）", keys: [MOD, "⇧", "K"] },
  { label: "在空段落唤起 AI", keys: ["/"] },
  { label: "在输入框里引用某份来源", keys: ["@"] },
  { label: "采纳当前改动", keys: [MOD, "↩"] },
  { label: "拒绝当前改动", keys: [MOD, "⌫"] },
  { label: "在改动之间跳转", keys: ["⇧", "⌥", "↑/↓"] },
  { label: "采纳自动续写", keys: ["Tab"] },
  { label: "只采纳续写的一小段", keys: [MOD, "→"] },
  { label: "手动触发自动续写", keys: ["⌥", "\\"] },
  { label: "换一条自动续写", keys: ["⌥", "]"] },
  { label: "聚焦 Agent 输入框", keys: [MOD, "J"] },
  { label: "收起 / 展开 Agent 面板", keys: [MOD, "\\"] },
  { label: "收起 / 展开大纲", keys: [MOD, "⇧", "O"] },
  { label: "查找 / 替换", keys: [MOD, "F"] },
  { label: "立即保存（正文本来就在自动保存）", keys: [MOD, "S"] },
];

/**
 * 排版类：这些一直都能用（Tiptap 自带），只是从来没写在任何地方，
 * 用户只能靠猜。列出来是这次「顺手度」整治的一部分。
 */
const FORMAT_ROWS: Row[] = [
  { label: "加粗 / 斜体 / 下划线", keys: [MOD, "B / I / U"] },
  { label: "删除线", keys: [MOD, "⇧", "X"] },
  { label: "行内代码", keys: [MOD, "E"] },
  { label: "插入 / 编辑链接", keys: [MOD, "K"] },
  { label: "正文 / 标题 1-3", keys: [MOD, "⌥", "0 / 1 / 2 / 3"] },
  { label: "无序列表 / 有序列表", keys: [MOD, "⇧", "8 / 7"] },
  { label: "任务清单", keys: [MOD, "⇧", "9"] },
  { label: "引用块", keys: [MOD, "⇧", "B"] },
  { label: "代码块", keys: [MOD, "⌥", "C"] },
  { label: "列表升级 / 降级", keys: ["Tab", "⇧Tab"] },
  { label: "左 / 中 / 右 / 两端对齐", keys: [MOD, "⇧", "L / E / R / J"] },
  { label: "高亮", keys: [MOD, "⇧", "H"] },
  { label: "粘贴为纯文本", keys: [MOD, "⇧", "V"] },
  { label: "撤销 / 重做", keys: [MOD, "Z", "⇧Z"] },
];

function Section({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <>
      <div className="sticky top-0 z-[1] bg-ed-panel pb-1 pt-3 text-[11.5px] font-bold text-ed-text-secondary first:pt-0">
        {title}
      </div>
      <div className="flex flex-col gap-0.5">
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex items-center justify-between gap-4 border-b border-ed-border py-2 text-[13px] text-ed-text last:border-b-0"
          >
            <span>{row.label}</span>
            <span className="inline-flex flex-none items-center gap-[3px]">
              {row.keys.map((k, i) => (
                <kbd
                  key={i}
                  className="rounded border border-b-2 border-ed-border bg-ed-panel-sunk px-1.5 py-0.5 font-sans text-[11.5px] text-ed-text-secondary"
                >
                  {k}
                </kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </>
  );
}

/** 顶栏「?」触发的操作说明弹窗：纯展示、无输入。 */
export function HelpModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent showCloseButton={false} className="w-[min(460px,100%)]">
        <DialogHeader>
          <DialogTitle>操作说明</DialogTitle>
        </DialogHeader>
        <div className="max-h-[62vh] overflow-y-auto pr-1">
          <Section title="AI 与导航" rows={AI_ROWS} />
          <Section title="排版" rows={FORMAT_ROWS} />
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
