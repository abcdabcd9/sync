/** Fixed browser chrome. WKWebView consumes a native scroll inset. Android has
 * no equivalent contentInset prop, so its viewport top follows native scroll
 * progress; the toolbar is outside this calculation and never moves. */
export function browserViewportTop(reserve: number, scrollY: number): number {
  const safeReserve = Number.isFinite(reserve) ? Math.max(0, reserve) : 0;
  const safeScroll = Number.isFinite(scrollY) ? Math.max(0, scrollY) : 0;
  return Math.max(0, safeReserve - Math.min(safeReserve, Math.round(safeScroll)));
}
