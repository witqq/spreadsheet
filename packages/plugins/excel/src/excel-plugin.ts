// SPDX-License-Identifier: BUSL-1.1
// Copyright (c) 2025 witqq contributors

/**
 * ExcelPlugin — SpreadsheetPlugin for Excel import/export via SheetJS.
 *
 * The package includes SheetJS CE and loads it on first use.
 * Import: parse .xlsx ArrayBuffer, populate CellStore and derive columns.
 * Export: build workbook from CellStore with values, widths, and merges.
 */

import type { SpreadsheetPlugin, PluginAPI, ColumnDef } from '@witqq/spreadsheet';
import { tokenize, TokenType } from '../../formula/src/tokenizer';
import { colIndexToLetter, colLetterToIndex } from '../../formula/src/parser';

export const EXCEL_PLUGIN_NAME = 'excel';

// SheetJS global type (minimal subset we use)
interface SheetJSWorkbook {
  SheetNames: string[];
  Sheets: Record<string, SheetJSWorksheet>;
}

interface SheetJSWorksheet {
  [cellRef: string]: SheetJSCell | unknown;
  '!ref'?: string;
  '!cols'?: Array<{ wch?: number; wpx?: number } | undefined>;
  '!merges'?: Array<{ s: { r: number; c: number }; e: { r: number; c: number } }>;
}

interface SheetJSCell {
  t: string; // 's'=string, 'n'=number, 'b'=boolean, 'd'=date
  v: unknown; // raw value
  w?: string; // formatted text
  z?: string; // number format
  f?: string;
}

export interface SheetJSModule {
  read(data: ArrayBuffer, opts?: Record<string, unknown>): SheetJSWorkbook;
  write(wb: SheetJSWorkbook, opts?: Record<string, unknown>): ArrayBuffer;
  utils: {
    decode_range(range: string): { s: { r: number; c: number }; e: { r: number; c: number } };
    encode_range(range: { s: { r: number; c: number }; e: { r: number; c: number } }): string;
    encode_cell(cell: { r: number; c: number }): string;
    decode_cell(cellRef: string): { r: number; c: number };
    book_new(): SheetJSWorkbook;
    book_append_sheet(wb: SheetJSWorkbook, ws: SheetJSWorksheet, name: string): void;
    aoa_to_sheet(data: unknown[][]): SheetJSWorksheet;
  };
}

async function loadSheetJS(): Promise<SheetJSModule> {
  return import('../vendor/xlsx.mjs');
}

export interface ExcelImportResult {
  columns: ColumnDef[];
  rowCount: number;
  sheetName: string;
}

export interface ExcelExportOptions {
  sheetName?: string;
  includeHeaders?: boolean;
  /** Maximum rows to export (default: all, but browser memory limits apply) */
  maxRows?: number;
}

export class ExcelPlugin implements SpreadsheetPlugin {
  readonly name = EXCEL_PLUGIN_NAME;
  readonly version = '1.0.0';

  private api: PluginAPI | null = null;

  install(api: PluginAPI): void {
    this.api = api;
  }

  destroy(): void {
    this.api = null;
  }

  /**
   * Import an .xlsx file buffer into the grid.
   * Populates CellStore with values and derives ColumnDef from sheet columns.
   * Returns metadata about the imported sheet.
   */
  async importExcel(buffer: ArrayBuffer, sheetIndex = 0): Promise<ExcelImportResult> {
    const engine = this.getEngine();
    const { sheetName, columns, rowCount, cells, merges } = await readExcelSheet(buffer, sheetIndex);
    const store = engine.getCellStore();
    store.clear();
    engine.getMergeManager().clearAll();
    engine.setRowCount(rowCount);
    for (const { row, col, value } of cells) store.setValue(row, col, value);
    for (const range of merges) engine.mergeCells(range);
    engine.requestRender();
    return { sheetName, columns, rowCount };
  }

