// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * ContextMenuManager — manages a right-click context menu overlay.
 *
 * Subscribes to gridContextMenu events, renders a positioned DOM menu,
 * filters items by region context, and supports extensible item registration.
 * Supports recursive submenus with keyboard navigation and empty menu prevention.
 */

import { mountPanel } from '../renderer/floating-panel';
import type { EventBus } from '../events/event-bus';
import type { ClipboardRange } from '../clipboard/clipboard-manager';
import type { GridMouseEvent } from '../events/event-types';
import type { SpreadsheetTheme } from '../themes/theme-types';
import type { SpreadsheetEngine } from '../engine/spreadsheet-engine';
import type { ResolvedLocale } from '../locale/resolve-locale';
import { createDefaultMenuItems } from './default-items';

export type MenuContext = 'cell' | 'header' | 'row-number' | 'corner';

export interface MenuActionContext {
  readonly row: number;
  /** Source row at menu opening, before any subsequent sort or filter. */
  readonly physicalRow?: number;
  /** Rows selected when the menu opened. Null means there was no source range. */
  readonly clipboardRange?: ClipboardRange | null;
  readonly col: number;
  readonly region: string;
  readonly engine: SpreadsheetEngine;
}

export interface ContextMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly shortcut?: string;
  readonly separator?: boolean;
  readonly contexts: ReadonlyArray<MenuContext>;
  readonly submenu?: ReadonlyArray<ContextMenuItem>;
  action?: (ctx: MenuActionContext) => void;
  isDisabled?: (ctx: MenuActionContext) => boolean;
  isVisible?: (ctx: MenuActionContext) => boolean;
}

export interface ContextMenuManagerConfig {
  onPointerDismiss?: (event: MouseEvent) => void;
  container: HTMLElement;
  engine: SpreadsheetEngine;
  eventBus: EventBus;
  theme: SpreadsheetTheme;
}

interface MenuLevel {
  parentItem?: ContextMenuItem;
  element: HTMLDivElement;
  unmount: () => void;
  items: ContextMenuItem[];
  focusedIndex: number;
}

const SUBMENU_OPEN_DELAY = 200;
const SUBMENU_CLOSE_DELAY = 150;

const defaults = new Map(createDefaultMenuItems().map(item => [item.id, item]));

/** IDs of built-in default menu items that setItems() preserves. */
export const DEFAULT_MENU_ITEM_IDS = new Set(defaults.keys());

