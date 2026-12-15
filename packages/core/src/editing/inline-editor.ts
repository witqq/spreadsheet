// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * InlineEditor — manages a positioned textarea DOM element for cell editing.
 *
 * Double-click or F2 opens the editor on the active cell. Enter commits
 * the value and closes. Escape cancels. Tab commits and signals navigation.
 * Scrolling commits and closes. Click-outside is handled by the engine
 * coordinator (SpreadsheetEngine) which calls commit() before processing the click.
 */

import type { LayoutEngine } from '../renderer/layout-engine';
import type { ScrollManager } from '../renderer/scroll-manager';
import { cellInput, type CellStore } from '../model/cell-store';
import type { DataView } from '../dataview/data-view';
import type { CellValue } from '../types/interfaces';
import type { SpreadsheetTheme } from '../themes/theme-types';
import type { MergeManager } from '../merge/merge-manager';
import type { MergedRegion } from '../types/interfaces';

export type EditorCloseReason =
  | 'enter'
  | 'shift-enter'
  | 'tab'
  | 'shift-tab'
  | 'escape'
  | 'blur'
  | 'scroll'
  | 'programmatic';

export interface InlineEditorConfig {
  /** Parent container for positioning the textarea. */
  container: HTMLElement;
  /** Scroll container to listen for scroll events. */
  scrollContainer: HTMLElement;
  layoutEngine: LayoutEngine;
  scrollManager: ScrollManager;
  cellStore: CellStore;
  dataView: DataView;
  theme: SpreadsheetTheme;
  columnTitle?: (col: number) => string | undefined;
  isCellEditable?: (row: number, col: number) => boolean;
  unavailableMessage?: () => string | undefined;
  /** Called when the editor commits a changed value. */
  onCommit: (row: number, col: number, oldValue: CellValue, newValue: CellValue) => void;
  /** Called when the editor closes, with the reason for closing. */
  onClose: (reason: EditorCloseReason) => void;
  /** Number of frozen rows (0 = none). */
  frozenRows?: number;
  /** Number of frozen columns (0 = none). */
  frozenColumns?: number;
}

export interface InlineInput {
  row: number;
  col: number;
  originalValue: CellValue;
  value: string;
}

export interface InlineEditorHooks {
  exactText?: boolean;
  keepOnScroll?: boolean;
  label?: (input: InlineInput) => string | undefined;
  open?: (input: InlineInput) => void;
  beforeCommit?: (input: InlineInput, reason: EditorCloseReason) => boolean | 'handled' | undefined;
  close?: (input: InlineInput, reason: EditorCloseReason) => void;
}

export class InlineEditor {
  private config: InlineEditorConfig;
  private textarea: HTMLTextAreaElement | null = null;
  private reference?: HTMLSpanElement;
  private currentRow = -1;
  private currentCol = -1;
  private originalValue: CellValue = null;
  private _isEditing = false;
  private scrollHandler: (() => void) | null = null;
  private _mergeManager: MergeManager | null = null;
  private currentMergeRegion: MergedRegion | null = null;
  private hooks: InlineEditorHooks = {};
  private hiddenTarget = false;
  private physicalRow?: number;

  constructor(config: InlineEditorConfig) {
    this.config = config;
  }

  /** Set the merge manager for merge-aware editing. */
  setMergeManager(mm: MergeManager): void {
    this._mergeManager = mm;
  }

  /** Update theme for runtime theme switching. */
  setTheme(theme: SpreadsheetTheme): void {
    this.config = { ...this.config, theme };
    // Re-style textarea if currently editing
    this.styleTextarea();
    this.positionTextarea();
  }

  get isEditing(): boolean {
    return this._isEditing;
  }

  /** Resume typing without resetting the draft or selection. */
  focus(): void {
    this.textarea?.focus({ preventScroll: true });
  }

  /** A menu can borrow keyboard focus while the draft keeps its selection. */
  get draftSelection() {
    const field = this.textarea;
    if (!field || !this.isEditing) return undefined;
    return { start: field.selectionStart, end: field.selectionEnd, direction: field.selectionDirection };
  }

  /** Preserve source strings for both editor commits and clipboard operations. */
  get exactText(): boolean {
    return this.hooks.exactText ?? false;
  }

  get editingRow(): number {
    return this.currentRow;
  }

  get editingCol(): number {
    return this.currentCol;
  }

  /** Current input, including a deliberately empty draft. */
  get draftText(): string | undefined {
    return this.textarea?.value;
  }

