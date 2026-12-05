// SPDX-License-Identifier: BUSL-1.1
import { formulaBody, tokenize, TokenType } from './tokenizer';
import { parseCellRefString } from './parser';
import { FormulaBudget, isAddress, type FormulaLimits } from './budget';
import { FormulaError } from './types';

export interface FormulaReference {
  start: number;
  end: number;
  text: string;
  row: number;
  col: number;
  absoluteRow: boolean;
  absoluteCol: boolean;
}

/** Inspect one formula. A source-budget failure belongs to this cell. */
export function scanFormulaReferences(source: string, limits?: Partial<FormulaLimits>): FormulaReference[] | FormulaError {
  const body = formulaBody(source);
  const offset = source.length - body.length;
  let tokens: ReturnType<typeof tokenize>;
  try {
    tokens = tokenize(body, new FormulaBudget(limits));
  } catch (error) {
    if (error instanceof FormulaError) return error;
    throw error;
  }
  return tokens.flatMap(token => {
    if (token.type !== TokenType.CellRef) return [];
    const {row, col, absRow, absCol} = parseCellRefString(token.value);
    if (!isAddress(row,col)) return [];
    const start = offset + token.position, end = start + token.value.length;
    return [{ start, end, text:source.slice(start,end), row, col, absoluteRow:absRow, absoluteCol:absCol }];
  });
}

/** Addressable cell operands in source order, with UTF-16 offsets into the supplied formula. */
export function formulaReferences(source: string, limits?: Partial<FormulaLimits>): FormulaReference[] {
  const result = scanFormulaReferences(source,limits);
  if (result instanceof FormulaError) throw result;
  return result;
}
