// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * EventTranslator — DOM-to-spreadsheet event translator.
 *
 * Attaches DOM listeners (mousedown, mousemove, mouseup, dblclick, keydown)
 * to the scroll container element and translates pixel coordinates to cell
 * addresses using LayoutEngine hit-testing.
 *
 * Dispatches both internal grid events (gridMouseDown, etc.) and public
 * events (cellClick, cellDoubleClick) via the EventBus.
 */

import type { EventBus } from './event-bus';
import type { HitTestResult, GridMouseEvent } from './event-types';
import type { LayoutEngine } from '../renderer/layout-engine';
import type { ScrollManager } from '../renderer/scroll-manager';
import type { CellStore } from '../model/cell-store';
import type { DataView } from '../dataview/data-view';
import type { ColumnDef, CellType, CellValue } from '../types/interfaces';
import type { RowGroupManager } from '../grouping/row-group-manager';
import type { CellTypeRegistry } from '../types/cell-type-registry';
import type { HitZonePadding } from '../types/cell-type-registry';
import { headerIndicators } from '../renderer/header-indicators';
import { isTextInput } from './is-text-input';

/** Resolve per-side padding from a HitZonePadding value. */
function resolvePadding(p: HitZonePadding | undefined): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  if (p == null) return { top: 0, right: 0, bottom: 0, left: 0 };
  if (typeof p === 'number') return { top: p, right: p, bottom: p, left: p };
  return p;
}

/** Check if a point (relX, relY) falls within a zone expanded by its padding. */
function hitTestZone(
  relX: number,
  relY: number,
  zoneX: number,
  zoneY: number,
  zone: { width: number; height: number; padding?: HitZonePadding },
): boolean {
  const pad = resolvePadding(zone.padding);
  return (
    relX >= zoneX - pad.left &&
    relX <= zoneX + zone.width + pad.right &&
    relY >= zoneY - pad.top &&
    relY <= zoneY + zone.height + pad.bottom
  );
}

export interface EventTranslatorConfig {
  getHeaderState?: (index: number) => { sorted: boolean; filtered: boolean };
  /** Scroll container element to attach listeners to. */
  scrollContainer: HTMLElement;
  /** Layout engine for coordinate-to-cell hit-testing. */
  layoutEngine: LayoutEngine;
  /** Scroll manager for current scroll position. */
  scrollManager: ScrollManager;
  /** Event bus for dispatching translated events. */
  eventBus: EventBus;
  /** Cell store for reading cell values in event payloads. */
  cellStore: CellStore;
  /** DataView for logical→physical row translation. */
  dataView: DataView;
  /** Column definitions for event payloads. */
  columns: ColumnDef[];
  /** Optional RowGroupManager for detecting group toggle clicks. */
  rowGroupManager?: RowGroupManager;
  /** Optional CellTypeRegistry for sub-cell hit zone resolution. */
  cellTypeRegistry?: CellTypeRegistry;
  /** Optional theme getter for hit zone resolution. */
  getTheme?: () => import('../themes/theme-types').SpreadsheetTheme;
}

export class EventTranslator {
  private readonly getHeaderState: EventTranslatorConfig['getHeaderState'];
  private readonly scrollContainer: HTMLElement;
  private readonly layoutEngine: LayoutEngine;
  private readonly scrollManager: ScrollManager;
  private readonly eventBus: EventBus;
  private readonly cellStore: CellStore;
  private readonly dataView: DataView;
  private readonly columns: ColumnDef[];
  private readonly rowGroupManager?: RowGroupManager;
  private readonly cellTypeRegistry?: CellTypeRegistry;
  private readonly getTheme?: () => import('../themes/theme-types').SpreadsheetTheme;
  private attached = false;
  private frozenRows = 0;
  private frozenColumns = 0;

  // Touch gesture state
  private touch?: {
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
    scrollRoot: Node;
    scrollLeft: number;
    scrollTop: number;
    time: number;
    hit: HitTestResult;
    physicalRow: number;
    invalid?: boolean;
  };
  private lastTap?: { x: number; y: number; time: number; row: number; col: number; physicalRow: number; hitZone?: string };

  private static readonly TAP_THRESHOLD = 10;
  private static readonly TAP_MAX_DURATION = 300;
  private static readonly DOUBLE_TAP_INTERVAL = 300;
  private static readonly DOUBLE_TAP_DISTANCE = 20;

