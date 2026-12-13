// SPDX-License-Identifier: BUSL-1.1
import { colIndexToLetter } from '../../formula/src/parser';
import { scanFormulaReferences, type FormulaReference } from '../../formula/src/references';
import { FormulaError } from '../../formula/src/types';
import type { SpreadsheetSnapshot } from './types';

export function indices(items: readonly { id: string }[]): Map<string, number> {
  const result = new Map<string, number>();
  items.forEach(({ id }, index) => {
    if (!id || result.has(id)) throw new Error('Rows and columns require unique, nonempty IDs');
    result.set(id, index);
  });
  return result;
}

export interface FormulaRebaseEdit {
  row: number;
  column: number;
  value: string;
}

/** Move same-sheet formula operands from the previous layout into the proposed layout. */
export function rebaseFormulaReferences(previous: SpreadsheetSnapshot, proposed: SpreadsheetSnapshot): FormulaRebaseEdit[] {
  const oldRows = indices(previous.rows), oldColumns = indices(previous.columns);
  const newRows = indices(proposed.rows), newColumns = indices(proposed.columns);
  function operand(ref: FormulaReference): string | undefined {
    const priorRow = previous.rows[ref.row], priorColumn = previous.columns[ref.col];
    if (!priorRow || !priorColumn) {
      // Retain the author's out-of-sheet operand unless the edit would bind it to unrelated data.
      return proposed.rows[ref.row] && proposed.columns[ref.col] ? undefined : ref.text;
    }
    const row = newRows.get(priorRow.id);
    const col = newColumns.get(priorColumn.id);
    if (row === undefined || col === undefined) return undefined;
    if (row === ref.row && col === ref.col) return ref.text;
    return (ref.absoluteCol ? '$' : '') + colIndexToLetter(col) + (ref.absoluteRow ? '$' : '') + (row + 1);
  }
  const edits: FormulaRebaseEdit[] = [];
  for (const [row, record] of proposed.rows.entries()) {
    const prior = oldRows.get(record.id);
    if (prior === undefined) continue;
    for (const [column, source] of record.cells.entries()) {
      if (!source.startsWith('=')) continue;
      const key = oldColumns.get(proposed.columns[column]?.id);
      if (key === undefined || previous.rows[prior].cells[key] !== source) continue;
      let end = 0, value = '';
      const scan = scanFormulaReferences(source,previous.calculation?.limits);
      if (scan instanceof FormulaError || scan.workbookScoped) continue;
      const refs = scan.references;
      for (let i = 0; i < refs.length; i++) {
        const first = refs[i], next = refs[i+1];
        value += source.slice(end,first.start);
        const startRef = operand(first);
        if (next && /^\s*:\s*$/.test(source.slice(first.end,next.start))) {
          const endRef = operand(next);
          value += startRef && endRef ? startRef + source.slice(first.end,next.start) + endRef : '#REF!';
          end = next.end;
          i++;
        } else {
          value += startRef ?? '#REF!';
          end = first.end;
        }
      }
      value += source.slice(end);
      if (value !== source) edits.push({row,column,value});
    }
  }
  return edits;
}