  /**
   * Export the current grid data to an .xlsx ArrayBuffer.
   */
  async exportExcel(options?: ExcelExportOptions): Promise<ArrayBuffer> {
    const engine = this.getEngine();
    const XLSX = await loadSheetJS();

    const config = engine.getConfig();
    const columns = config.columns;
    const cellStore = engine.getCellStore();
    const includeHeaders = options?.includeHeaders !== false;
    const headerOffset = includeHeaders ? 1 : 0;

    // Build worksheet directly from sparse cells (avoids huge 2D array)
    const ws: SheetJSWorksheet = {};

    // Header row
    if (includeHeaders) {
      for (let c = 0; c < columns.length; c++) {
        const cellRef = XLSX.utils.encode_cell({ r: 0, c });
        ws[cellRef] = { t: 's', v: columns[c].title };
      }
    }

    // Data cells — write directly from sparse cellStore
    const rowLimit = options?.maxRows ?? 1048576;
    let maxRow = -1;
    let maxCol = columns.length - 1;
    for (const { row, col, data } of cellStore.entries()) {
      if (data.value == null || row >= rowLimit) continue;
      const r = row + headerOffset;
      const c = col;
      const cellRef = XLSX.utils.encode_cell({ r, c });
      const v = data.value;
      if (typeof v === 'number') {
        ws[cellRef] = { t: 'n', v };
      } else if (typeof v === 'boolean') {
        ws[cellRef] = { t: 'b', v };
      } else {
        ws[cellRef] = { t: 's', v: String(v) };
      }
      if (data.formula) {
        const formula = moveFormula(data.formula.slice(1), headerOffset, 0);
        if (formula !== undefined) (ws[cellRef] as SheetJSCell).f = formula;
      }
      if (row > maxRow) maxRow = row;
      if (col > maxCol) maxCol = col;
    }

    // Set sheet range
    ws['!ref'] = XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: maxRow + headerOffset, c: maxCol },
    });

    // Set column widths
    ws['!cols'] = columns.map((col) => ({
      wpx: col.width,
    }));

    // Set merged regions
    const mergeManager = engine.getMergeManager();
    const regions = mergeManager.getAllRegions();
    if (regions.length > 0) {
      ws['!merges'] = regions.map((region) => ({
        s: { r: region.startRow + headerOffset, c: region.startCol },
        e: { r: region.endRow + headerOffset, c: region.endCol },
      }));
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, options?.sheetName ?? 'Sheet1');

    return XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  }

  private getEngine() {
    if (!this.api) {
      throw new Error('ExcelPlugin not installed');
    }
    return this.api.engine;
  }
}

// ─── Utility functions ────────────────────────────────────────

export interface ExcelSheet extends ExcelImportResult {
  cells: Array<{ row: number; col: number; value: string | number | boolean }>;
  merges: Array<{ startRow: number; startCol: number; endRow: number; endCol: number }>;
}