  constructor(config: EventTranslatorConfig) {
    this.getHeaderState = config.getHeaderState;
    this.scrollContainer = config.scrollContainer;
    this.layoutEngine = config.layoutEngine;
    this.scrollManager = config.scrollManager;
    this.eventBus = config.eventBus;
    this.cellStore = config.cellStore;
    this.dataView = config.dataView;
    this.columns = config.columns;
    this.rowGroupManager = config.rowGroupManager;
    this.cellTypeRegistry = config.cellTypeRegistry;
    this.getTheme = config.getTheme;
  }

  /** Update frozen pane configuration for hit-testing. */
  setFrozenConfig(frozenRows: number, frozenColumns: number): void {
    this.frozenRows = frozenRows;
    this.frozenColumns = frozenColumns;
  }

  /** Attach DOM event listeners to the scroll container. */
  attach(): void {
    if (this.attached) return;
    this.attached = true;

    const el = this.scrollContainer;
    el.addEventListener('mousedown', this.handleMouseDown);
    el.addEventListener('mousemove', this.handleMouseMove);
    el.addEventListener('mouseup', this.handleMouseUp);
    el.addEventListener('dblclick', this.handleDblClick);
    el.addEventListener('keydown', this.handleKeyDown);
    el.addEventListener('contextmenu', this.handleContextMenu);

    // Touch events for mobile/tablet
    el.addEventListener('touchstart', this.handleTouchStart, { passive: true });
    el.addEventListener('touchmove', this.handleTouchMove, { passive: true });
    el.addEventListener('touchend', this.handleTouchEnd, { passive: false });
    el.addEventListener('touchcancel', this.cancelTouch);

    // Prevent pinch-zoom and double-tap zoom, allow pan scroll
    el.style.touchAction = 'pan-x pan-y';

    // Make focusable for keyboard events
    if (!el.hasAttribute('tabindex')) {
      el.setAttribute('tabindex', '0');
      el.style.outline = 'none';
    }
  }

  /** Detach all DOM event listeners. */
  detach(): void {
    if (!this.attached) return;
    this.attached = false;

    const el = this.scrollContainer;
    el.removeEventListener('mousedown', this.handleMouseDown);
    el.removeEventListener('mousemove', this.handleMouseMove);
    el.removeEventListener('mouseup', this.handleMouseUp);
    el.removeEventListener('dblclick', this.handleDblClick);
    el.removeEventListener('keydown', this.handleKeyDown);
    el.removeEventListener('contextmenu', this.handleContextMenu);

    // Touch events
    el.removeEventListener('touchstart', this.handleTouchStart);
    el.removeEventListener('touchmove', this.handleTouchMove);
    el.removeEventListener('touchend', this.handleTouchEnd);
    el.removeEventListener('touchcancel', this.cancelTouch);
    this.cancelTouch();
  }

