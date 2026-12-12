// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GridRenderer, SelectEditor, SpreadsheetEngine } from '@witqq/spreadsheet';
import { createMockResizeObserver } from '../../../tests/helpers/mock-resize-observer';
import { FormulaPlugin } from '../formula/src/formula-plugin';
import { ExcelPlugin, readExcelSheet } from '../excel/src/excel-plugin';
import * as XLSX from '../excel/vendor/xlsx.mjs';

let grid: SpreadsheetEngine;
const textFormula = '=IF(TRUE,"=A1",0)';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', createMockResizeObserver());
  vi.spyOn(GridRenderer.prototype, 'render').mockImplementation(() => {});
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    setTransform: vi.fn(),
    measureText: () => ({ width: 40 }),
  } as unknown as CanvasRenderingContext2D);
  grid = new SpreadsheetEngine({
    editable: true,
    columns: ['a', 'b', 'c'].map(key => ({ key, title: key, width: 100 })),
    data: [{ a: '=1+1', b: textFormula, c: '=A1*2' }],
  });
  grid.mount(document.createElement('div'));
  grid.selectCell(0, 0);
});

afterEach(() => {
  grid.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function shortcut(key: string) {
  grid.getScrollContainer()!.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true }));
}

it('replays the edited formula and preserves another formula whose result starts with =', () => {
  grid.installPlugin(new FormulaPlugin());
  const editor = grid.getInlineEditor()!;
  editor.open(0, 0, '=5+5');
  editor.commitAndClose('enter');
  expect(grid.getCell(0, 0)).toMatchObject({ formula: '=5+5', value: 10 });

  shortcut('z');
  expect(grid.getCell(0, 0)).toMatchObject({ formula: '=1+1', value: 2 });
  expect(grid.getCell(0, 1)).toMatchObject({ formula: textFormula, value: '=A1' });
  expect(grid.getCell(0, 2)?.value).toBe(4);
  shortcut('y');
  expect(grid.getCell(0, 0)).toMatchObject({ formula: '=5+5', value: 10 });
  expect(grid.getCell(0, 2)?.value).toBe(20);
});

it('restores pasted-over sources and redoes both a formula and a number', () => {
  grid.installPlugin(new FormulaPlugin());
  const paste = new Event('paste', { cancelable: true });
  Object.defineProperty(paste, 'clipboardData', {
    value: { getData: (type: string) => type === 'text/plain' ? '=7+7\t4' : '' },
  });
  grid.getScrollContainer()!.dispatchEvent(paste);
  expect(grid.getCell(0, 0)).toMatchObject({ formula: '=7+7', value: 14 });
  expect(grid.getCell(0, 1)?.value).toBe(4);
  expect(grid.getCell(0, 2)?.value).toBe(28);
  shortcut('z');
  expect(grid.getCell(0, 0)).toMatchObject({ formula: '=1+1', value: 2 });
  expect(grid.getCell(0, 1)).toMatchObject({ formula: textFormula, value: '=A1' });
  shortcut('y');
  expect(grid.getCell(0, 0)).toMatchObject({ formula: '=7+7', value: 14 });
  expect(grid.getCell(0, 1)?.value).toBe(4);
  expect(grid.getCell(0, 1)?.formula).toBeUndefined();
  expect(grid.getCell(0, 1)?.type).not.toBe('formula');
});

it('keeps escaped text editable and copyable after undo, then drops its source on redo', () => {
  grid.installPlugin(new FormulaPlugin());
  const editor = grid.getInlineEditor()!;
  editor.open(0, 0, "'=5+5");
  editor.commitAndClose('enter');
  editor.open(0, 0, 'plain');
  editor.commitAndClose('enter');
  shortcut('z');
  expect(grid.getCell(0, 0)?.value).toBe('=5+5');
  expect(grid.getClipboardManager()!.getSelectedData()).toEqual([["'=5+5"]]);
  editor.open(0, 0);
  expect(editor.draftText).toBe("'=5+5");
  editor.cancelAndClose();
  shortcut('y');
  expect(grid.getCell(0, 0)?.value).toBe('plain');
  expect(grid.getCell(0, 0)?.literalSource).toBeUndefined();
});

function replacementWorkbook() {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['A', 'B', 'C'], [1, 'merged', '']]);
  sheet['!merges'] = [{ s: { r: 1, c: 1 }, e: { r: 1, c: 2 } }];
  XLSX.utils.book_append_sheet(book, sheet, 'Main');
  return XLSX.write(book, { type: 'array', bookType: 'xlsx' });
}

