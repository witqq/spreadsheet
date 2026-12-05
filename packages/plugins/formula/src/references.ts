// SPDX-License-Identifier: BUSL-1.1
import { tokenize, TokenType } from './tokenizer';
import { colLetterToIndex } from './parser';
import { checkAddress } from './budget';

export interface FormulaReference {
  start: number;
  end: number;
  text: string;
  row: number;
  col: number;
  absoluteRow: boolean;
  absoluteCol: boolean;
}

/** Cell operands in source order. Offsets are UTF-16 indices into the supplied formula. */
export function formulaReferences(source: string): FormulaReference[] {
  return tokenize(source).flatMap(token => {
    if (token.type !== TokenType.CellRef) return [];
    const ref = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(token.value)!;
    const row = Number(ref[4]) - 1, col = colLetterToIndex(ref[2]);
    checkAddress(row,col);
    const start = token.position, end = start + token.value.length;
    return [{ start, end, text:source.slice(start,end), row, col, absoluteRow:!!ref[3], absoluteCol:!!ref[1] }];
  });
}