// The standard symbols are part of the public item data. Render them
// without depending on the WebView's installed emoji or symbol fonts.
const symbolPaths = new Map([
  ['✂', 'M9 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0M8 8l13 13M8 16L21 3'],
  ['📋', 'M9 9h11v12H9zM5 15H3V3h11v2'],
  ['📥', 'M9 5H5v16h14V5h-4M9 3h6v4H9zM9 12h6M9 16h4'],
  ['↑', 'M5 10l7-7 7 7M12 3v18'],
  ['↓', 'M5 14l7 7 7-7M12 21V3'],
  ['⬆', 'M3 14h18v6H3zM12 3v8M8 7h8'],
  ['⬇', 'M3 4h18v6H3zM12 13v8M8 17h8'],
  ['🗑', 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7'],
]);

function menuIcon(doc: Document, icon: string, standardIcon?: string): Element {
  const shape = icon === standardIcon && symbolPaths.get(icon);
  if (!shape) {
    const span = doc.createElement('span');
    span.textContent = icon;
    return span;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.display = 'block';
  const path = doc.createElementNS(ns, 'path');
  path.setAttribute('d', shape);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('stroke-width', '1.8');
  svg.appendChild(path);
  return svg;
}

export class ContextMenuManager {
  private readonly onPointerDismiss?: (event: MouseEvent) => void;
  private readonly container: HTMLElement;
  private readonly engine: SpreadsheetEngine;
  private readonly eventBus: EventBus;
  private theme: SpreadsheetTheme;
  private readonly items: Map<string, ContextMenuItem> = new Map();
  private menuStack: MenuLevel[] = [];
  private currentContext: MenuActionContext | null = null;
  private rowRevision = 0;
  private submenuOpenTimer: ReturnType<typeof setTimeout> | null = null;
  private submenuCloseTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: ContextMenuManagerConfig) {
    this.onPointerDismiss = config.onPointerDismiss;
    this.container = config.container;
    this.engine = config.engine;
    this.eventBus = config.eventBus;
    this.theme = config.theme;

    this.eventBus.on('gridContextMenu', this.handleContextMenu);
  }

  /** Register a menu item. */
  registerItem(item: ContextMenuItem): void {
    this.items.set(item.id, item);
    this.reconcileMenu();
  }

  /** Unregister a menu item by id. */
  unregisterItem(id: string): void {
    this.items.delete(id);
    this.reconcileMenu();
  }

  private reconcileMenu(): void {
    const root = this.menuStack[0];
    if (!root) return;
    const current = (item: ContextMenuItem) => this.items.get(item.id) === item;
    if (root.focusedIndex >= 0 ? !current(root.items[root.focusedIndex]) : !root.items.some(current)) {
      this.dismissInvalidMenu();
      return;
    }
    this.refreshAvailability();
  }

  /** Get all registered items. */
  getItems(): ReadonlyMap<string, ContextMenuItem> {
    return this.items;
  }

  /** Whether the context menu is currently open. */
  get isOpen(): boolean {
    return this.menuStack.length > 0;
  }

  /** Focus may belong to a floating menu outside the grid's DOM subtree. */
  get hasFocus(): boolean {
    const active = this.container.ownerDocument.activeElement;
    return this.menuStack.some(level => level.element.contains(active));
  }

  /** Asynchronous menu actions can outlive the menu that started them. */
  get rowsRevision(): number {
    return this.rowRevision;
  }

  /** A physical index can be reused after a row replacement or structural change. */
  invalidateRows(start = 0, endExclusive = Infinity): void {
    this.rowRevision++;
    const ctx = this.currentContext;
    if (!ctx) return;
    const replaced = (row: number) => row >= start && row < endExclusive;
    if ((ctx.physicalRow !== undefined && replaced(ctx.physicalRow)) ||
        ctx.clipboardRange?.physicalRows.some(replaced)) this.dismissInvalidMenu();
  }

  /** Update theme for runtime theme switching. */
  setTheme(theme: SpreadsheetTheme): void {
    this.theme = theme;
  }

  /** Update locale for runtime locale switching. Replaces default items with new locale strings. */
  setLocale(locale: ResolvedLocale): void {
    // Remove old default items and re-register with new locale
    for (const id of DEFAULT_MENU_ITEM_IDS) this.items.delete(id);
    for (const item of createDefaultMenuItems(locale)) this.items.set(item.id, item);
    this.reconcileMenu();
  }

  /**
   * Atomically replace all user-registered (custom) menu items.
   *
   * Default items (cut, copy, paste, sort, row operations) are preserved
   * and not affected. Accepts an array of custom items and replaces the
   * entire custom items registry in one operation.
   */
  setItems(items: ReadonlyArray<ContextMenuItem>): void {
    // Only the final registry matters. An unchanged command must never
    // disappear between the removal and insertion phases of this update.
    for (const id of this.items.keys()) {
      if (!DEFAULT_MENU_ITEM_IDS.has(id)) this.items.delete(id);
    }
    for (const item of items) this.items.set(item.id, item);
    this.reconcileMenu();
  }

  /** Close the menu if open. */
  close(): void {
    this.clearTimers();

    if (this.menuStack.length === 0) return;

    this.menuStack[0].element.removeEventListener('keydown', this.handleKeyDown);
    this.container.ownerDocument.removeEventListener('pointerdown', this.handleOutsideClick, true);
    for (const level of this.menuStack) level.unmount();
    this.menuStack = [];
    this.currentContext = null;
  }

  /** Clean up on engine destroy. */
  destroy(): void {
    this.close();
    this.eventBus.off('gridContextMenu', this.handleContextMenu);
  }

  private clearTimers(): void {
    if (this.submenuOpenTimer !== null) {
      clearTimeout(this.submenuOpenTimer);
      this.submenuOpenTimer = null;
    }
    if (this.submenuCloseTimer !== null) {
      clearTimeout(this.submenuCloseTimer);
      this.submenuCloseTimer = null;
    }
  }

  private visible(item: ContextMenuItem, ctx: MenuActionContext): boolean {
    const scope = this.regionToMenuContext(ctx.region);
    return !!scope && item.contexts.includes(scope) && (item.isVisible?.(ctx) ?? true) &&
      (!item.submenu?.length || item.submenu.some(child => this.visible(child, ctx)));
  }

  private handleContextMenu = (event: GridMouseEvent): void => {
    event.originalEvent.preventDefault();

    this.close();

    const menuContext = this.regionToMenuContext(event.region);
    if (!menuContext) return;

    const ctx: MenuActionContext = {
      row: event.row,
      physicalRow: event.row >= 0 ? this.engine.getDataView().getPhysicalRow(event.row) : undefined,
      clipboardRange: this.engine.getClipboardManager()?.captureRange(event.row, event.col),
      col: event.col,
      region: event.region,
      engine: this.engine,
    };
    const visibleItems = Array.from(this.items.values()).filter(item => this.visible(item, ctx));
    if (visibleItems.length === 0) return;
    this.currentContext = ctx;

    const rootElement = this.buildMenuPanel(visibleItems, ctx, 0);
    const origin = this.container.getBoundingClientRect();
    const dx = event.originalEvent.clientX - origin.left;
    const dy = event.originalEvent.clientY - origin.top;
    const unmount = mountPanel(this.container, rootElement, () => {
      const rect = this.container.getBoundingClientRect();
      return { x: rect.left + dx, y: rect.top + dy, above: rect.top + dy };
    });
    this.menuStack.push({ element: rootElement, unmount, items: visibleItems, focusedIndex: -1 });
    rootElement.setAttribute('tabindex', '-1');
    rootElement.focus({ preventScroll: true });
    rootElement.addEventListener('keydown', this.handleKeyDown);
    this.container.ownerDocument.addEventListener('pointerdown', this.handleOutsideClick, true);
  };

  private regionToMenuContext(region: string): MenuContext | null {
    switch (region) {
      case 'cell':
        return 'cell';
      case 'header':
      case 'header-sort-icon':
      case 'header-filter-icon':
        return 'header';
      case 'row-number':
        return 'row-number';
      case 'corner':
        return 'corner';
      default:
        return null;
    }
  }

  private buildMenuPanel(
    items: ContextMenuItem[],
    ctx: MenuActionContext,
    depth: number,
  ): HTMLDivElement {
    const panel = document.createElement('div');
    this.styleMenu(panel);
    panel.dataset.menuDepth = String(depth);
    const hasIcons = items.some(item => !!item.icon);

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const disabled = item.isDisabled ? item.isDisabled(ctx) : false;
      const hasSubmenu = !!(item.submenu && item.submenu.length > 0);
      const row = this.createMenuItemElement(item, i, disabled, hasSubmenu, depth);
      if (hasIcons && !item.icon) row.style.paddingInlineStart = '40px';
      panel.appendChild(row);

      if (item.separator && i < items.length - 1) {
        const sep = document.createElement('div');
        sep.style.height = '1px';
        sep.style.backgroundColor = this.theme.colors.gridLine;
        sep.style.margin = '4px 0';
        panel.appendChild(sep);
      }
    }

    return panel;
  }

  private styleMenu(el: HTMLDivElement): void {
    const s = el.style;
    s.zIndex = '100';
    s.margin = '0';
    s.backgroundColor = this.theme.colors.background;
    s.border = `1px solid ${this.theme.colors.headerBorder}`;
    s.borderRadius = '4px';
    s.boxShadow = '0 2px 8px rgba(0,0,0,0.15)';
    s.padding = '4px 0';
    s.boxSizing = 'border-box';
    s.minWidth = 'min(180px, calc(100vw - 12px))';
    s.width = 'max-content';
    s.overflow = 'auto';
    s.overscrollBehavior = 'contain';
    s.outline = 'none';
    s.fontFamily = this.theme.fonts.cell;
    s.fontSize = `${this.theme.fonts.cellSize}px`;
    s.color = this.theme.colors.cellText;
    s.userSelect = 'none';
  }

  private createMenuItemElement(
    item: ContextMenuItem,
    index: number,
    disabled: boolean,
    hasSubmenu: boolean,
    depth: number,
  ): HTMLDivElement {
    const row = document.createElement('div');
    row.dataset.index = String(index);
    row.dataset.depth = String(depth);

    const s = row.style;
    s.display = 'flex';
    s.alignItems = 'center';
    s.padding = '6px 12px';
    s.boxSizing = 'border-box';
    const touch = this.container.ownerDocument.defaultView?.matchMedia?.('(pointer: coarse)').matches;
    if (touch) s.minHeight = '44px';
    s.cursor = disabled ? 'default' : 'pointer';
    s.opacity = disabled ? '0.4' : '1';
    s.gap = '8px';

    // Submenus have their own IDs. A root override can also supply a new
    // shortcut or glyph without changing the command ID.
    const standard = depth === 0 ? defaults.get(item.id) : undefined;
    if (item.icon) {
      const iconSpan = document.createElement('span');
      iconSpan.appendChild(menuIcon(row.ownerDocument, item.icon, standard?.icon));
      iconSpan.style.flex = '0 0 20px';
      iconSpan.style.display = 'grid';
      iconSpan.style.placeItems = 'center';
      row.appendChild(iconSpan);
    }

    const labelSpan = document.createElement('span');
    labelSpan.textContent = item.label;
    labelSpan.style.flex = '1';
    labelSpan.style.overflowWrap = 'anywhere';
    row.appendChild(labelSpan);

    if (hasSubmenu) {
      const chevron = document.createElement('span');
      chevron.textContent = '▸';
      chevron.style.marginLeft = '8px';
      chevron.style.opacity = '0.6';
      chevron.dataset.chevron = 'true';
      row.appendChild(chevron);
    } else if (item.shortcut && !(touch && item.shortcut === standard?.shortcut)) {
      const shortcutSpan = document.createElement('span');
      shortcutSpan.textContent = item.shortcut;
      shortcutSpan.style.marginLeft = '24px';
      shortcutSpan.style.opacity = '0.5';
      shortcutSpan.style.fontSize = `${Math.max(this.theme.fonts.cellSize - 1, 10)}px`;
      row.appendChild(shortcutSpan);
    }

    row.addEventListener('mouseenter', () => {
      if (this.canUse(depth, item)) this.handleItemMouseEnter(depth, index, hasSubmenu);
    });
    row.addEventListener('mouseleave', () => {
      if (hasSubmenu && this.menuStack[depth]?.focusedIndex === index) this.scheduleClose(depth + 1);
    });
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      this.executeItem(depth, index);
    });

    return row;
  }

  private handleItemMouseEnter(depth: number, index: number, hasSubmenu: boolean): void {
    if (this.submenuCloseTimer !== null) {
      clearTimeout(this.submenuCloseTimer);
      this.submenuCloseTimer = null;
    }

    this.setFocused(depth, index);

    // Close deeper submenus immediately when hovering a different item
    this.closeSubmenusFrom(depth + 1);

    if (hasSubmenu) {
      if (this.submenuOpenTimer !== null) {
        clearTimeout(this.submenuOpenTimer);
        this.submenuOpenTimer = null;
      }
      this.submenuOpenTimer = setTimeout(() => {
        this.submenuOpenTimer = null;
        this.openSubmenu(depth, index);
      }, SUBMENU_OPEN_DELAY);
    }
  }

  private scheduleClose(depth: number): void {
    // Leaving both a row and its panel can fire two mouseleave events.
    // There must only be one close operation for the next panel to cancel.
    this.clearTimers();
    this.submenuCloseTimer = setTimeout(() => {
      this.submenuCloseTimer = null;
      this.closeSubmenusFrom(depth);
    }, SUBMENU_CLOSE_DELAY);
  }

  // Conditions can change while the menu is open. Refresh the same rows
  // for mouse and keyboard interaction, preserving neighboring positions.
  private refreshAvailability(): Set<ContextMenuItem> {
    const enabled = new Set<ContextMenuItem>();
    const ctx = this.currentContext;
    if (!ctx) return enabled;
    for (const [depth, level] of this.menuStack.entries()) {
      if (level.parentItem && !enabled.has(level.parentItem)) {
        this.closeSubmenusFrom(depth);
        break;
      }
      let hasVisibleRow = false;
      level.items.forEach((item, index) => {
        const registered = depth !== 0 || this.items.get(item.id) === item;
        const visible = registered && this.visible(item, ctx);
        if (visible) hasVisibleRow = true;
        const available = visible && !item.isDisabled?.(ctx);
        if (available) enabled.add(item);
        else if (index === level.focusedIndex) this.setFocused(depth, -1);
        const row = level.element.querySelector<HTMLElement>(`[data-index="${index}"]`);
        if (!row) return;
        row.inert = !registered;
        row.style.visibility = registered && !visible ? 'hidden' : '';
        row.style.opacity = available ? '1' : '0.4';
        row.style.cursor = available ? 'pointer' : 'default';
      });
      // A replacement may be visible in the registry but absent from the
      // open panel. Leave its parent ready to open the current choices.
      if (!hasVisibleRow) {
        if (depth > 0) this.closeSubmenusFrom(depth);
        else this.dismissInvalidMenu();
        break;
      }
    }
    return enabled;
  }

  private canUse(depth: number, item: ContextMenuItem): boolean {
    return this.refreshAvailability().has(item) && !!this.menuStack[depth]?.items.includes(item);
  }

  private openSubmenu(parentDepth: number, itemIndex: number): void {
    if (!this.currentContext) return;
    this.clearTimers();

    const parentLevel = this.menuStack[parentDepth];
    if (!parentLevel) return;

    const parentItem = parentLevel.items[itemIndex];
    if (!parentItem?.submenu?.length || !this.canUse(parentDepth, parentItem)) return;

    // If a submenu is already open at this depth+1, close it first
    this.closeSubmenusFrom(parentDepth + 1);

    const visibleChildren = parentItem.submenu.filter(item => this.visible(item, this.currentContext!));
    if (visibleChildren.length === 0) return;

    const childDepth = parentDepth + 1;
    const childPanel = this.buildMenuPanel(visibleChildren, this.currentContext, childDepth);
    const unmount = mountPanel(this.container, childPanel, () => {
      const parent = parentLevel.element.getBoundingClientRect();
      const item = parentLevel.element.querySelector(`[data-index="${itemIndex}"]`);
      return { x: parent.right, y: item?.getBoundingClientRect().top ?? parent.top, leftOf: parent.left };
    });
    this.menuStack.push({ parentItem, element: childPanel, unmount, items: visibleChildren, focusedIndex: -1 });

    // Prevent submenu from stealing focus from root menu
    childPanel.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });

    childPanel.addEventListener('mouseenter', () => {
      if (this.submenuCloseTimer !== null) {
        clearTimeout(this.submenuCloseTimer);
        this.submenuCloseTimer = null;
      }
    });
    childPanel.addEventListener('mouseleave', () => this.scheduleClose(childDepth));
  }

  private closeSubmenusFrom(depth: number): void {
    while (this.menuStack.length > depth) {
      this.menuStack.pop()!.unmount();
    }
  }

  private setFocused(depth: number, index: number): void {
    const level = this.menuStack[depth];
    if (!level) return;

    if (level.focusedIndex >= 0) {
      const old = level.element.querySelector(
        `[data-index="${level.focusedIndex}"]`,
      ) as HTMLElement | null;
      if (old) old.style.backgroundColor = '';
    }

    level.focusedIndex = index;

    const el = level.element.querySelector(`[data-index="${index}"]`) as HTMLElement | null;
    if (el) {
      el.style.backgroundColor = this.theme.colors.hoverRowBackground;
    }
  }

  private dismissInvalidMenu(): void {
    if (this.hasFocus) this.returnToGrid();
    else this.close();
  }

  private returnToGrid(): void {
    this.close();
    this.engine.focus();
  }

  private executeItem(depth: number, index: number): void {
    const level = this.menuStack[depth];
    if (!level) return;

    const item = level.items[index];
    if (!item || !this.currentContext) return;
    if (!this.canUse(depth, item)) return;

    if (item.submenu && item.submenu.length > 0) {
      this.openSubmenu(depth, index);
      return;
    }

    if (!item.action) return;

    const ctx = this.currentContext;
    // A command can reorder or replace rows. Resolve the draft while its
    // coordinates are still valid. The commit itself may invalidate this menu.
    const editor = this.engine.getInlineEditor();
    if (editor?.isEditing) {
      const committed = editor.commitAndClose('blur');
      if (ctx !== this.currentContext) return;
      if (!committed || !this.canUse(depth, item)) {
        this.returnToGrid();
        return;
      }
    }
    // A command may move focus to its own input, so restore the grid first.
    this.returnToGrid();
    item.action(ctx);
  }

  private get activeDepth(): number {
    return this.menuStack.length - 1;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    const depth = this.activeDepth;
    if (depth < 0) return;
    if (e.key.startsWith('Arrow') || e.key === 'Enter' || e.key === 'Escape') this.clearTimers();

    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (depth > 0) {
          this.closeSubmenusFrom(depth);
        } else {
          this.returnToGrid();
        }
        break;
      case 'ArrowDown':
        e.preventDefault();
        this.moveFocus(depth, 1);
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.moveFocus(depth, -1);
        break;
      case 'ArrowRight':
        e.preventDefault();
        this.handleArrowRight(depth);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        this.handleArrowLeft(depth);
        break;
      case 'Enter':
        e.preventDefault();
        if (this.menuStack[depth].focusedIndex >= 0) {
          this.executeItem(depth, this.menuStack[depth].focusedIndex);
        }
        break;
    }
  };

  private handleArrowRight(depth: number): void {
    const level = this.menuStack[depth];
    if (!level || level.focusedIndex < 0) return;

    const item = level.items[level.focusedIndex];
    if (item?.submenu && item.submenu.length > 0) {
      this.openSubmenu(depth, level.focusedIndex);
      const newDepth = depth + 1;
      if (this.menuStack[newDepth]) {
        this.moveFocus(newDepth, 1);
      }
    }
  }

  private handleArrowLeft(depth: number): void {
    if (depth > 0) {
      this.closeSubmenusFrom(depth);
    }
  }

  private moveFocus(depth: number, delta: number): void {
    const level = this.menuStack[depth];
    if (!level || level.items.length === 0) return;

    let next = level.focusedIndex + delta;
    if (next < 0) next = level.items.length - 1;
    if (next >= level.items.length) next = 0;

    const enabled = this.refreshAvailability();
    if (level !== this.menuStack[depth]) return;
    const startIndex = next;
    while (true) {
      const item = level.items[next];
      if (enabled.has(item)) break;
      next += delta > 0 ? 1 : -1;
      if (next < 0) next = level.items.length - 1;
      if (next >= level.items.length) next = 0;
      if (next === startIndex) return;
    }

    this.setFocused(depth, next);
    const panel = level.element;
    const item = panel.querySelector<HTMLElement>(`[data-index="${next}"]`);
    if (item) {
      const bottom = item.offsetTop + item.offsetHeight;
      if (item.offsetTop < panel.scrollTop) panel.scrollTop = item.offsetTop;
      else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight;
    }
  }

  private handleOutsideClick = (e: MouseEvent): void => {
    for (const level of this.menuStack) {
      if (e.composedPath().includes(level.element)) return;
    }
    const focused = this.hasFocus;
    this.close();
    if (focused) this.onPointerDismiss?.(e);
  };
}
