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
import { inspectFormulaOperands } from '../../formula/src/references';
import { FORMULA_PLUGIN_NAME, type FormulaPlugin } from '../../formula/src/formula-plugin';
import { escapeCellText } from '../../formula/src/tokenizer';
import { colIndexToLetter } from '../../formula/src/parser';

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
    format_cell(cell: SheetJSCell): string;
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
  private calculatingImport = false;

  install(api: PluginAPI): void {
    this.api = api;
  }

  destroy(): void {
    this.api = null;
  }

  /**
   * Import an .xlsx file buffer into the grid.
   * Populates CellStore with values and derives ColumnDef from sheet columns.
   * Rejects while a cell editor is open so the host can finish or cancel the edit and retry.
   * Returns metadata about the imported sheet.
   */
  async importExcel(buffer: ArrayBuffer, sheetIndex = 0): Promise<ExcelImportResult> {
    const engine = this.getEngine();
    const { sheetName, columns, rowCount, cells, merges } = await readExcelSheet(buffer, sheetIndex);
    if (this.api?.engine !== engine) throw new Error('The spreadsheet was closed during import');
    if (this.calculatingImport) throw new Error('Wait for the current Excel import to finish');
    // An editor may have opened while the file was being read.
    if (engine.isEditing) throw new Error('Finish or cancel the current cell edit before importing Excel');
    const store = engine.getCellStore();
    const config = engine.getConfig();
    const capacity = Math.min(config.columns.length, 16384);
    if (columns.length > capacity)
      throw new RangeError(`The worksheet needs ${columns.length} columns. This grid has ${capacity}. Open a grid with the worksheet columns before importing.`);
    const { frozenRows, frozenColumns } = config;
    engine.getCommandManager().clear();
    store.clear();
    for (const { row, col, value, literalSource, cached } of cells) {
      // Only a translated local formula has an unquoted leading equals sign.
      // Keep the expression even when the host only installs ExcelPlugin.
      if (!literalSource && typeof value === 'string' && value.startsWith('='))
        store.set(row,col,{value:cached ?? value,formula:value,type:'formula'});
      else store.set(row,col,{value,literalSource});
    }
    engine.getMergeManager().setRegions(merges, frozenRows, frozenColumns);
    engine.getChangeTracker().captureBaseline();
    engine.setRowCount(rowCount);
    const calculator = engine.getPlugin(FORMULA_PLUGIN_NAME) as FormulaPlugin | undefined;
    if (calculator) {
      // The calculator needs the imported bounds. Once its results replace
      // the workbook cache, the visible rows must reflect those values too.
      const calculation = calculator.recalculate();
      if (calculation) {
        // A visible row can move when the worker replaces cached values.
        // As with progressive loading, keep input off the intermediate grid.
        const grid = engine.getScrollContainer();
        const wasInert = grid?.inert;
        this.calculatingImport = true;
        if (grid) grid.inert = true;
        try {
          await calculation;
          if (this.api?.engine !== engine) throw new Error('The spreadsheet was closed during import');
          engine.refreshDataView();
        } finally {
          this.calculatingImport = false;
          if (grid) grid.inert = wasInert ?? false;
        }
      } else engine.refreshDataView();
    }
    engine.requestRender();
    return { sheetName, columns, rowCount };
  }

  /**
   * Export the current grid data to an .xlsx ArrayBuffer.
   */
  async exportExcel(options?: ExcelExportOptions): Promise<ArrayBuffer> {
    const engine = this.getEngine();
    const XLSX = await loadSheetJS();

    const includeHeaders = options?.includeHeaders !== false;
    const headerOffset = includeHeaders ? 1 : 0;
    // The store can retain cells after a resize. Only the physical grid, the
    // requested data rows and the XLSX format limits define the export area.
    const columns = engine.getConfig().columns.slice(0, 16384);
    const rowCount = Math.min(
      engine.getRowCount(),
      1048576 - headerOffset,
      Math.max(0, Math.floor(options?.maxRows ?? Infinity)),
    );
    if (!Number.isFinite(rowCount)) throw new RangeError('Invalid Excel row limit');
    const inBounds = (row: number, col: number) =>
      row >= 0 && row < rowCount && col >= 0 && col < columns.length;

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
    for (const { row, col, data } of engine.getCellStore().entries()) {
      if (!inBounds(row, col) || data.value == null) continue;
      const cellRef = XLSX.utils.encode_cell({ r: row + headerOffset, c: col });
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
    }

    // Set sheet range
    if (columns.length > 0 && rowCount + headerOffset > 0) {
      ws['!ref'] = XLSX.utils.encode_range({
        s: { r: 0, c: 0 },
        e: { r: rowCount + headerOffset - 1, c: columns.length - 1 },
      });
    }

    // XLSX keeps every column. Layout widths are indexed by visible columns only.
    const layout = engine.getLayoutEngine?.();
    let visible = 0;
    ws['!cols'] = columns.map(col => {
      if (!layout || col.hidden) return { wpx: col.width };
      return { wpx: layout.getColumnWidth(visible++) };
    });

    // Preserve only complete merges, leaving any in-bounds anchor value intact.
    const regions = engine.getMergeManager().getAllRegions().filter(region =>
      inBounds(region.startRow, region.startCol) && inBounds(region.endRow, region.endCol),
    );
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
  cells: Array<{ row: number; col: number; value: string | number | boolean; literalSource?: string; cached?: string | number | boolean }>;
  merges: Array<{ startRow: number; startCol: number; endRow: number; endCol: number }>;
}

