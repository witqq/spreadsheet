// SPDX-License-Identifier: BUSL-1.1
import { FormulaError, FormulaErrorType } from './types';
import type { RangeNode } from './parser';

export interface FormulaLimits {
  maxWork: number;
  maxReferences: number;
  maxLength: number;
  maxDepth: number;
  /** Maximum number of cell-to-cell reads on one evaluated dependency path. */
  maxDependencyDepth: number;
  maxResultLength: number;
}

const defaults: FormulaLimits = {
  maxDependencyDepth: Number.MAX_SAFE_INTEGER,
  maxWork: 2000000, maxReferences: 250000, maxLength: 8192, maxDepth: 64, maxResultLength: 1000000,
};

/** Reuse one budget for all calculations belonging to a single request or recalculation pass. */
export class FormulaBudget {
  readonly limits: Readonly<FormulaLimits>;
  private work: number;
  private references: number;
  private depth = 0;

  constructor(limits: Partial<FormulaLimits> = {}) {
    this.limits = Object.freeze({ ...defaults, ...limits });
    if (Object.values(this.limits).some(n => !Number.isSafeInteger(n) || n < 0))
      throw new RangeError('Formula limits must be nonnegative safe integers');
    this.work = this.limits.maxWork;
    this.references = this.limits.maxReferences;
  }

  spend(count = 1): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > this.work)
      throw new FormulaError(FormulaErrorType.NUM, 'Formula work limit exceeded');
    this.work -= count;
  }

  source(text: string): void {
    if (text.length > this.limits.maxLength) throw new FormulaError(FormulaErrorType.NUM, 'Formula is too long');
    this.spend(text.length);
  }

  reference(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0 || count > this.references)
      throw new FormulaError(FormulaErrorType.NUM, 'Formula reference limit exceeded');
    this.spend(count);
    this.references -= count;
  }

  nested<T>(body: () => T): T {
    if (this.depth >= this.limits.maxDepth) throw new FormulaError(FormulaErrorType.NUM, 'Formula depth limit exceeded');
    this.spend(); this.depth++;
    try { return body(); } finally { this.depth--; }
  }

  text(length: number): void {
    if (length > this.limits.maxResultLength) throw new FormulaError(FormulaErrorType.NUM, 'Formula text limit exceeded');
    this.spend(length);
  }
}

export interface FormulaEvaluationOptions {
  budget?: FormulaBudget;
  bounds?: { rows: number; columns: number };
  /** Treat absent, nonnumeric or disputed inputs as errors, including references inside aggregates. */
  numericReferences?: boolean | 'arithmetic';
}

export function isAddress(row: number, col: number): boolean {
  return Number.isSafeInteger(row) && Number.isSafeInteger(col) && row >= 0 && col >= 0;
}

export function checkAddress(row: number, col: number, bounds?: FormulaEvaluationOptions['bounds']): void {
  if (!isAddress(row,col) || (bounds && (row >= bounds.rows || col >= bounds.columns)))
    throw new FormulaError(FormulaErrorType.REF, 'Cell reference is outside the sheet');
}

export function visitRange(range: RangeNode, budget: FormulaBudget, bounds: FormulaEvaluationOptions['bounds'],
  visit: (row: number, col: number) => void): void {
  checkAddress(range.start.row, range.start.col, bounds);
  checkAddress(range.end.row, range.end.col, bounds);
  const top = Math.min(range.start.row, range.end.row), bottom = Math.max(range.start.row, range.end.row);
  const left = Math.min(range.start.col, range.end.col), right = Math.max(range.start.col, range.end.col);
  budget.reference((bottom-top+1)*(right-left+1));
  for (let row=top; row<=bottom; row++) for(let col=left; col<=right; col++) visit(row,col);
}
