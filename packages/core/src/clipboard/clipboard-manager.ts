// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * ClipboardManager — handles copy, cut, and paste operations.
 *
 * Listens for native clipboard events on the scroll container.
 * Serializes selected cells as TSV + HTML table on copy/cut.
 * Parses HTML tables (Excel/Sheets) or TSV on paste.
 * All data modifications are undoable via BatchCellEditCommand.
 */

import { cellInput, type CellStore } from '../model/cell-store';
import type { SelectionManager } from '../selection/selection-manager';
import type { CommandManager } from '../commands/command-manager';
import type { EventBus } from '../events/event-bus';
import { isTextInput } from '../events/is-text-input';
import type { DataView } from '../dataview/data-view';
import type { CellValue } from '../types/interfaces';
import { BatchCellEditCommand } from '../commands/batch-cell-edit-command';
import type { CellEdit } from '../commands/batch-cell-edit-command';
import { serializeToTSV, serializeToHTML, parseTSV, parseHTML } from './clipboard-serializer';

/** A source range in its original display order, independent of later selection changes. */
export interface ClipboardRange {
  readonly physicalRows: readonly number[];
  readonly startCol: number;
  readonly endCol: number;
}

export interface ClipboardManagerConfig {
  cellStore: CellStore;
  dataView: DataView;
  selectionManager: SelectionManager;
  commandManager: CommandManager;
  eventBus: EventBus;
  /** Returns true when the inline editor is active (clipboard events pass through). */
  isEditing: () => boolean;
  /** Follow the editor's current input policy, including hooks installed after mount. */
  isExactText?: () => boolean;
  /** Returns true when the cell at (visual row, col) is editable. */
  isCellEditable: (row: number, col: number) => boolean;
  /** Callback to trigger re-render after data changes. */
  onDataChange: () => void;
}

export class ClipboardManager {
  private readonly cellStore: CellStore;
  private readonly dataView: DataView;
  private readonly selectionManager: SelectionManager;
  private readonly commandManager: CommandManager;
  private readonly eventBus: EventBus;
  private readonly isEditing: () => boolean;
  private readonly isExactText: () => boolean;
  private readonly isCellEditable: (row: number, col: number) => boolean;
  private readonly onDataChange: () => void;
  private scrollContainer: HTMLElement | null = null;

  constructor(config: ClipboardManagerConfig) {
    this.cellStore = config.cellStore;
    this.dataView = config.dataView;
    this.selectionManager = config.selectionManager;
    this.commandManager = config.commandManager;
    this.eventBus = config.eventBus;
    this.isEditing = config.isEditing;
    this.isExactText = config.isExactText ?? (() => false);
    this.isCellEditable = config.isCellEditable;
    this.onDataChange = config.onDataChange;
  }

  /** Attach clipboard event listeners to the scroll container. */
  attach(scrollContainer: HTMLElement): void {
    this.scrollContainer = scrollContainer;
    scrollContainer.addEventListener('copy', this.handleCopy);
    scrollContainer.addEventListener('cut', this.handleCut);
    scrollContainer.addEventListener('paste', this.handlePaste);
  }

  /** Detach all clipboard event listeners. */
  detach(): void {
    if (this.scrollContainer) {
      this.scrollContainer.removeEventListener('copy', this.handleCopy);
      this.scrollContainer.removeEventListener('cut', this.handleCut);
      this.scrollContainer.removeEventListener('paste', this.handlePaste);
      this.scrollContainer = null;
    }
  }

  /**
   * Read selected cell values as a 2D array.
   * Uses the first selected range.
   */
  getSelectedData(): CellValue[][] {
    return this.readRange(this.captureRange());
  }

  /** Keyboard commands use the first range. A menu targets the range under the pointer. */
  captureRange(row = -1, col = -1): ClipboardRange | null {
    const { ranges } = this.selectionManager.getSelection();
    const range = ranges.find(r =>
      (row < 0 || (r.startRow <= row && row <= r.endRow)) &&
      (col < 0 || (r.startCol <= col && col <= r.endCol)),
    );
    if (!range) {
      if (row < 0 || col < 0) return null;
      return { physicalRows: [this.dataView.getPhysicalRow(row)], startCol: col, endCol: col };
    }
    const physicalRows = [];
    for (let r = range.startRow; r <= range.endRow; r++) {
      physicalRows.push(this.dataView.getPhysicalRow(r));
    }
    return { physicalRows, startCol: range.startCol, endCol: range.endCol };
  }

  private visibleRow(physical: number): number | undefined {
    const row = this.dataView.getLogicalRow(physical);
    if (row === undefined || row < 0 || row >= this.selectionManager.rowCount) return;
    return row;
  }

  private readRange(range: ClipboardRange | null, cut?: CellEdit[]): CellValue[][] {
    if (!range) return [];
    const data: CellValue[][] = [];
    for (const physical of range.physicalRows) {
      const row = this.visibleRow(physical);
      if (row === undefined) return [];
      const rowData: CellValue[] = [];
      for (let col = range.startCol; col <= range.endCol; col++) {
        const oldValue = cellInput(this.cellStore.get(physical, col));
        rowData.push(oldValue);
        if (cut && oldValue !== null && this.isCellEditable(row, col)) {
          cut.push({ row: physical, col, oldValue, newValue: null });
        }
      }
      data.push(rowData);
    }
    return data;
  }

  /** Plain text for a context menu copy. */
  getSelectedText(range = this.captureRange()): string | undefined {
    const data = this.readRange(range);
    return data.length ? serializeToTSV(data, this.isExactText()) : undefined;
  }

