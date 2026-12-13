// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

import type { CellStore } from '../model/cell-store';
import type { CellData, CellValue } from '../types/interfaces';
import type { Command } from './command';

export interface CellEdit {
  readonly row: number;
  readonly col: number;
  readonly oldValue: CellValue;
  readonly newValue: CellValue;
}

/**
 * Command for editing multiple cells in a single undoable operation.
 * Used by clipboard paste, autofill, and other bulk operations.
 */
export class BatchCellEditCommand implements Command {
  /** Shared with plugins even when the widget bundles its own copy of the core. */
  static readonly kind = 'batch-cell-edit';
  readonly kind = BatchCellEditCommand.kind;
  readonly description: string;
  private readonly formulas = new Map<number, Pick<CellData,'value'|'formula'|'type'>>();

  constructor(
    private readonly cellStore: CellStore,
    private readonly edits: readonly CellEdit[],
  ) {
    this.description = `Batch edit (${edits.length} cells)`;
  }

  get affectedCells(): ReadonlyArray<{
    row: number;
    col: number;
    oldValue: CellValue;
    newValue: CellValue;
  }> {
    return this.edits;
  }

  execute(): void {
    this.formulas.clear();
    for (const [index, edit] of this.edits.entries()) {
      // The editable string alone cannot restore the cached result in a
      // workbook without a calculator. Capture each write in execution order.
      const current = this.cellStore.get(edit.row,edit.col);
      if (current?.formula !== undefined && current.formula === edit.oldValue) {
        const {value,formula,type} = current;
        this.formulas.set(index,{value,formula,type});
      }
      this.cellStore.setInput(edit.row, edit.col, edit.newValue);
    }
  }

  undo(): void {
    // Undo in reverse order to correctly handle overlapping edits
    for (let i = this.edits.length - 1; i >= 0; i--) {
      const edit = this.edits[i];
      const formula = this.formulas.get(i);
      if (formula) {
        this.cellStore.set(edit.row,edit.col,{
          ...this.cellStore.get(edit.row,edit.col),...formula,literalSource:undefined,
        });
      } else this.cellStore.setInput(edit.row, edit.col, edit.oldValue);
    }
  }
}