  /**
   * Hit-test: convert pixel coordinates (relative to scroll container viewport)
   * to a grid region + cell address, accounting for scroll offset and header/gutter.
   */
  hitTest(offsetX: number, offsetY: number): HitTestResult {
    const outside: HitTestResult = { region: 'outside', row: -1, col: -1 };
    if (offsetX < 0 || offsetY < 0) return outside;
    const scrollX = this.scrollManager.scrollX;
    const scrollY = this.scrollManager.scrollY;
    const headerHeight = this.layoutEngine.headerHeight;
    const rowNumberWidth = this.layoutEngine.rowNumberWidth;

    // Frozen pane boundaries
    const frH = this.layoutEngine.getFrozenRowsHeight(this.frozenRows);
    const frW = this.layoutEngine.getFrozenColsWidth(this.frozenColumns);
    const inFrozenRowZone = offsetY >= headerHeight && offsetY < headerHeight + frH;
    const inFrozenColZone = offsetX >= rowNumberWidth && offsetX < rowNumberWidth + frW;

    // Effective scroll offsets differ per frozen region
    const effectiveScrollX = inFrozenColZone ? 0 : scrollX;
    const effectiveScrollY = inFrozenRowZone ? 0 : scrollY;

    // Headers are rendered at fixed screen position (y=0 to y=headerHeight).
    // offsetY is relative to the scroll container viewport, so the header
    // is always at offsetY < headerHeight regardless of scroll position.
    const headerCheck = offsetY < headerHeight;
    const rowNumberCheck = offsetX < rowNumberWidth;

    if (headerCheck && rowNumberCheck) {
      return { region: 'corner', row: -1, col: -1 };
    }

    if (headerCheck) {
      // Column header click — use effective scrollX (0 for frozen col headers)
      const contentX = offsetX - rowNumberWidth + effectiveScrollX;
      const col = this.layoutEngine.getColAtX(contentX);
      if (col < 0) return outside;

      // Check if click is on sort or filter icon zones (right side of header cell)
      const colX = this.layoutEngine.getColumnX(col);
      const colW = this.layoutEngine.getColumnWidth(col);
      const localX = contentX - colX;
      // Icon zone: rightmost 28px of cell (sort icon right, filter icon left)
      const state = this.getHeaderState?.(col);
      const definition = this.columns.filter(column => !column.hidden)[col];
      const icons = headerIndicators(colW, !!definition?.compactHeader, !!state?.sorted, !!state?.filtered);
      const iconZoneStart = colW - icons.total;

      if (localX >= iconZoneStart) {
        const midPoint = iconZoneStart + icons.filterWidth;
        if (localX >= midPoint) {
          return { region: 'header-sort-icon', row: -1, col };
        } else {
          return { region: 'header-filter-icon', row: -1, col };
        }
      }
      return { region: 'header', row: -1, col };
    }

    if (rowNumberCheck) {
      // Row number click — use effective scrollY (0 for frozen row area)
      const contentY = offsetY - headerHeight + effectiveScrollY;
      const row = this.layoutEngine.getRowAtY(contentY);
      if (row < 0) return outside;

      // Check if click is on a row group toggle — entire gutter is toggle target
      if (this.rowGroupManager && row >= 0) {
        const physRow = this.dataView.getPhysicalRow(row);
        if (this.rowGroupManager.isGroupHeader(physRow)) {
          return { region: 'row-group-toggle', row, col: -1 };
        }
      }

      return { region: 'row-number', row, col: -1 };
    }

    // Cell area — translate both X and Y with region-appropriate scroll offsets
    const contentX = offsetX - rowNumberWidth + effectiveScrollX;
    const contentY = offsetY - headerHeight + effectiveScrollY;
    const row = this.layoutEngine.getRowAtY(contentY);
    const col = this.layoutEngine.getColAtX(contentX);

    if (row < 0 || col < 0) return outside;

    // Sub-cell hit zone resolution
    const zoneResult = this.resolveHitZone(row, col, contentX, contentY);

    return { region: 'cell', row, col, hitZone: zoneResult?.id, hitZoneCursor: zoneResult?.cursor };
  }

