// SPDX-License-Identifier: BUSL-1.1
import { formulaBody, visitFormulaTokens, TokenType } from './tokenizer';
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

/** Identify worksheet scope and reference spans in a decoded expression, without calculation. */
export function inspectFormulaOperands(body: string, offset = 0) {
  let workbookScoped = false;
  const references: FormulaReference[] = [];
  visitFormulaTokens(body, token => {
    if (token.type === TokenType.WorkbookMarker) workbookScoped = true;
    if (token.type !== TokenType.CellRef) return;
    const {row, col, absRow, absCol} = parseCellRefString(token.value);
    if (!isAddress(row,col)) return;
    const start = offset + token.position, end = start + token.value.length;
    const text = body.slice(token.position, token.position + token.value.length);
    references.push({start,end,text,row,col,absoluteRow:absRow,absoluteCol:absCol});
  });
  return {references, workbookScoped};
}

/** Apply the document's source budget before inspecting operands for a model edit. */
export function scanFormulaReferences(source: string, limits?: Partial<FormulaLimits>) {
  const body = formulaBody(source);
  try {
    new FormulaBudget(limits).source(body);
  } catch (error) {
    if (error instanceof FormulaError) return error;
    throw error;
  }
  return inspectFormulaOperands(body,source.length - body.length);
}

/** Addressable cell operands in source order, with UTF-16 offsets into the supplied formula. */
export function formulaReferences(source: string, limits?: Partial<FormulaLimits>): FormulaReference[] {
  const result = scanFormulaReferences(source,limits);
  if (result instanceof FormulaError) throw result;
  return result.references;
}