/** Decode the first row as headers. No running grid or existing data is mutated. */
export async function readExcelSheet(buffer: ArrayBuffer, sheetIndex = 0): Promise<ExcelSheet> {
  const XLSX = await loadSheetJS();

  const wb = XLSX.read(buffer, { type: 'array', cellStyles: true });
  const sheetName = wb.SheetNames[sheetIndex];
  if (!sheetName) {
    throw new Error(`Sheet index ${sheetIndex} not found (${wb.SheetNames.length} sheets available)`);
  }

  const ws = wb.Sheets[sheetName];
  if (!ws || !ws['!ref']) {
    throw new Error(`Sheet "${sheetName}" is empty`);
  }

  const range = XLSX.utils.decode_range(ws['!ref']);
  if (range.s.c < 0 || range.s.r < 0 || range.e.c >= 16384 || range.e.r >= 1048576 ||
      range.s.r > range.e.r || range.s.c > range.e.c)
    throw new RangeError('Worksheet dimensions exceed the XLSX format');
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
      width: Number.isFinite(width) && width > 0 ? width : 100,
      type: colType,
    });
  }
  const cells: ExcelSheet['cells'] = [];
  for (const [ref, entry] of Object.entries(ws)) {
    if (ref.startsWith('!')) continue;
    const { r, c } = XLSX.utils.decode_cell(ref);
    if (r > range.e.r || c > range.e.c) throw new RangeError('Cell outside the worksheet range');
    if (r < dataStartRow || c < range.s.c) continue;
    const cell = entry as SheetJSCell;
    const formula = cell.f && moveFormula(cell.f, -dataStartRow, -range.s.c);
    const cached = convertCellValue(cell,XLSX);
    const value = formula ? '=' + formula : cached;
    if (value === null) continue;
    const source = !formula && typeof value === 'string' ? escapeCellText(value) : value;
    cells.push({row:r-dataStartRow, col:c-range.s.c, value,
      ...(formula && cached !== null ? {cached} : {}),
      ...(source !== value && typeof source === 'string' ? {literalSource:source} : {})});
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
  const scan = inspectFormulaOperands(source);
  if (scan.workbookScoped) return undefined;
  const parts: string[] = [];
  let end = 0;
  for (const ref of scan.references) {
    const col = ref.col + cols, row = ref.row + rows;
    if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row) || col < 0 || row < 0) return undefined;
    const digitStart = ref.text.search(/\d/);
    const originalDigits = ref.text.slice(digitStart);
    let prefix = ref.text.slice(0,digitStart);
    if (cols) {
      const letters = colIndexToLetter(col);
      prefix = (ref.absoluteCol ? '$' : '') + (prefix === prefix.toLowerCase() ? letters.toLowerCase() : letters)
        + (ref.absoluteRow ? '$' : '');
    }
    const digits = rows ? String(row+1).padStart(originalDigits.startsWith('0') ? originalDigits.length : 0,'0') : originalDigits;
    parts.push(source.slice(end,ref.start),prefix,digits);
    end = ref.end;
  }
  parts.push(source.slice(end));
  return parts.join('');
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

function convertCellValue(cell: SheetJSCell, XLSX: SheetJSModule): string | number | boolean | null {
  switch (cell.t) {
    case 'n':
      return typeof cell.v === 'number' ? cell.v : null;
    case 's':
      return typeof cell.v === 'string' ? cell.v : String(cell.v ?? '');
    case 'b':
      return typeof cell.v === 'boolean' ? cell.v : null;
    case 'e':
      return XLSX.utils.format_cell(cell);
    case 'd':
      // Return date as ISO string
      return cell.v instanceof Date ? cell.v.toISOString().split('T')[0] : String(cell.v ?? '');
    default:
      return cell.v != null ? String(cell.v) : null;
  }
}