  /**
   * Resolve which sub-cell hit zone (if any) the point falls within.
   * Converts content coordinates to cell-relative coordinates and tests
   * against zones declared by the cell type renderer.
   */
  resolveHitZone(
    row: number,
    col: number,
    contentX: number,
    contentY: number,
  ): { id: string; cursor?: string } | undefined {
    if (!this.cellTypeRegistry) return undefined;

    const visibleCols = this.columns.filter((c) => !c.hidden);
    const column = visibleCols[col];
    if (!column) return undefined;

    const physRow = this.dataView.getPhysicalRow(row);
    const cellData = this.cellStore.get(physRow, col);
    const value = cellData?.value ?? null;
    const nullCellData = { value: null as CellValue };
    const safeCellData = cellData ?? nullCellData;

    const cellX = this.layoutEngine.getColumnX(col);
    const cellY = this.layoutEngine.getRowY(row);
    const cellW = this.layoutEngine.getColumnWidth(col);
    const cellH = this.layoutEngine.getRowHeight(row);

    // Convert to cell-relative coordinates
    const relX = contentX - cellX;
    const relY = contentY - cellY;

    // Get current theme from getter if available
    const theme = this.getTheme?.();

    // Check cell type renderer hit zones
    const cellType: CellType =
      column.type ?? cellData?.type ?? this.cellTypeRegistry.detectType(value);
    const renderer = this.cellTypeRegistry.get(cellType);

    if (renderer.getHitZones) {
      try {
        const zones = renderer.getHitZones(safeCellData, cellW, cellH, theme, physRow, col);
        if (zones && zones.length > 0) {
          for (const zone of zones) {
            if (hitTestZone(relX, relY, zone.x, zone.y, zone)) {
              return { id: zone.id, cursor: zone.cursor };
            }
          }
        }
      } catch {
        /* skip broken hit zone provider */
      }
    }

    // Check decorator hit zones
    const decorators = this.cellTypeRegistry.getDecorators(physRow, col, safeCellData);
    if (decorators.length > 0) {
      // Compute decorator offsets to translate zone coordinates
      let leftOffset = 0;
      for (const dec of decorators) {
        if (dec.position === 'left') {
          try {
            const w = dec.getWidth?.(safeCellData, cellH, undefined, theme, physRow, col) ?? 0;
            if (dec.getHitZones) {
              const zones = dec.getHitZones(w, cellH, safeCellData, physRow, col);
              for (const zone of zones) {
                const zoneX = leftOffset + zone.x;
                const zoneY = zone.y;
                if (hitTestZone(relX, relY, zoneX, zoneY, zone)) {
                  return { id: zone.id, cursor: zone.cursor };
                }
              }
            }
            leftOffset += w;
          } catch {
            /* skip broken decorator */
          }
        }
      }

      let rightOffset = 0;
      for (const dec of decorators) {
        if (dec.position === 'right') {
          try {
            const w = dec.getWidth?.(safeCellData, cellH, undefined, theme, physRow, col) ?? 0;
            rightOffset += w;
            if (dec.getHitZones) {
              const zones = dec.getHitZones(w, cellH, safeCellData, physRow, col);
              for (const zone of zones) {
                const zoneX = cellW - rightOffset + zone.x;
                const zoneY = zone.y;
                if (hitTestZone(relX, relY, zoneX, zoneY, zone)) {
                  return { id: zone.id, cursor: zone.cursor };
                }
              }
            }
          } catch {
            /* skip broken decorator */
          }
        }
      }

      // Overlay/underlay decorators — zones relative to cell origin
      for (const dec of decorators) {
        if ((dec.position === 'overlay' || dec.position === 'underlay') && dec.getHitZones) {
          try {
            const zones = dec.getHitZones(cellW, cellH, safeCellData, physRow, col);
            for (const zone of zones) {
              if (hitTestZone(relX, relY, zone.x, zone.y, zone)) {
                return { id: zone.id, cursor: zone.cursor };
              }
            }
          } catch {
            /* skip broken decorator */
          }
        }
      }
    }

    return undefined;
  }

  private translateMouseEvent(e: MouseEvent): GridMouseEvent {
    const hit = this.hitTest(e.offsetX, e.offsetY);
    return {
      ...hit,
      originalEvent: e,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey || e.metaKey,
    };
  }

  private handleMouseDown = (e: MouseEvent): void => {
    if (isTextInput(e.target)) return;
    // Secondary clicks belong to contextmenu. Activating a cell here can
    // follow a link before the user has chosen any command.
    const gridEvent = this.translateMouseEvent(e);
    if (gridEvent.region === 'outside') {
      e.preventDefault();
      return;
    }
    if (e.button !== 0) {
      // The context menu chooses its own focus. A region with no commands
      // must not move the caret to the scroll container on mousedown.
      if (e.button === 2) e.preventDefault();
      return;
    }
    this.eventBus.emit('gridMouseDown', gridEvent);

    // Focus the scroll container for keyboard events
    if (e.defaultPrevented) return;
    this.scrollContainer.focus({ preventScroll: true });

    // Dispatch public cellClick for cell-region clicks
    if (gridEvent.region === 'cell' && gridEvent.row >= 0 && gridEvent.col >= 0) {
      this.emitCellClick(gridEvent);
    }
  };

  private handleMouseMove = (e: MouseEvent): void => {
    if (isTextInput(e.target)) return;
    if (e.buttons === 0) {
      // No button pressed — emit hover event for tooltips/cursor
      const gridEvent = this.translateMouseEvent(e);
      this.eventBus.emit('gridMouseHover', gridEvent);

      // Dispatch public cellHover for cell-region hovers
      if (gridEvent.region === 'cell' && gridEvent.row >= 0 && gridEvent.col >= 0) {
        this.emitCellHover(gridEvent);
      }
      return;
    }
    const gridEvent = this.translateMouseEvent(e);
    this.eventBus.emit('gridMouseMove', gridEvent);
  };

  private handleMouseUp = (e: MouseEvent): void => {
    const gridEvent = this.translateMouseEvent(e);
    this.eventBus.emit('gridMouseUp', gridEvent);
  };