  private writeSelection(event: ClipboardEvent, data: CellValue[][]): boolean {
    const clipboard = event.clipboardData;
    if (!clipboard) return false;
    const text = serializeToTSV(data, this.isExactText());
    const html = serializeToHTML(data);
    try {
      clipboard.setData('text/plain', text);
      clipboard.setData('text/html', html);
      return true;
    } catch {
      // The browser may expose the transfer object but deny writes.
      return false;
    }
  }

  private handleCopy = (e: ClipboardEvent): void => {
    if (this.isEditing() || isTextInput(e.target)) return;
    e.preventDefault();

    const data = this.getSelectedData();
    if (data.length === 0) return;

    if (!this.writeSelection(e, data)) return;

    this.eventBus.emit('clipboardCopy', {
      rowCount: data.length,
      colCount: data[0]?.length ?? 0,
    });
  };

  private handleCut = (e: ClipboardEvent): void => {
    if (this.isEditing() || isTextInput(e.target)) return;
    e.preventDefault();

    const cut = this.captureCut();
    if (cut && this.writeSelection(e, cut.data)) this.finishCut(cut);
  };

  /** A delayed write must never clear a newer value or a different selection. */
  async cutFromMenu(clipboard: Pick<Clipboard, 'writeText'>, range = this.captureRange()): Promise<boolean> {
    const container = this.scrollContainer;
    if (!container || this.isEditing()) return false;
    const cut = this.captureCut(range);
    if (!cut) return false;
    const sources = cut.edits.map(({ row, col }) => this.cellStore.get(row, col));
    const text = serializeToTSV(cut.data, this.isExactText());
    try {
      await clipboard.writeText(text);
    } catch {
      return false;
    }
    if (this.scrollContainer !== container || this.isEditing()) return false;
    for (const [index, { row, col }] of cut.edits.entries()) {
      const logical = this.visibleRow(row);
      if (logical === undefined ||
          !this.isCellEditable(logical, col) || this.cellStore.get(row, col) !== sources[index]) {
        return false;
      }
    }
    this.finishCut(cut);
    return true;
  }

  private captureCut(range = this.captureRange()) {
    const edits: CellEdit[] = [];
    const data = this.readRange(range, edits);
    return data.length ? { data, edits } : undefined;
  }

  private finishCut({ data, edits }: { data: CellValue[][]; edits: CellEdit[] }): void {
    this.executeEdits(edits);
    this.eventBus.emit('clipboardCut', {
      rowCount: data.length,
      colCount: data[0]?.length ?? 0,
    });
  }

  private handlePaste = (e: ClipboardEvent): void => {
    if (this.isEditing() || isTextInput(e.target)) return;
    e.preventDefault();

    // Try HTML first (Excel/Google Sheets format), fall back to TSV
    const htmlContent = e.clipboardData?.getData('text/html') ?? '';
    const textContent = e.clipboardData?.getData('text/plain') ?? '';

    const exact = this.isExactText();
    const table = htmlContent ? parseHTML(htmlContent, exact) : null;
    this.paste(table ?? parseTSV(textContent, exact));
  };

  /** The classic menu converts numeric fields only. Exact input uses the same TSV as Ctrl+V. */
  pasteFromMenu(text: string, physicalRow: number, col: number): void {
    if (!text || this.isEditing()) return;
    const row = this.visibleRow(physicalRow);
    if (row === undefined || col < 0 || col >= this.selectionManager.colCount) return;
    const container = this.scrollContainer;
    const version = this.cellStore.version;
    this.selectionManager.selectCell(row, col);
    // Selection callbacks can move the selection, change the view, or replace the data.
    const target = this.visibleRow(physicalRow);
    if (target === undefined || this.scrollContainer !== container || this.cellStore.version !== version) return;
    const data = this.isExactText()
      ? parseTSV(text, true)
      : text.split('\n').map(line =>
          line.split('\t').map(raw => raw === '' ? null : isNaN(Number(raw)) ? raw : Number(raw)),
        );
    this.paste(data, { row: target, col });
  }

  private paste(data: CellValue[][], start = this.selectionManager.getSelection().activeCell): void {
    if (!data.length) return;

    const { row: startRow, col: startCol } = start;
    const maxRow = this.selectionManager.rowCount - 1;
    const maxCol = this.selectionManager.colCount - 1;

    const edits: CellEdit[] = [];
    for (let r = 0; r < data.length; r++) {
      const targetRow = startRow + r;
      if (targetRow > maxRow) break;
      const physRow = this.dataView.getPhysicalRow(targetRow);
      if (physRow < 0) continue;
      for (let c = 0; c < data[r].length; c++) {
        const targetCol = startCol + c;
        if (targetCol > maxCol) break;
        if (!this.isCellEditable(targetRow, targetCol)) continue;
        const oldValue = cellInput(this.cellStore.get(physRow, targetCol));
        const newValue = data[r][c];
        edits.push({ row: physRow, col: targetCol, oldValue, newValue });
      }
    }

    this.executeEdits(edits);
    this.eventBus.emit('clipboardPaste', {
      rowCount: data.length,
      colCount: data[0]?.length ?? 0,
      startRow,
      startCol,
    });
  }

  private executeEdits(edits: CellEdit[]): void {
    if (!edits.length) return;
    const command = new BatchCellEditCommand(this.cellStore, edits);
    this.commandManager.execute(command);
    this.eventBus.emit('commandExecute', { description: command.description });
    this.onDataChange();
  }
}
