// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * Tokenizer — converts formula strings into a stream of tokens.
 *
 * Supports: numbers, strings, cell references (A1, $A$1), ranges (A1:B10),
 * function names, operators (+, -, *, /, ^, =, <>, <, >, <=, >=, &),
 * parentheses, commas, and boolean literals (TRUE, FALSE).
 */

import { FormulaBudget } from './budget';
import { FormulaError, FormulaErrorType } from './types';

export enum TokenType {
  Number = 'Number',
  String = 'String',
  Boolean = 'Boolean',
  Error = 'Error',
  WorkbookMarker = 'WorkbookMarker',
  CellRef = 'CellRef',
  FunctionName = 'FunctionName',
  Operator = 'Operator',
  OpenParen = 'OpenParen',
  CloseParen = 'CloseParen',
  Comma = 'Comma',
  Colon = 'Colon',
  EOF = 'EOF',
}

export interface Token {
  type: TokenType;
  value: string;
  position: number;
}

const CELL_REF_RE = /^\$?[A-Z]+\$?\d+/i;
const NUMBER_RE = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const DECIMAL_COMMA_RE = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?/;

/** Decimal source value, an overflow error, or undefined for nonnumeric input. */
export function parseFormulaNumber(input: string): number | FormulaError | undefined {
  const raw=input.trim(), magnitude=raw.replace(/^[+-]/,'');
  if (!magnitude || DECIMAL_COMMA_RE.exec(magnitude)?.[0] !== magnitude) return undefined;
  const number=Number(raw.replace(',','.'));
  return Number.isFinite(number) ? number : new FormulaError(FormulaErrorType.NUM,'Number outside the numeric range');
}
const TWO_CHAR_OPS = new Set(['<>', '<=', '>=']);
const SINGLE_OPS = new Set(['+', '-', '*', '/', '^', '=', '<', '>', '&', '%']);
const BOOLEANS = new Set(['TRUE', 'FALSE']);

/** Source budgets count the expression; a leading formula marker is presentation syntax. */
export function formulaBody(source: string): string {
  return source.startsWith('=') ? source.slice(1) : source;
}
const ERROR_LITERALS = Object.values(FormulaErrorType);

/** Prefix formula-like worksheet text with one apostrophe in a source-only document. */
export function escapeCellText(value: string): string {
  return /^'*=/.test(value) ? "'" + value : value;
}

export { literalCellText } from '@witqq/spreadsheet';

/**
 * Tokenize a formula string (without leading '=').
 */
export function tokenize(formula: string, budget = new FormulaBudget(), decimalComma = false): Token[] {
  budget.source(formula);
  const tokens: Token[] = [];
  visitFormulaTokens(formula, token => tokens.push(token), decimalComma);
  return tokens;
}

/** Walk source text for a parser or file-format translation without evaluating any cell. */
export function visitFormulaTokens(formula: string, visit: (token: Token) => void, decimalComma = false): void {
  let previous: Token | undefined;
  const emit = (token: Token) => { previous = token; visit(token); };
  const parens: boolean[]=[];
  let functions=0;
  let pos = 0;

  while (pos < formula.length) {
    const ch = formula[pos];

    // Skip whitespace
    if (ch === ' ' || ch === '\t') {
      pos++;
      continue;
    }

    // String literal
    if (ch === '"') {
      const start = pos;
      pos++;
      let str = '';
      let terminated = false;
      while (pos < formula.length) {
        if (formula[pos] === '"') {
          if (pos + 1 < formula.length && formula[pos + 1] === '"') {
            str += '"';
            pos += 2;
          } else {
            pos++;
            terminated = true;
            break;
          }
        } else {
          str += formula[pos];
          pos++;
        }
      }
      if (!terminated && decimalComma)
        throw new FormulaError(FormulaErrorType.VALUE, 'Unterminated string literal');
      emit({ type: TokenType.String, value: str, position: start });
      continue;
    }

    if (ch === '#') {
      const literal = ERROR_LITERALS.find(value => formula.slice(pos, pos + value.length).toUpperCase() === value);
      if (literal) {
        emit({ type: TokenType.Error, value: literal, position: pos });
        pos += literal.length;
        continue;
      }
    }

    // Error literals and quoted strings above consume their own punctuation.
    // Remaining markers belong to sheet names, external workbooks or structured references.
    if (ch === '!' || ch === '[' || ch === ']' || ch === "'") {
      emit({type:TokenType.WorkbookMarker, value:ch, position:pos++});
      continue;
    }

    // Number
    const numMatch = formula.slice(pos).match(decimalComma && !functions ? DECIMAL_COMMA_RE : NUMBER_RE);
    if (numMatch && (!previous || !isCellRefPrecursor(previous))) {
      emit({ type: TokenType.Number, value: numMatch[0].replace(',','.'), position: pos });
      pos += numMatch[0].length;
      continue;
    }

    // Two-character operators
    if (pos + 1 < formula.length && TWO_CHAR_OPS.has(formula.slice(pos, pos + 2))) {
      emit({ type: TokenType.Operator, value: formula.slice(pos, pos + 2), position: pos });
      pos += 2;
      continue;
    }

    // Single-character operators
    if (SINGLE_OPS.has(ch)) {
      emit({ type: TokenType.Operator, value: ch, position: pos });
      pos++;
      continue;
    }

    // Parentheses
    if (ch === '(') {
      const call = previous?.type === TokenType.FunctionName;
      parens.push(call);
      if (call) functions++;
      emit({ type: TokenType.OpenParen, value: '(', position: pos });
      pos++;
      continue;
    }
    if (ch === ')') {
      if (parens.pop()) functions--;
      emit({ type: TokenType.CloseParen, value: ')', position: pos });
      pos++;
      continue;
    }

    // Comma
    if (ch === ',') {
      emit({ type: TokenType.Comma, value: ',', position: pos });
      pos++;
      continue;
    }

    // Colon (for ranges)
    if (ch === ':') {
      emit({ type: TokenType.Colon, value: ':', position: pos });
      pos++;
      continue;
    }

    // Cell reference or function name (starts with letter or $)
    if (/[A-Za-z$_]/.test(ch)) {
      const start = pos;
      // Try cell reference first
      const cellMatch = formula.slice(pos).match(CELL_REF_RE);
      if (cellMatch && !/^[A-Za-z0-9_.(]/.test(formula.slice(pos + cellMatch[0].length).trimStart())) {
        emit({ type: TokenType.CellRef, value: cellMatch[0].toUpperCase(), position: start });
        pos += cellMatch[0].length;
        continue;
      }

      // Identifier (function name or boolean)
      if (ch === '$') {
        emit({ type: TokenType.Operator, value: ch, position: pos++ });
        continue;
      }
      let ident = '';
      while (pos < formula.length && /[A-Za-z0-9_.]/.test(formula[pos])) {
        ident += formula[pos];
        pos++;
      }
      const upper = ident.toUpperCase();
      if (BOOLEANS.has(upper)) {
        emit({ type: TokenType.Boolean, value: upper, position: start });
      } else {
        emit({ type: TokenType.FunctionName, value: upper, position: start });
      }
      continue;
    }

    if (decimalComma)
      throw new FormulaError(FormulaErrorType.VALUE, 'Unexpected character at position ' + pos);
    pos++;
  }

  emit({ type: TokenType.EOF, value: '', position: pos });
}

/** Check if previous token could be part of a cell ref (to disambiguate numbers). */
function isCellRefPrecursor(token: Token): boolean {
  return token.type === TokenType.CellRef;
}
