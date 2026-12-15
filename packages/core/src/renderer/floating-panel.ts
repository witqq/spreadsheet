// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

type Anchor = { x: number; y: number; above?: number; leftOf?: number };

/**
 * The grid owns the panel even when its host clips the canvas. Prefer the
 * browser's top layer so a transformed ancestor can't clip a fixed child.
 * Manual dismissal leaves nested menus and focus under their owner's control.
 */
export function mountPanel(
  host: HTMLElement,
  panel: HTMLElement,
  anchor: () => Anchor,
): () => void {
  const doc = host.ownerDocument;
  const win = doc.defaultView!;
  const viewport = win.visualViewport;
  const topLayer = host.isConnected && typeof panel.showPopover === 'function';
  const style = panel.style;
  style.position = 'fixed';
  style.inset = '0 auto auto 0';
  style.margin = '0';
  if (topLayer) panel.popover = 'manual';
  host.appendChild(panel);
  if (topLayer) {
    panel.showPopover();
  } else if (host.isConnected) {
    // Older WebViews can anchor fixed descendants to a transformed grid.
    // Escape that containing block, but keep the element inside a modal.
    const origin = panel.getBoundingClientRect();
    if (panel.offsetParent || origin.left !== 0 || origin.top !== 0) {
      (host.closest('dialog[open]') ?? doc.body).appendChild(panel);
    }
  }

  const place = () => {
    const x0 = (viewport?.offsetLeft ?? 0) + 6;
    const y0 = (viewport?.offsetTop ?? 0) + 6;
    const w = Math.max(0, (viewport?.width ?? win.innerWidth) - 12);
    const h = Math.max(0, (viewport?.height ?? win.innerHeight) - 12);
    style.maxWidth = w + 'px';
    style.maxHeight = h + 'px';
    const { width, height } = panel.getBoundingClientRect();
    const target = anchor();
    const { above, leftOf } = target;
    let { x, y } = target;
    if (leftOf !== undefined && x + width > x0 + w && leftOf - width >= x0) x = leftOf - width;
    if (above !== undefined && y + height > y0 + h && above - height >= y0) y = above - height;
    style.left = Math.max(x0, Math.min(x, x0 + w - width)) + 'px';
    style.top = Math.max(y0, Math.min(y, y0 + h - height)) + 'px';
  };
  place();
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
  resize?.observe(host);
  resize?.observe(panel);
  win.addEventListener('resize', place);
  doc.addEventListener('scroll', place, true);
  viewport?.addEventListener('resize', place);
  viewport?.addEventListener('scroll', place);
  return () => {
    resize?.disconnect();
    win.removeEventListener('resize', place);
    doc.removeEventListener('scroll', place, true);
    viewport?.removeEventListener('resize', place);
    viewport?.removeEventListener('scroll', place);
    panel.remove();
  };
}
