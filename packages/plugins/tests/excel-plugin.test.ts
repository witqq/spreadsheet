import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SpreadsheetEngine } from '@witqq/spreadsheet';
import { ExcelPlugin, EXCEL_PLUGIN_NAME } from '../excel/src/index';
import { readExcelSheet } from '../excel/src/excel-plugin';
import * as XLSX from '../excel/vendor/xlsx.mjs';

describe('ExcelPlugin', () => {
  let plugin: ExcelPlugin;

  beforeEach(() => {
    plugin = new ExcelPlugin();
  });

  it('has correct name and version', () => {
    expect(plugin.name).toBe(EXCEL_PLUGIN_NAME);
    expect(plugin.version).toBe('1.0.0');
  });

  it('keeps literal text and external cached text intact without a formula plugin', async () => {
    const engine = new SpreadsheetEngine({ columns: [{key:'a',title:'A',width:100}] });
    plugin.install({engine, getPluginState:vi.fn(), setPluginState:vi.fn()});
    const workbook = XLSX.utils.book_new();
    const text = '=SUM("A1",1)';
    const sheet = XLSX.utils.aoa_to_sheet([['A'],[text],[text],["'=original"]]);
    sheet.A3.f = 'Source!A2';
    XLSX.utils.book_append_sheet(workbook,sheet,'Main');
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet([['A'],[text]]),'Source');
    await plugin.importExcel(XLSX.write(workbook,{type:'array',bookType:'xlsx'}));
    const output = XLSX.read(await plugin.exportExcel(),{type:'array'}).Sheets.Sheet1;
    expect([output.A2.v,output.A3.v,output.A4.v]).toEqual([text,text,"'=original"]);
    expect(output.A3.f).toBeUndefined();
  });

  it('exports definition widths without a mounted layout', async () => {
    const columns = [120,80,160,210].map((width,i) => ({
      key:String(i), title:String(i), width, hidden:i===1,
    }));
    const engine = new SpreadsheetEngine({ columns, rowCount:1 });
    plugin.install({engine, getPluginState:vi.fn(), setPluginState:vi.fn()});
    const result = await readExcelSheet(await plugin.exportExcel());
    expect(result.columns.map(col=>col.width)).toEqual([120,80,160,210]);
  });

  it('exports the requested physical row extent without filling sparse rows', async () => {
    const engine = {getConfig:()=>({columns:[{title:'Value',width:100}]}),
      getRowCount:()=>3,getCellStore:()=>({entries:()=>[]}),getMergeManager:()=>({getAllRegions:()=>[]})};
    plugin.install({engine} as unknown as Parameters<ExcelPlugin['install']>[0]);
    for (const [limit,expected] of [[0,0],[1,1],[9,3]]) {
      const file = await plugin.exportExcel({maxRows:limit});
      expect((await readExcelSheet(file)).rowCount).toBe(expected);
      const sheet=XLSX.read(file,{type:'array'}).Sheets.Sheet1;
      expect(sheet.A2).toBeUndefined();
    }
    const plain = await plugin.exportExcel({includeHeaders:false,maxRows:2});
    expect(XLSX.read(plain,{type:'array'}).Sheets.Sheet1['!ref']).toBe('A1:A2');
  });

  it('excludes retained values and merges beyond the physical sheet after shrinking', async () => {
    const engine = new SpreadsheetEngine({ columns: [{ key: 'a', title: 'A', width: 100 }] });
    plugin.install({ engine, getPluginState: vi.fn(), setPluginState: vi.fn() });
    engine.setData([{ a: 'first' }, { a: '' }, { a: 'gone' }]);
    engine.getCellStore().setValue(0, 1, 'extra column');
    engine.mergeCells({ startRow: 0, endRow: 1, startCol: 0, endCol: 0 });
    engine.setRowCount(1);

    const sheet = XLSX.read(await plugin.exportExcel(), { type: 'array' }).Sheets.Sheet1;
    expect(sheet['!ref']).toBe('A1:A2');
    expect(sheet.A2.v).toBe('first');
    expect(sheet.A4).toBeUndefined();
    expect(sheet.B2).toBeUndefined();
    expect(sheet['!merges']).toBeUndefined();
  });

  it.each([true, false])('keeps only complete merges inside maxRows and columns (headers %s)', async (includeHeaders) => {
    const columns = ['a', 'b', 'c', 'd'].map(key => ({ key, title: key, width: 100 }));
    const engine = new SpreadsheetEngine({ columns, rowCount: 3 });
    plugin.install({ engine, getPluginState: vi.fn(), setPluginState: vi.fn() });
    engine.mergeCells({ startRow: 0, endRow: 0, startCol: 0, endCol: 1 }, 'first');
    engine.mergeCells({ startRow: 0, endRow: 0, startCol: 3, endCol: 4 });
    engine.mergeCells({ startRow: 1, endRow: 2, startCol: 0, endCol: 0 });
    engine.mergeCells({ startRow: 0, endRow: 2, startCol: 2, endCol: 2 });
    engine.getCellStore().setValue(2, 1, 'beyond limit');

    const bytes = await plugin.exportExcel({ maxRows: 1, includeHeaders });
    const sheet = XLSX.read(bytes, { type: 'array' }).Sheets.Sheet1;
    const row = includeHeaders ? 1 : 0;
    expect(sheet['!ref']).toBe(includeHeaders ? 'A1:D2' : 'A1:D1');
    expect(sheet[includeHeaders ? 'A2' : 'A1'].v).toBe('first');
    expect(sheet[includeHeaders ? 'B4' : 'B3']).toBeUndefined();
    expect(sheet['!merges']).toEqual([{ s: { r: row, c: 0 }, e: { r: row, c: 1 } }]);
  });

  it('translates local error literals and uses cached values only for workbook-scoped operands', async () => {
    const inputs = ['#REF!','#NAME?','#DIV/0!','#NUM!','#VALUE!','#NULL!'].map(error=>'IF(TRUE,A2,'+error+')');
    const ws = XLSX.utils.aoa_to_sheet([['Input','Formula'],...inputs.map(()=>[1,1]),[1,8],[1,9],[1,0]]);
    for (const [i,f] of inputs.entries()) ws['B'+(i+2)]={t:'n',v:1,f};
    ws['B'+(inputs.length+2)]={t:'n',v:8,f:'IF(TRUE,A2,#REF!)+Sheet2!A2'};
    ws['B'+(inputs.length+3)]={t:'n',v:9,f:'Table1[Amount]'};
    ws['B'+(inputs.length+4)]={t:'e',v:23,f:"'Other Sheet'!A2"};
    const wb=XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb,ws,'Test');
    const imported=await readExcelSheet(XLSX.write(wb,{type:'array',bookType:'xlsx'}));
    expect(imported.cells.filter(cell=>cell.col===1).map(cell=>cell.value))
      .toEqual([...inputs.map(source=>'='+source.replace('A2','A1')),8,9,'#REF!']);
  });

  it('restores a valid formula whose worksheet reference grew past the calculation source limit', async () => {
    const source = '=' + ' '.repeat(8190) + 'a9';
    const cells = [{row:0,col:1,data:{value:7,formula:source}},{row:8,col:0,data:{value:7}}];
    const engine = {getConfig:()=>({columns:['A','B'].map(title=>({title,width:100}))}),
      getRowCount:()=>9,getCellStore:()=>({entries:()=>cells}),getMergeManager:()=>({getAllRegions:()=>[]})};
    plugin.install({engine} as unknown as Parameters<ExcelPlugin['install']>[0]);
    const bytes = await plugin.exportExcel();
    const sheet = XLSX.read(bytes,{type:'array'}).Sheets.Sheet1;
    expect(sheet.B2).toMatchObject({f:' '.repeat(8190)+'a10'});
    const restored = await readExcelSheet(bytes);
    expect(restored.cells.find(cell=>cell.row===0 && cell.col===1)?.value).toBe(source);
  });

  it('install stores api reference', () => {
    const mockApi = {
      engine: {} as any,
      getPluginState: vi.fn(),
      setPluginState: vi.fn(),
    };
    plugin.install(mockApi);
    // Should not throw after install
    expect(() => plugin.destroy()).not.toThrow();
  });

  it('destroy clears api reference', async () => {
    const mockApi = {
      engine: {} as any,
      getPluginState: vi.fn(),
      setPluginState: vi.fn(),
    };
    plugin.install(mockApi);
    plugin.destroy();
    // After destroy, importExcel should throw
    await expect(plugin.importExcel(new ArrayBuffer(0))).rejects.toThrow('ExcelPlugin not installed');
  });

  it('importExcel throws when not installed', async () => {
    await expect(plugin.importExcel(new ArrayBuffer(0))).rejects.toThrow('ExcelPlugin not installed');
  });

  it('exportExcel throws when not installed', async () => {
    await expect(plugin.exportExcel()).rejects.toThrow('ExcelPlugin not installed');
  });

  it('EXCEL_PLUGIN_NAME is "excel"', () => {
    expect(EXCEL_PLUGIN_NAME).toBe('excel');
  });
});
