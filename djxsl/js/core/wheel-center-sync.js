// djxsl/js/core/wheel-center-sync.js
// 零 DOM 依赖的手机端选曲列表滚轮居中几何计算模块（纯函数，可独立单元测试）

/**
 * 在垂直滚动容器内找出距离视口垂直中心最近的曲目项。
 * @param {number} containerCenterY 容器视口垂直中心坐标（任意一致坐标系）
 * @param {Array<{ id: number | string, top: number, height: number }>} itemBounds 各条目边界列表
 * @returns {{ index: number, id: number | string, distance: number } | null}
 */
export function findCenteredItemIndex(containerCenterY, itemBounds) {
  if (!Number.isFinite(containerCenterY) || !Array.isArray(itemBounds) || itemBounds.length === 0) {
    return null;
  }
  let best = null;
  for (let i = 0; i < itemBounds.length; i += 1) {
    const item = itemBounds[i];
    if (!item) continue;
    const top = Number(item.top);
    const height = Number(item.height);
    if (!Number.isFinite(top) || !Number.isFinite(height) || height < 0) continue;
    const itemCenter = top + height / 2;
    const distance = Math.abs(itemCenter - containerCenterY);
    if (!best || distance < best.distance) {
      best = { index: i, id: item.id, distance };
    }
  }
  return best;
}

/**
 * 计算令指定条目在容器内垂直居中所需的 scrollTop，并钳位到合法范围。
 * @param {{ containerClientHeight: number, itemOffsetTop: number, itemOffsetHeight: number, maxScrollTop: number }} params
 * @returns {number}
 */
export function computeCenterScrollTop({
  containerClientHeight,
  itemOffsetTop,
  itemOffsetHeight,
  maxScrollTop,
}) {
  const viewH = Number(containerClientHeight);
  const top = Number(itemOffsetTop);
  const itemH = Number(itemOffsetHeight);
  const maxTop = Number.isFinite(Number(maxScrollTop)) ? Math.max(0, Number(maxScrollTop)) : 0;
  if (!Number.isFinite(viewH) || !Number.isFinite(top) || !Number.isFinite(itemH)) {
    return 0;
  }
  const raw = top + itemH / 2 - viewH / 2;
  return Math.round(Math.min(maxTop, Math.max(0, raw)));
}

/**
 * 计算首尾曲目均可滚至视口正中所需的对称上下留白（px）。
 * @param {number} containerClientHeight 容器可视高度
 * @param {number} sampleRowHeight 单行曲目高度
 * @returns {number}
 */
export function computeWheelPaddingY(containerClientHeight, sampleRowHeight) {
  const viewH = Number(containerClientHeight);
  const rowH = Number(sampleRowHeight);
  if (!Number.isFinite(viewH) || !Number.isFinite(rowH) || viewH <= 0 || rowH <= 0) {
    return 0;
  }
  return Math.max(0, Math.round((viewH - rowH) / 2));
}