/** Decode the first row as headers. No running grid or existing data is mutated. */
export async function readExcelSheet(buffer: ArrayBuffer, sheetIndex = 0): Promise<ExcelSheet> {
  const XLSX = await loadSheetJS();

  const wb = XLSX.read(buffer, { type: 'array' });
  const sheetName = wb.SheetNames[sheetIndex];
  if (!sheetName) {
    throw new Error(`Sheet index ${sheetIndex} not found (${wb.SheetNames.length} sheets available)`);
  }

  const ws = wb.Sheets[sheetName];
  if (!ws || !ws['!ref']) {
    throw new Error(`Sheet "${sheetName}" is empty`);
  }

  const range = XLSX.utils.decode_range(ws['!ref']);
  const headerRow = range.s.r;
  const dataStartRow = headerRow + 1;
  const dataRowCount = range.e.r - dataStartRow + 1;

  // Derive columns from header row
  const columns: ColumnDef[] = [];
  for (let c = range.s.c; c <= range.e.c; c++) {
    const cellRef = XLSX.utils.encode_cell({ r: headerRow, c });
    const cell = ws[cellRef] as SheetJSCell | undefined;
    const headerText = cell?.w ?? cell?.v?.toString() ?? `Column ${c + 1}`;

    // Check a few data cells to infer type
    const colType = inferColumnType(ws, XLSX, dataStartRow, c, Math.min(dataRowCount, 10));

    // Get column width from !cols metadata
    const colMeta = ws['!cols']?.[c];
    const width = colMeta?.wpx ?? (colMeta?.wch ? colMeta.wch * 7 : 100);

    columns.push({
      key: `col_${c}`,
      title: headerText,
      width: Math.max(50, Math.min(300, width)),
      type: colType,
    });
  }
  const cells: ExcelSheet['cells'] = [];
  for (const [ref, entry] of Object.entries(ws)) {
    if (ref.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(ref);
    if (r < dataStartRow || c < range.s.c) continue;
    const cell = entry as SheetJSCell;
    const formula = cell.f && moveFormula(cell.f, -dataStartRow, -range.s.c);
    const value = formula ? '=' + formula : convertCellValue(cell);
    if (value !== null) cells.push({ row: r - dataStartRow, col: c - range.s.c, value });
  }
  const merges = (ws['!merges'] ?? []).filter(({ s }) => s.r >= dataStartRow).map(({ s, e }) => ({
    startRow: s.r - dataStartRow, startCol: s.c - range.s.c,
    endRow: e.r - dataStartRow, endCol: e.c - range.s.c,
  }));
  return { sheetName, columns, rowCount: dataRowCount, cells, merges };
}

/** Rebase same-sheet A1 references when the worksheet includes an extra header row. */
function moveFormula(source: string, rows: number, cols: number): string | undefined {
  // Workbook/sheet references, names with brackets and structured table references
  // belong to workbook scope. Import their cached value into a single sheet.
  if (/[!\[\]']/.test(source.replace(/"(?:[^"]|"")*"/g, ''))) return undefined;
  let result = source;
  try {
    for (const token of tokenize(source).reverse()) {
      if (token.type !== TokenType.CellRef) continue;
      const ref = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(token.value)!;
      const col = colLetterToIndex(ref[2]) + cols;
      const row = Number(ref[4]) + rows;
      if (col < 0 || row < 1) return undefined;
      result = result.slice(0, token.position) + ref[1] + colIndexToLetter(col) + ref[3] + row
        + result.slice(token.position + token.value.length);
    }
    return result;
  } catch {
    return undefined;
  }
}

function inferColumnType(
  ws: SheetJSWorksheet,
  XLSX: SheetJSModule,
  startRow: number,
  col: number,
  sampleSize: number,
): 'number' | 'date' | 'boolean' | 'string' {
  let numberCount = 0;
  let dateCount = 0;
  let boolCount = 0;
  let total = 0;

  for (let r = startRow; r < startRow + sampleSize; r++) {
    const cellRef = XLSX.utils.encode_cell({ r, c: col });
    const cell = ws[cellRef] as SheetJSCell | undefined;
    if (!cell) continue;
    total++;

    switch (cell.t) {
      case 'n':
        numberCount++;
        break;
      case 'd':
        dateCount++;
        break;
      case 'b':
        boolCount++;
        break;
    }
  }

  if (total === 0) return 'string';
  if (numberCount / total >= 0.7) return 'number';
  if (dateCount / total >= 0.7) return 'date';
  if (boolCount / total >= 0.7) return 'boolean';
  return 'string';
}

function convertCellValue(cell: SheetJSCell): string | number | boolean | null {
  switch (cell.t) {
    case 'n':
      return typeof cell.v === 'number' ? cell.v : null;
    case 's':
      return typeof cell.v === 'string' ? cell.v : String(cell.v ?? '');
    case 'b':
      return typeof cell.v === 'boolean' ? cell.v : null;
    case 'd':
      // Return date as ISO string
      return cell.v instanceof Date ? cell.v.toISOString().split('T')[0] : String(cell.v ?? '');
    default:
      return cell.v != null ? String(cell.v) : null;
  }
}
