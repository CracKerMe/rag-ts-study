/**
 * 选区浮窗的定位算法，从组件里抽出来做成纯函数：位置计算是这个浮窗最容易出错的部分
 * （挡正文、溢出正文栏），抽出来才能用 scripts/test-bubble-place.ts 直接断言边界。
 */

export interface BubbleAnchor {
  /** 选区首行顶边（视口坐标） */
  selTop: number;
  /** 选区末行底边（视口坐标） */
  selBottom: number;
  /** 选区水平中点 */
  centerX: number;
}

export interface BubbleRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface BubbleSize {
  width: number;
  height: number;
}

export interface BubblePlacement {
  left: number;
  top: number;
  /** 落在选区上方还是下方；下方时调用方会横向让一点，避免压住下一行行首 */
  placement: 'above' | 'below';
  /** 锚点已经滚出可视区域，调用方应该直接收起浮窗 */
  offscreen: boolean;
}

/** 浮窗与正文栏边缘、与选区之间留的空隙 */
const MARGIN = 8;
const GAP = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 正文栏边界与视口求交：正文栏被横向滚动出去时，只按还看得见的那部分算 */
function clip(bounds: BubbleRect, viewport: BubbleSize): BubbleRect {
  return {
    top: Math.max(bounds.top, 0),
    bottom: Math.min(bounds.bottom, viewport.height),
    left: Math.max(bounds.left, 0),
    right: Math.min(bounds.right, viewport.width),
  };
}

/**
 * 把浮窗放在选区上方（放不下退到下方），并保证整个浮窗都落在「正文栏 ∩ 视口」里。
 *
 * 关键点：返回的是**左上角**坐标，不是中心点。老实现返回中心点 + CSS
 * `-translate-x-1/2`，一旦浮窗比正文栏还宽，夹中心点根本夹不住两侧，就溢出了。
 */
export function placeBubble(
  anchor: BubbleAnchor,
  bounds: BubbleRect,
  size: BubbleSize,
  viewport: BubbleSize,
): BubblePlacement {
  const area = clip(bounds, viewport);

  // 锚点整个滚出可视区就没有「贴着选区」可言了，硬贴只会飘在无关内容上
  const offscreen = anchor.selBottom < area.top || anchor.selTop > area.bottom;

  const aboveTop = anchor.selTop - size.height - GAP;
  const belowTop = anchor.selBottom + GAP;
  const fitsAbove = aboveTop >= area.top + MARGIN;
  const fitsBelow = belowTop + size.height <= area.bottom - MARGIN;

  let placement: 'above' | 'below';
  if (fitsAbove) placement = 'above';
  else if (fitsBelow) placement = 'below';
  // 上下都塞不下（浮窗比可视高度还高）时，选空间大的那边再夹进去
  else placement = anchor.selTop - area.top >= area.bottom - anchor.selBottom ? 'above' : 'below';

  const top = clamp(
    placement === 'above' ? aboveTop : belowTop,
    area.top + MARGIN,
    Math.max(area.top + MARGIN, area.bottom - size.height - MARGIN),
  );

  const minLeft = area.left + MARGIN;
  const maxLeft = area.right - MARGIN - size.width;
  // 放不下就贴左边——溢出右侧总比左右都溢出、还把行首盖掉强
  const left = maxLeft >= minLeft ? clamp(anchor.centerX - size.width / 2, minLeft, maxLeft) : minLeft;

  return { left, top, placement, offscreen };
}