it.each([false, true])('starts a new change baseline and history only after successful import (calculator %s)', async calculate => {
  grid.setData([{ a: 'original' }]);
  if (calculate) grid.installPlugin(new FormulaPlugin());
  const excel = new ExcelPlugin();
  grid.installPlugin(excel);
  const bytes = replacementWorkbook();
  const editor = grid.getInlineEditor()!;
  editor.open(0, 0, 'previous sheet');
  editor.commitAndClose('enter');
  editor.open(0, 0, 'undone');
  editor.commitAndClose('enter');
  shortcut('z');

  await expect(excel.importExcel(bytes, 1)).rejects.toThrow('Sheet index 1 not found');
  expect(grid.getCell(0, 0)?.value).toBe('previous sheet');
  expect(grid.getChangedCells()).toEqual([{ row: 0, col: 0 }]);
  expect(grid.getCommandManager().canUndo()).toBe(true);
  expect(grid.getCommandManager().canRedo()).toBe(true);

  await excel.importExcel(bytes);
  expect(grid.getChangedCells()).toEqual([]);
  expect(grid.getCommandManager().canUndo()).toBe(false);
  expect(grid.getCommandManager().canRedo()).toBe(false);
  expect(grid.getMergedRegion(0, 2)).toEqual({ startRow: 0, startCol: 1, endRow: 0, endCol: 2 });
  editor.open(0, 0, 'original');
  editor.commitAndClose('enter');
  expect(grid.getChangedCells()).toEqual([{ row: 0, col: 0 }]);
  shortcut('z');
  expect(grid.getCell(0, 0)?.value).toBe(1);
  expect(grid.getChangedCells()).toEqual([]);
});

it('preserves a draft opened while the workbook was being read and accepts a retry after commit', async () => {
  const excel = new ExcelPlugin();
  grid.installPlugin(excel);
  const bytes = replacementWorkbook();
  const editor = grid.getInlineEditor()!;
  const pending = excel.importExcel(bytes);
  editor.open(0, 0, 'unfinished');
  await expect(pending).rejects.toThrow(/edit/i);
  expect(grid.getCell(0, 0)?.value).toBe('=1+1');
  expect(editor.draftText).toBe('unfinished');
  editor.commitAndClose('enter');
  expect(grid.getCell(0, 0)?.value).toBe('unfinished');
  await excel.importExcel(bytes);
  expect(grid.getCell(0, 0)?.value).toBe(1);
});

it('leaves the overlay editor open until the user closes it before import', async () => {
  const excel = new ExcelPlugin();
  grid.installPlugin(excel);
  const bytes = replacementWorkbook();
  const select = new SelectEditor();
  grid.getCellEditorRegistry().register(select, () => true);
  grid.getScrollContainer()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2' }));
  expect(select.isOpen).toBe(true);
  await expect(excel.importExcel(bytes)).rejects.toThrow(/edit/i);
  expect(select.isOpen).toBe(true);
  expect(grid.getCell(0, 0)?.value).toBe('=1+1');
  select.close('escape');
  await excel.importExcel(bytes);
  expect(grid.getCell(0, 0)?.value).toBe(1);
});

it.each([false,true])('refuses a worksheet wider than the mounted grid without losing the old sheet (calculator %s)', async calculate=>{
  if(calculate)grid.installPlugin(new FormulaPlugin());
  const excel=new ExcelPlugin();
  grid.installPlugin(excel);
  const editor=grid.getInlineEditor()!;
  editor.open(0,0,'previous');
  editor.commitAndClose('enter');
  const book=XLSX.utils.book_new();
  const sheet=XLSX.utils.aoa_to_sheet([['A','B','C','D'],[9,'','',9]]);
  sheet.A2.f='IF(TRUE,D2,#REF!)';
  XLSX.utils.book_append_sheet(book,sheet,'Main');
  const bytes=XLSX.write(book,{type:'array',bookType:'xlsx'});
  await expect(excel.importExcel(bytes)).rejects.toThrow(/column/i);
  expect(grid.getCell(0,0)?.value).toBe('previous');
  expect(grid.getCell(0,3)).toBeUndefined();
  expect(grid.getChangedCells()).toEqual([{row:0,col:0}]);
  grid.getCommandManager().undo();
  expect(grid.getCell(0,0)?.value).toBe(calculate?2:'=1+1');
  const {columns}=await readExcelSheet(bytes);
  const wide=new SpreadsheetEngine({columns});
  try{
    wide.mount(document.createElement('div'));
    if(calculate)wide.installPlugin(new FormulaPlugin());
    const plugin=new ExcelPlugin();
    wide.installPlugin(plugin);
    await plugin.importExcel(bytes);
    const saved=XLSX.read(await plugin.exportExcel(),{type:'array'}).Sheets.Sheet1;
    expect(saved['!ref']).toBe('A1:D2');
    expect(saved.D2.v).toBe(9);
    expect(saved.A2).toMatchObject({f:'IF(TRUE,D2,#REF!)',v:9});
  }finally{wide.destroy();}
});