  private handleDblClick = (e: MouseEvent): void => {
    if (e.button !== 0 || isTextInput(e.target)) return;
    const gridEvent = this.translateMouseEvent(e);
    if (gridEvent.region === 'cell' && gridEvent.row >= 0 && gridEvent.col >= 0) {
      this.emitCellDoubleClick(gridEvent);
    }
  };

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (isTextInput(e.target)) return;
    this.eventBus.emit('gridKeyDown', {
      originalEvent: e,
      key: e.key,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey || e.metaKey,
    });
  };

  private handleContextMenu = (e: MouseEvent): void => {
    if (isTextInput(e.target)) return;
    e.preventDefault();
    const contact = this.touch;
    const target = contact && this.contactTarget(e);
    this.cancelTouch();
    // A native touch menu can arrive before release or after cancellation.
    if (contact && !target || !contact && 'pointerType' in e && e.pointerType === 'touch') return;
    const event = { ...this.translateMouseEvent(e), ...target?.hit };
    if (event.region !== 'outside') this.eventBus.emit('gridContextMenu', event);
  };

  // --- Touch event handlers ---

  private cancelTouch = (): void => {
    this.touch?.scrollRoot.removeEventListener('scroll', this.checkScroll, true);
    this.touch = undefined;
    this.lastTap = undefined;
  };

  /** A replacement can reuse the same physical index during a hold. */
  invalidateRows(first = 0, end = Infinity): void {
    const replaced = (row: number) => row >= first && row < end;
    if (this.touch && replaced(this.touch.physicalRow)) this.touch.invalid = true;
    if (this.lastTap && replaced(this.lastTap.physicalRow)) this.lastTap = undefined;
  }

  private handleTouchStart = (e: TouchEvent): void => {
    if (e.touches.length !== 1 || isTextInput(e.target)) {
      this.cancelTouch();
      return;
    }
    const { identifier: id, clientX: x, clientY: y } = e.touches[0];
    const rect = this.scrollContainer.getBoundingClientRect();
    const hit = this.hitTest(x - rect.left, y - rect.top);
    const { scrollLeft, scrollTop } = this.scrollContainer;
    const scrollRoot = this.scrollContainer.getRootNode();
    // Observe the grid and its scrolling ancestors only during this contact.
    if (this.touch) this.cancelTouch();
    scrollRoot.addEventListener('scroll', this.checkScroll, true);
    this.touch = {
      id,
      scrollRoot,
      left: rect.left,
      top: rect.top,
      x,
      y,
      scrollLeft,
      scrollTop,
      time: e.timeStamp,
      hit,
      physicalRow: this.dataView.getPhysicalRow(hit.row),
    };
  };

  // A document or grid scroll can leave the same cell under the finger.
  // Remember a scroll even if it reverses before the contact ends.
  private checkScroll = (): void => {
    this.checkPosition(this.scrollContainer.getBoundingClientRect());
  };

  private checkPosition(rect: DOMRect): void {
    const contact = this.touch;
    if (
      contact &&
      (rect.left !== contact.left ||
        rect.top !== contact.top ||
        this.scrollContainer.scrollLeft !== contact.scrollLeft ||
        this.scrollContainer.scrollTop !== contact.scrollTop)
    ) {
      contact.invalid = true;
    }
  }

  private contactTarget(point: Touch | MouseEvent) {
    const start = this.touch;
    if (!start || start.invalid || ('identifier' in point && point.identifier !== start.id) ||
        Math.abs(point.clientX - start.x) > EventTranslator.TAP_THRESHOLD ||
        Math.abs(point.clientY - start.y) > EventTranslator.TAP_THRESHOLD) return;
    const rect = this.scrollContainer.getBoundingClientRect();
    // The platform can send contextmenu or touchend before a queued scroll.
    this.checkPosition(rect);
    if (start.invalid) return;
    const offsetX = point.clientX - rect.left;
    const offsetY = point.clientY - rect.top;
    const hit = this.hitTest(offsetX, offsetY);
    if (hit.region === 'outside' || hit.region !== start.hit.region || hit.hitZone !== start.hit.hitZone ||
        hit.row !== start.hit.row || hit.col !== start.hit.col ||
        this.dataView.getPhysicalRow(hit.row) !== start.physicalRow) return;
    return { hit, offsetX, offsetY };
  }

  private handleTouchMove = (e: TouchEvent): void => {
    if (this.touch && (e.touches.length !== 1 || !this.contactTarget(e.touches[0]))) this.touch.invalid = true;
  };

  private handleTouchEnd = (e: TouchEvent): void => {
    const start = this.touch;
    if (!start) return;
    const point = !e.touches.length && e.changedTouches.length === 1 ? e.changedTouches[0] : undefined;
    const target = point && this.contactTarget(point);
    const previous = this.lastTap;
    this.cancelTouch();
    // Event timestamps measure contact, not time spent waiting for the UI thread.
    const elapsed = e.timeStamp - start.time;
    const longPress = elapsed >= 550;
    if (!target || !point || elapsed < 0 || (elapsed > EventTranslator.TAP_MAX_DURATION && !longPress)) {
      e.preventDefault();
      return;
    }
    const { hit, offsetX, offsetY } = target;
    const isDoubleTap = previous && previous.hitZone === hit.hitZone &&
      previous.physicalRow === start.physicalRow && hit.region === 'cell' &&
      hit.row === previous.row && hit.col === previous.col &&
      e.timeStamp - previous.time < EventTranslator.DOUBLE_TAP_INTERVAL &&
      Math.abs(start.x - previous.x) < EventTranslator.DOUBLE_TAP_DISTANCE &&
      Math.abs(start.y - previous.y) < EventTranslator.DOUBLE_TAP_DISTANCE;

    // Create synthetic MouseEvent for downstream compatibility
    const syntheticEvent = new MouseEvent(longPress ? 'contextmenu' : isDoubleTap ? 'dblclick' : 'mousedown', {
      clientX: point.clientX,
      clientY: point.clientY,
      button: longPress ? 2 : 0,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(syntheticEvent, 'offsetX', { value: offsetX });
    Object.defineProperty(syntheticEvent, 'offsetY', { value: offsetY });

    const gridEvent: GridMouseEvent = {
      ...hit,
      originalEvent: syntheticEvent,
      shiftKey: false,
      ctrlKey: false,
    };

    if (longPress) {
      this.eventBus.emit('gridContextMenu', gridEvent);
    } else if (isDoubleTap) {
      if (gridEvent.region === 'cell' && gridEvent.row >= 0 && gridEvent.col >= 0) {
        this.emitCellDoubleClick(gridEvent);
      }
    } else {
      this.eventBus.emit('gridMouseDown', gridEvent);
      if (syntheticEvent.defaultPrevented) { e.preventDefault(); return; }
      this.eventBus.emit('gridMouseUp', gridEvent);
      this.scrollContainer.focus({ preventScroll: true });

      if (gridEvent.region === 'cell' && gridEvent.row >= 0 && gridEvent.col >= 0) {
        this.emitCellClick(gridEvent, 'touch');
      }

      if (hit.region === 'cell') {
        this.lastTap = { x: start.x, y: start.y, time: e.timeStamp, row: hit.row, col: hit.col,
          physicalRow: start.physicalRow, hitZone: hit.hitZone };
      }
    }

    // Prevent delayed mouse events from firing
    e.preventDefault();
  };

  private emitCellClick(gridEvent: GridMouseEvent, inputType: 'mouse'|'touch' = 'mouse'): void {
    const visibleCols = this.columns.filter((c) => !c.hidden);
    const column = visibleCols[gridEvent.col];
    if (!column) return;

    const cellData = this.cellStore.get(this.dataView.getPhysicalRow(gridEvent.row), gridEvent.col);
    this.eventBus.emit('cellClick', {
      inputType,
      row: gridEvent.row,
      col: gridEvent.col,
      value: cellData?.value ?? null,
      column,
      hitZone: gridEvent.hitZone,
    });
  }

  private emitCellDoubleClick(gridEvent: GridMouseEvent): void {
    const visibleCols = this.columns.filter((c) => !c.hidden);
    const column = visibleCols[gridEvent.col];
    if (!column) return;

    const cellData = this.cellStore.get(this.dataView.getPhysicalRow(gridEvent.row), gridEvent.col);
    this.eventBus.emit('cellDoubleClick', {
      row: gridEvent.row,
      col: gridEvent.col,
      value: cellData?.value ?? null,
      column,
      hitZone: gridEvent.hitZone,
    });
  }

  private emitCellHover(gridEvent: GridMouseEvent): void {
    const visibleCols = this.columns.filter((c) => !c.hidden);
    const column = visibleCols[gridEvent.col];
    if (!column) return;

    const cellData = this.cellStore.get(this.dataView.getPhysicalRow(gridEvent.row), gridEvent.col);
    this.eventBus.emit('cellHover', {
      row: gridEvent.row,
      col: gridEvent.col,
      value: cellData?.value ?? null,
      column,
      hitZone: gridEvent.hitZone,
    });
  }
}