  get input(): InlineInput | undefined {
    return this.textarea ? {row:this.currentRow,col:this.currentCol,originalValue:this.originalValue,value:this.textarea.value} : undefined;
  }

  setHooks(hooks: InlineEditorHooks): void { this.hooks = hooks; }

  /** Reposition the same input without losing selection or an IME composition. */
  relocate(position?: {row:number;col:number}): void {
    this.hiddenTarget = !position;
    this.physicalRow = position ? this.config.dataView.getPhysicalRow(position.row) : undefined;
    if (position) { this.currentRow = position.row; this.currentCol = position.col; }
    this.positionTextarea();
    this.labelTextarea();
  }

  /** A sort can move an input, a filter can temporarily hide its row. */
  refreshRow(): number | undefined {
    if (!this._isEditing || this.physicalRow === undefined) return;
    const logical = this.config.dataView.getLogicalRow(this.physicalRow);
    this.hiddenTarget = logical === undefined;
    if (logical !== undefined) this.currentRow = logical;
    this.positionTextarea();
    this.labelTextarea();
    return logical;
  }

  /** Reusing an index does not establish that it still identifies the draft. */
  invalidateRows(first: number, end: number): void {
    if (this._isEditing && this.physicalRow !== undefined && this.physicalRow >= first && this.physicalRow < end) {
      this.relocate();
    }
  }

  private labelTextarea(): void {
    const input = this.input;
    const label = input && this.hooks.label?.(input);
    if (label) this.textarea?.setAttribute('aria-label',label);
  }

  /**
   * Open the editor on the given cell. If already editing, commits the
   * current cell first.
   */
  open(row: number, col: number, initialText?: string, original?: CellValue, focus = true): void {
    if (this._isEditing) {
      if (!this.commitAndClose('programmatic')) return;
    }
    this.hiddenTarget = false;

    // Merge-aware: redirect to anchor cell
    this.currentMergeRegion = this._mergeManager?.getMergedRegion(row, col) ?? null;
    if (this.currentMergeRegion) {
      row = this.currentMergeRegion.startRow;
      col = this.currentMergeRegion.startCol;
    }

    this.currentRow = row;
    this.currentCol = col;

    // Read current cell value (translate logical → physical for CellStore access)
    const physRow = this.config.dataView.getPhysicalRow(row);
    this.physicalRow = physRow;
    const cellData = this.config.cellStore.get(physRow, col);
    this.originalValue = original !== undefined ? original : cellInput(cellData);

    // Create textarea
    this.textarea = document.createElement('textarea');
    // If initialText provided (type-to-edit), use it instead of cell value
    if (initialText !== undefined) {
      this.textarea.value = initialText;
    } else {
      this.textarea.value = this.originalValue != null ? String(this.originalValue) : '';
    }

    // Position and style
    this.positionTextarea();
    this.styleTextarea();
    this.labelTextarea();

    // Append to container
    this.config.container.appendChild(this.textarea);
    if (focus) this.textarea.focus();
    if (initialText !== undefined) {
      // Type-to-edit: cursor at end of initial text
      const len = this.textarea.value.length;
      this.textarea.setSelectionRange(len, len);
    } else if (focus) {
      this.textarea.select();
    }

    // Textarea keyboard handler
    this.textarea.addEventListener('keydown', this.handleTextareaKeyDown);

    // Scroll handler: commit and close on scroll (only for non-frozen cells)
    this.scrollHandler = () => {
      if (this._isEditing) {
        if (this.hooks.keepOnScroll) {
          this.positionTextarea();
          return;
        }
        const frozenRows = this.config.frozenRows ?? 0;
        const frozenCols = this.config.frozenColumns ?? 0;
        const inFrozenRow = this.currentRow < frozenRows;
        const inFrozenCol = this.currentCol < frozenCols;
        // Corner cells (both frozen) never move — don't close
        // Frozen-row cells only move horizontally — close only on horizontal scroll
        // Frozen-col cells only move vertically — close only on vertical scroll
        // Main cells move both ways — always close
        if (inFrozenRow && inFrozenCol) {
          // Corner: never close on scroll
          return;
        }
        this.commitAndClose('scroll');
      }
    };
    this.config.scrollContainer.addEventListener('scroll', this.scrollHandler, { passive: true });

    this._isEditing = true;
    this.hooks.open?.(this.input!);
  }