it.each([false,true])('keeps formulas on Excel import and export with calculation enabled: %s', async calculate => {
  const excel = new ExcelPlugin();
  if (calculate) grid.installPlugin(new FormulaPlugin());
  grid.installPlugin(excel);
  grid.getInlineEditor()!.open(0,0,'previous sheet');
  grid.getInlineEditor()!.commitAndClose('enter');
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['A','B','C'],[3,3,'=cache']]);
  sheet.B2.f = 'IF(TRUE,A2,#REF!)';
  sheet.C2.f = 'Source!A2';
  XLSX.utils.book_append_sheet(book, sheet, 'Main');
  await excel.importExcel(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
  const initial = XLSX.read(await excel.exportExcel(), {type:'array'}).Sheets.Sheet1;
  shortcut('z');
  expect(grid.getCell(0,0)?.value).toBe(3);
  expect(initial.B2.f).toBe('IF(TRUE,A2,#REF!)');
  expect(initial.C2.v).toBe('=cache');
  expect(initial.C2.f).toBeUndefined();
  for (const action of ['edit','paste']) {
    grid.selectCell(0,1);
    if (action === 'edit') {
      grid.getInlineEditor()!.open(0,1,'edited');
      grid.getInlineEditor()!.commitAndClose('enter');
    } else {
      const paste = new Event('paste',{cancelable:true});
      Object.defineProperty(paste,'clipboardData',{
        value:{getData:(type:string)=>type==='text/plain'?'edited\tvalue':''},
      });
      grid.getScrollContainer()!.dispatchEvent(paste);
    }
    expect(grid.getCell(0,1)?.value).toBe('edited');
    shortcut('z');
    const restored = XLSX.read(await excel.exportExcel(), {type:'array'}).Sheets.Sheet1;
    expect(restored.B2).toMatchObject({t:'n',v:3,f:'IF(TRUE,A2,#REF!)'});
    expect(restored.C2.v).toBe('=cache');
    shortcut('y');
    expect(grid.getCell(0,1)?.value).toBe('edited');
    expect(grid.getCell(0,1)?.formula).toBeUndefined();
    shortcut('z');
  }
  if (!calculate) return;
  expect(grid.getCell(0,1)).toMatchObject({formula:'=IF(TRUE,A1,#REF!)',value:3});
  const editor = grid.getInlineEditor()!;
  editor.open(0,0,'9');
  editor.commitAndClose('enter');
  expect(grid.getCell(0,1)?.value).toBe(9);
  expect(grid.getCell(0,2)?.value).toBe('=cache');
  const saved = XLSX.read(await excel.exportExcel(), {type:'array'}).Sheets.Sheet1;
  expect(saved.B2).toMatchObject({v:9,f:'IF(TRUE,A2,#REF!)'});
  expect(saved.C2.f).toBeUndefined();
  expect(saved.C2.v).toBe('=cache');
  const history=grid.getCommandManager();
  history.undo();
  expect(grid.getCell(0,1)?.value).toBe(3);
  const reverted=XLSX.read(await excel.exportExcel(), {type:'array'}).Sheets.Sheet1;
  expect(reverted.B2).toMatchObject({v:3,f:'IF(TRUE,A2,#REF!)'});
  history.redo();
  editor.open(0,1,'=A1+1');
  editor.commitAndClose('enter');
  history.undo();
  expect(grid.getCell(0,1)).toMatchObject({formula:'=IF(TRUE,A1,#REF!)',value:9});
  history.redo();
  expect(grid.getCell(0,1)).toMatchObject({formula:'=A1+1',value:10});
});

it('round trips the source after undo, paste and programmatic replacement with only Excel installed', async () => {
  const excel = new ExcelPlugin();
  grid.installPlugin(excel);
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['A','B','C'],['=A1+2',"'=A1+2",'=cache']]);
  sheet.C2.f = 'Source!A2';
  XLSX.utils.book_append_sheet(book, sheet, 'Main');
  await excel.importExcel(XLSX.write(book, { type: 'array', bookType: 'xlsx' }));
  const editor = grid.getInlineEditor()!;
  const output = async () => {
    const saved = XLSX.read(await excel.exportExcel(), {type:'array'}).Sheets.Sheet1;
    return [saved.A2.v, saved.B2.v, saved.C2.v];
  };
  for (const col of [0,1,2]) {
    editor.open(0,col,'edited');
    editor.commitAndClose('enter');
    shortcut('z');
  }
  expect(await output()).toEqual(['=A1+2',"'=A1+2",'=cache']);
  grid.selectCell(0,1);
  const source = grid.getClipboardManager()!.getSelectedData()[0][0];
  grid.selectCell(0,2);
  const paste = new Event('paste', { cancelable:true });
  Object.defineProperty(paste, 'clipboardData', {
    value: { getData: (type: string) => type === 'text/plain' ? source : '' },
  });
  grid.getScrollContainer()!.dispatchEvent(paste);
  expect(await output()).toEqual(['=A1+2',"'=A1+2","'=A1+2"]);
  shortcut('z');
  grid.setCell(0,0,'updated');
  editor.open(0,0);
  expect(editor.draftText).toBe('updated');
  editor.cancelAndClose();
  editor.open(0,0,'replacement');
  editor.commitAndClose('enter');
  shortcut('z');
  expect(await output()).toEqual(['updated',"'=A1+2",'=cache']);
});
