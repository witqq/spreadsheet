// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * Pure functions for clipboard data serialization and deserialization.
 *
 * TSV (tab-separated values) for plain text copy/paste.
 * HTML table for Excel/Google Sheets interop.
 */

import type { CellValue } from '../types/interfaces';

/**
 * Serialize a 2D array of cell values to TSV.
 * Rows separated by newlines, cells by tabs.
 */
export function serializeToTSV(data: CellValue[][], exactText = false): string {
  return data.map((row) => {
    const fields = row.map(formatCellValue);
    if (!exactText) return fields.join('\t');
    // A blank single-cell row must survive even at the end of a selection.
    if (fields.length === 1 && fields[0] === '') return '""';
    return fields.map((text) =>
      /^"|[\t\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text,
    ).join('\t');
  }).join('\n');
}

/**
 * Serialize a 2D array of cell values to an HTML table.
 * Compatible with Excel and Google Sheets paste.
 */
export function serializeToHTML(data: CellValue[][]): string {
  const rows = data
    .map((row) => {
      const cells = row.map((cell) => `<td>${escapeHTML(formatCellValue(cell))}</td>`).join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');
  return `<table>${rows}</table>`;
}

/**
 * Parse TSV string into a 2D array of cell values.
 * Handles \r\n and \n line endings. Trailing empty line is stripped.
 */
export function parseTSV(text: string, exactText = false): CellValue[][] {
  if (!text) return [];
  if (exactText) return parseExactTSV(text);
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.map((line) => line.split('\t').map(coerceValue));
}

/** Only separators outside quoted fields delimit cells. Keep embedded line endings intact. */
function parseExactTSV(text: string): string[][] {
  const rows: string[][] = [[]];
  // Match a complete quoted field or treat unmatched quotes as literal text.
  const field = /"((?:[^"]|"")*)"(?=[\t\r\n]|$)|[^\t\r\n]*/y;
  while (true) {
    const match = field.exec(text)!;
    const value = match[1] === undefined ? match[0] : match[1].replace(/""/g, '"');
    rows[rows.length - 1].push(value);
    if (field.lastIndex === text.length) return rows;
    const separator = text[field.lastIndex++];
    if (separator === '\t') continue;
    if (separator === '\r' && text[field.lastIndex] === '\n') field.lastIndex++;
    if (field.lastIndex === text.length) return rows;
    rows.push([]);
  }
}

/**
 * Parse an HTML table into a 2D array of cell values.
 * Handles Excel, Google Sheets, and standard HTML table formats.
 * Returns null if no table found.
 */
export function parseHTML(html: string, exactText = false): CellValue[][] | null {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const table = doc.querySelector('table');
  if (!table) return null;
  if (exactText) {
    for (const br of table.querySelectorAll('br')) br.replaceWith('\n');
  }

  const result: CellValue[][] = [];
  const rows = table.querySelectorAll('tr');
  for (const row of rows) {
    const cells = row.querySelectorAll('td, th');
    const rowData: CellValue[] = [];
    for (const cell of cells) {
      const text = cell.textContent ?? '';
      rowData.push(exactText ? text : coerceValue(text.trim()));
    }
    result.push(rowData);
  }
  return result.length > 0 ? result : null;
}

function formatCellValue(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function escapeHTML(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r/g, '&#13;');
}

/** Coerce string to typed value: number, boolean, or string. Empty → null. */
function coerceValue(text: string): CellValue {
  if (text === '') return null;
  const num = Number(text);
  if (!isNaN(num) && text.trim() !== '') return num;
  const lower = text.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return text;
}