  /**
   * Commit the current value and close the editor.
   * If the value hasn't changed, no commit event is fired.
   */
  commitAndClose(reason: EditorCloseReason): boolean {
    if (!this._isEditing || !this.textarea) return true;

    const newValueStr = this.textarea.value;

    // Coerce first so comparison uses the same type as originalValue
    const coerced = this.exactText ? newValueStr : this.coerceValue(newValueStr);

    // Only fire commit if value actually changed
    const changed = this.exactText ? newValueStr !== String(this.originalValue ?? '') : coerced !== this.originalValue;
    if (changed) {
      const field = this.textarea;
      const allowed = this.hooks.beforeCommit?.(this.input!,reason);
      if (field !== this.textarea) return false;
      // A refused background commit must not take input from the current
      // control. Reporting validity can also move focus to this textarea.
      const active = field.ownerDocument.activeElement;
      const retainFocus = active === field || active === field.ownerDocument.body;
      if (allowed === false) {
        if (retainFocus) this.focus();
        this.positionTextarea();
        return false;
      }
      // A host can handle a filtered draft by its own stable ID. A local
      // write needs the original record and a currently editable target.
      if (allowed !== 'handled') {
        if (!this.canWriteTarget()) {
          if (retainFocus) this.focus();
          this.positionTextarea();
          const message = retainFocus && this.config.unavailableMessage?.();
          if (message) {
            field.setCustomValidity(message);
            field.reportValidity();
            field.setCustomValidity('');
          }
          return false;
        }
        this.config.onCommit(this.currentRow, this.currentCol, this.originalValue, coerced);
      }
    }

    this.close(reason);
    return true;
  }

  private canWriteTarget(): boolean {
    const row = this.physicalRow;
    if (row === undefined || row < 0 || this.hiddenTarget ||
        this.config.dataView.getPhysicalRow(this.currentRow) !== row) return false;
    return this.config.isCellEditable?.(this.currentRow, this.currentCol) ??
      !this.config.cellStore.get(row, this.currentCol)?.readOnly;
  }

  /**
   * Cancel editing and close without committing.
   */
  cancelAndClose(reason: 'escape' | 'programmatic' = 'escape'): void {
    this.close(reason);
  }

  private coerceValue(str: string): CellValue {
    if (str === '') return null;

    // If original was a number, try to parse back to number
    if (typeof this.originalValue === 'number') {
      const num = Number(str);
      if (!isNaN(num)) return num;
    }

    // If original was a boolean, try to parse back
    if (typeof this.originalValue === 'boolean') {
      if (str.toLowerCase() === 'true') return true;
      if (str.toLowerCase() === 'false') return false;
    }

    return str;
  }

  /** Refresh geometry without changing the address, hidden state or selection. */
  positionTextarea(): void {
    if (!this.textarea) return;

    const le = this.config.layoutEngine;
    const sm = this.config.scrollManager;
    const frozenRows = this.config.frozenRows ?? 0;
    const frozenCols = this.config.frozenColumns ?? 0;

    let x: number;
    let y: number;
    let width: number;
    let height: number;

    if (this.currentMergeRegion) {
      // For merged cells, compute rect spanning the full region
      const startRect = le.getCellRect(
        this.currentMergeRegion.startRow,
        this.currentMergeRegion.startCol,
      );
      const endRect = le.getCellRect(
        this.currentMergeRegion.endRow,
        this.currentMergeRegion.endCol,
      );
      const scrollXOffset = this.currentCol < frozenCols ? 0 : sm.scrollX;
      const scrollYOffset = this.currentRow < frozenRows ? 0 : sm.scrollY;
      x = startRect.x - scrollXOffset;
      y = startRect.y - scrollYOffset;
      width = endRect.x + endRect.width - startRect.x;
      height = endRect.y + endRect.height - startRect.y;
    } else {
      // getCellRect returns absolute coordinates (including header/rowNumber offsets)
      const cellRect = le.getCellRect(this.currentRow, this.currentCol);
      const scrollXOffset = this.currentCol < frozenCols ? 0 : sm.scrollX;
      const scrollYOffset = this.currentRow < frozenRows ? 0 : sm.scrollY;
      x = cellRect.x - scrollXOffset;
      y = cellRect.y - scrollYOffset;
      width = cellRect.width;
      height = cellRect.height;
    }

    const s = this.textarea.style;
    const viewport = this.config.scrollContainer;
    // A sort can move an open draft outside the viewport even in a grid
    // that normally commits on scroll. Keep it reachable without scrolling.
    const { clientWidth, clientHeight } = viewport;
    if (clientHeight && clientWidth) {
      const left = this.currentCol < frozenCols ? le.rowNumberWidth : le.rowNumberWidth + le.getFrozenColsWidth(frozenCols);
      const top = this.currentRow < frozenRows ? le.headerHeight : le.headerHeight + le.getFrozenRowsHeight(frozenRows);
      const detached = this.hiddenTarget || x < left || y < top ||
        x + width > clientWidth || y + height > clientHeight;
      this.textarea.dataset.attached = String(!detached);
      if (detached) {
        // Cover the row underneath so its adjacent values cannot be
        // mistaken for data belonging to the detached draft.
        height = Math.min(height || le.rowHeight, clientHeight);
        y = this.hiddenTarget ? clientHeight - height : Math.min(Math.max(top, y), clientHeight - height);
        x = Math.min(120, Math.floor(clientWidth / 3));
        width = clientWidth - x;
        this.showReference(y, x, height);
      } else {
        this.reference?.remove();
        this.reference = undefined;
      }
    }
    s.position = 'absolute';
    s.left = `${x}px`;
    s.top = `${y}px`;
    s.width = `${width}px`;
    s.height = `${height}px`;
    s.zIndex = '20'; // Above scroll container (z:10)
  }

