import {
  hasRunningContent,
  renderRunningText,
  type RunningBox,
  type RunningContext,
} from '@/features/editor/lib/running-head';

/**
 * 纸张上的一条页眉或页脚：左中右三格，字段变量在这里求值。
 *
 * 布局（三格网格 / 字号 / 颜色 / 分隔线）全部来自 buildPageSetupCss 注入的
 * `.ed-paper > .ed-run-header` 规则——和导出 HTML 用的是同一份编译产物，
 * 这样「屏幕上什么样，导出就什么样」才不是靠两处各写一遍来维持。
 */
export function RunningHead({
  box,
  kind,
  context,
}: {
  box: RunningBox;
  kind: 'header' | 'footer';
  context: RunningContext;
}) {
  if (!hasRunningContent(box)) return null;
  return (
    <div className={`ed-paper-running ed-run-${kind}`}>
      {(['left', 'center', 'right'] as const).map((slot) => (
        <span key={slot} className={`ed-run-${slot}`}>
          {renderRunningText(box[slot], context)}
        </span>
      ))}
    </div>
  );
}
