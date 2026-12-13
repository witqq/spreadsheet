// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

import type { CellStore } from '../model/cell-store';
import type { CellValue } from '../types/interfaces';
import type { Command } from './command';
import { BatchCellEditCommand } from './batch-cell-edit-command';

/**
 * Command for editing a single cell value.
 * Supports undo by restoring the previous value.
 */
export class CellEditCommand implements Command {
  readonly description: string;
  private readonly change: BatchCellEditCommand;

  constructor(
    cellStore: CellStore,
    row: number,
    col: number,
    oldValue: CellValue,
    newValue: CellValue,
  ) {
    this.description = `Edit cell (${row}, ${col})`;
    this.change = new BatchCellEditCommand(cellStore,[{row,col,oldValue,newValue}]);
  }

  get affectedCells(): ReadonlyArray<{
    row: number;
    col: number;
    oldValue: CellValue;
    newValue: CellValue;
  }> {
    return this.change.affectedCells;
  }

  execute(): void {
    this.change.execute();
  }

  undo(): void {
    this.change.undo();
  }
}