  private showReference(y: number, width: number, height: number): void {
    if (!this.reference) {
      this.reference = this.config.container.ownerDocument.createElement('span');
      this.reference.addEventListener('mousedown', e => e.preventDefault());
      this.reference.addEventListener('click', () => this.focus());
      this.config.container.appendChild(this.reference);
    }
    const { theme, columnTitle } = this.config;
    const column = columnTitle?.(this.currentCol) || String(this.currentCol + 1);
    const address = (this.hiddenTarget ? '—' : this.currentRow + 1) + ' · ' + column;
    if (this.reference.textContent !== address) this.reference.textContent = address;
    this.reference.title = address;
    Object.assign(this.reference.style, {
      position: 'absolute', zIndex: '20', left: '0', top: y + 'px', width: width + 'px',
      height: height + 'px', lineHeight: height + 'px', boxSizing: 'border-box',
      color: theme.colors.headerText, backgroundColor: theme.colors.headerBackground,
      fontFamily: theme.fonts.header, fontSize: theme.fonts.headerSize + 'px', fontWeight: '600',
      whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', padding: '0 8px',
      textAlign: 'center', userSelect: 'none', cursor: 'text',
    });
  }

  private styleTextarea(): void {
    if (!this.textarea) return;

    const theme = this.config.theme;
    const s = this.textarea.style;

    s.padding = `${theme.dimensions.cellPadding}px`;
    s.margin = '0';
    s.border = `${theme.borders.activeCellWidth}px solid ${theme.colors.activeCellBorder}`;
    s.outline = 'none';
    s.resize = 'none';
    s.overflow = 'hidden';
    s.boxSizing = 'border-box';
    s.font = `${theme.fonts.cellSize}px ${theme.fonts.cell}`;
    s.color = theme.colors.cellText;
    s.backgroundColor = theme.colors.cellEditBackground;
  }

  private handleTextareaKeyDown = (e: KeyboardEvent): void => {
    switch (e.key) {
      case 'Enter':
        if (!e.shiftKey) {
          e.preventDefault();
          this.commitAndClose('enter');
        } else {
          e.preventDefault();
          this.commitAndClose('shift-enter');
        }
        break;
      case 'Escape':
        e.preventDefault();
        this.cancelAndClose();
        break;
      case 'Tab':
        e.preventDefault();
        this.commitAndClose(e.shiftKey ? 'shift-tab' : 'tab');
        break;
    }

    // Stop propagation so navigation handlers don't fire.
    // This is a safety measure — since the textarea is not inside the
    // scroll container, keyboard events wouldn't reach EventTranslator
    // anyway, but we stop them to prevent any bubbling to the container.
    e.stopPropagation();
  };

  private close(reason: EditorCloseReason): void {
    if (!this._isEditing) return;

    const input = this.input;
    this._isEditing = false;

    this.reference?.remove();
    this.reference = undefined;
    // Remove textarea
    if (this.textarea) {
      this.textarea.removeEventListener('keydown', this.handleTextareaKeyDown);
      if (this.textarea.parentNode) {
        this.textarea.parentNode.removeChild(this.textarea);
      }
      this.textarea = null;
    }

    // Remove scroll listener
    if (this.scrollHandler) {
      this.config.scrollContainer.removeEventListener('scroll', this.scrollHandler);
      this.scrollHandler = null;
    }

    this.config.onClose(reason);
    if (input) this.hooks.close?.(input,reason);
  }

  /** Clean up when the engine is destroyed. */
  destroy(): void {
    if (this._isEditing) {
      this.close('programmatic');
    }
  }
}
