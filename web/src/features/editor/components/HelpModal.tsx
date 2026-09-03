import { MOD } from "@/lib/dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const ROWS: Array<{ label: string; keys: string[] }> = [
  { label: "就地问 AI（选中文字后）", keys: [MOD, "K"] },
  { label: "查找 / 替换", keys: [MOD, "F"] },
  { label: "立即保存（正文本来就在自动保存）", keys: [MOD, "S"] },
  { label: "收起 / 展开大纲", keys: [MOD, "⇧", "O"] },
  { label: "在空段落唤起 AI", keys: ["/"] },
  { label: "在输入框里引用某份来源", keys: ["@"] },
  { label: "采纳当前改动", keys: [MOD, "↩"] },
  { label: "拒绝当前改动", keys: [MOD, "⌫"] },
  { label: "聚焦 Agent 输入框", keys: [MOD, "J"] },
  { label: "采纳自动续写", keys: ["Tab"] },
  { label: "只采纳续写的一小段", keys: [MOD, "→"] },
  { label: "手动触发自动续写", keys: ["⌥", "\\"] },
  { label: "换一条自动续写", keys: ["⌥", "]"] },
  { label: "收起 / 展开 Agent 面板", keys: [MOD, "\\"] },
  { label: "在改动之间跳转", keys: ["⇧", "⌥", "↑/↓"] },
];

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
      <DialogContent showCloseButton={false} className="w-[min(400px,100%)]">
        <DialogHeader>
          <DialogTitle>操作说明</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-0.5">
          {ROWS.map((row) => (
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
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            知道了
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
