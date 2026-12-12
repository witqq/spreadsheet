import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import * as XLSX from '../../packages/plugins/excel/vendor/xlsx.mjs';
import type { HostedSpreadsheet, HostedSpreadsheetUpdate, SpreadsheetCommand } from '../../packages/plugins/src/index';

declare global {
  interface Window {
    sheet: HostedSpreadsheet;
    commands: SpreadsheetCommand[];
    offline: boolean;
    ids: string[];
    hold: boolean;
  }
}

test('host-owned grid retains an active draft by ID, calculates, and round-trips an offline workbook', async ({
  page,
}) => {
  const unexpected: string[] = [];
  const dist = join(import.meta.dirname, '../../packages/plugins/dist');
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://grid.test' && url.pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8">
        <main id="grid" style="position:relative;width:640px;height:340px"></main>
        <script type="importmap">{"imports":{"@witqq/spreadsheet":"/core.js"}}</script>
        <script type="module">
          import { HostedSpreadsheet } from './index.js';
          window.commands = [];
          window.ids = [];
          window.sheet = new HostedSpreadsheet(document.querySelector('main'), {
            beforeCommit:()=>!window.hold,getEditorLabel:a=>'Edit '+a.rowId+'/'+a.columnId,
            editable:true,onCommand:(c,id)=>{window.commands.push(c); window.ids.push(id);
              if(window.offline) throw new Error('Offline')},snapshot:{
              columns:[{id:'a',title:'Quantity'},{id:'b',title:'Amount'}],
              rows:[{id:'first',cells:['3','=A1*2']},{id:'next',cells:['5','=B1+1']}],
              view:{decorators:[{rowId:'first',columnId:'a',progress:0.6,imageUrl:'https://private.example/image'}],
                conditionalFormatting:[{id:'large',priority:0,range:{startRowId:'first',endRowId:'next',
                  startColumnId:'b',endColumnId:'b'},condition:{type:'value',operator:'greaterThan',value:5},
                  style:{bgColor:'#50b090'}}]}
            }
          });
        </script>`,
      });
    }
    if (url.origin === 'https://grid.test' && /^\/[\w.-]+\.js$/.test(url.pathname)) {
      const path =
        url.pathname === '/core.js'
          ? join(dist, '../../core/dist/index.js')
          : join(dist, url.pathname.slice(1));
      return route.fulfill({ path, contentType: 'text/javascript' });
    }
    unexpected.push(url.href);
    await route.abort();
  });
  await page.goto('https://grid.test/');
  await expect(page.getByRole('grid')).toBeVisible();
  expect(await page.evaluate(() => window.sheet.engine.getCell(1, 1)?.value)).toBe(7);
  const grid = page.getByRole('grid');
  const exchanged = await page.evaluate(async () => {
    const sheet = window.sheet;
    const columns = ['a','b','c','d'].map(id=>({id,title:id}));
    const source = ['1','=IF(TRUE,A1,#REF!)','=A2+1','=IF(TRUE,A1,"Sheet!A3 [x] ""quotes""")'];
    sheet.applySnapshot({columns,rows:[{id:'one',cells:source},{id:'empty',cells:['','','','']}]});
    const bytes = await sheet.exportExcel();
    await sheet.importExcel(bytes);
    const imported = window.commands.at(-1);
    if (imported?.type !== 'replaceTable') throw new Error('Missing workbook');
    sheet.applySnapshot(imported.snapshot);
    const before = sheet.engine.getCell(0,2)?.value;
    const [first,blank] = imported.snapshot.rows;
    sheet.applySnapshot({...imported.snapshot,rows:[{...first,cells:['9',...first.cells.slice(1)]},blank]});
    return {bytes:Array.from(new Uint8Array(bytes)), rows:imported.snapshot.rows.map(r=>r.cells), before,
      dependent:sheet.engine.getCell(0,1)?.value,stillInSheet:sheet.engine.getCell(0,2)?.value};
  });
  const wb = XLSX.read(Uint8Array.from(exchanged.bytes).buffer,{type:'array'});
  const ws = wb.Sheets[wb.SheetNames[0]];
  expect(ws['!ref']).toBe('A1:D3');
  expect(ws.B2).toMatchObject({f:'IF(TRUE,A2,#REF!)'});
  expect(ws.C2).toMatchObject({f:'A3+1'});
  expect(ws.A3).toBeUndefined();
  expect(exchanged.rows).toEqual([['1','=IF(TRUE,A1,#REF!)','=A2+1','=IF(TRUE,A1,"Sheet!A3 [x] ""quotes""")'],['','','','']]);
  expect([exchanged.before,exchanged.dependent,exchanged.stillInSheet]).toEqual([1,9,1]);
  XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['Source'],['=A1+2']]),'Other Sheet');
  ws.B2 = {t:'n',v:73,f:"'Other Sheet'!A3"};
  ws.C2 = {t:'s',v:'=A1+2',f:"'Other Sheet'!A2"};
  ws.D2 = {t:'s',v:'=A1+2',f:'IF(A2=1,"=A1+2",#REF!)'};
  ws.B3 = {t:'s',v:'='+'a'.repeat(8190),f:"'Other Sheet'!A2"};
  const external = XLSX.write(wb,{type:'array',bookType:'xlsx'});
  const cached = await page.evaluate(async bytes=>{
    await window.sheet.importExcel(Uint8Array.from(bytes).buffer);
    const command=window.commands.at(-1);
    if(command?.type!=='replaceTable') throw new Error('Missing import');
    const sheet=window.sheet;
    sheet.applySnapshot(command.snapshot);
    const read=()=>[1,2,3].map(col=>sheet.engine.getCell(0,col)?.value);
    const longText='='+'a'.repeat(8190);
    const preservedBefore=sheet.engine.getCell(1,1)?.value===longText;
    const initial=read();
    const [first,blank]=command.snapshot.rows;
    sheet.applySnapshot({...command.snapshot,rows:[{...first,cells:['9',...first.cells.slice(1)]},blank]});
    return {initial,updated:read(),formula:sheet.engine.getCell(0,3)?.formula,
      preserved:preservedBefore && sheet.engine.getCell(1,1)?.value===longText};
  },Array.from(new Uint8Array(external)));
  expect(cached).toEqual({initial:[73,'=A1+2','=A1+2'],updated:[73,'=A1+2','#REF!'],formula:'=IF(A1=1,"=A1+2",#REF!)',preserved:true});
  const preserved=await page.evaluate(()=>{
    const sheet=window.sheet;
    const columns=[{id:'a',title:'A'},{id:'b',title:'B'}];
    sheet.applySnapshot({columns,rows:[{id:'r',cells:['2','3']}]});
    sheet.editCell({rowId:'r',columnId:'a'},'007');
    const editor=document.querySelector('textarea');
    const outcomes=[];
    for (const editable of [true,false]) {
      try {
        sheet.applyProjection({editable,snapshot:{columns,rows:[{id:'r',cells:['11',{toString:'text'} as unknown as string]}]}});
      } catch {
        outcomes.push([sheet.engine.getCell(0,0)?.value,sheet.engine.getConfig().editable,
          editor===document.querySelector('textarea'),editor?.value]);
      }
    }
    return outcomes;
  });
  expect(preserved).toEqual([[2,true,true,'007'],[2,true,true,'007']]);
  const projection = await page.evaluate(async () => {
    const sheet = window.sheet;
    const { RemoteCursorLayer }: typeof import('../../packages/plugins/src/index') =
      await import(new URL('/index.js', location.href).href);
    const editor = document.querySelector('textarea');
    const peer = { clientId: 'peer', name: 'Peer', color: '#0055aa', rowId: 'r', columnId: 'b' };
    sheet.setPresence([peer]);
    const next = {
      snapshot: { columns: [{id:'a',title:'A'},{id:'b',title:'B'}], rows: [{id:'r',cells:['11','3']}] },
      defaultColumnWidth: 150, presence: [], locale: { formatLocale: 'ru-RU' },
    };
    const state = () => ({
      value: sheet.engine.getCell(0,0)?.value, theme: sheet.engine.getTheme().name,
      width: sheet.engine.getLayoutEngine()!.getColumnWidth(0), editable: sheet.engine.isCellEditable(0,0),
      locale: sheet.engine.getLocale().formatLocale,
      peers: sheet.engine.getRenderLayer(RemoteCursorLayer)!.getCursors().map(cursor => cursor.name),
      focused: editor === document.activeElement, draft: editor?.value,
    });
    const theme = sheet.engine.getTheme();
    const invalid = { ...next, theme: { name: 'bad' } };
    const rejected = [];
    for (const update of [
      invalid, invalid,
      { ...next, editable: false, theme: { ...theme, dimensions: { ...theme.dimensions, rowHeight: NaN } } },
      { ...next, locale: { formatLocale: 'not_a_locale' } },
      { ...next, locale: { datePicker: { weekLabels: ['Monday'] } } },
      { ...next, presence: [{ ...peer, name: {} }] },
      { ...next, editable: 'false' }, { ...next, editOnTap: 1 },
    ]) {
      try { sheet.applyProjection(update as HostedSpreadsheetUpdate); }
      catch { rejected.push(state()); }
    }
    sheet.applyProjection({ ...next, theme: { ...theme, name: 'custom' } });
    return { rejected, accepted: state() };
  });
  expect(projection.rejected).toEqual(Array(8).fill({
    value: 2, theme: 'light', width: 128, editable: true, locale: 'en-US', peers: ['Peer'], focused: true, draft: '007',
  }));
  expect(projection.accepted).toEqual({
    value: 11, theme: 'custom', width: 150, editable: true, locale: 'ru-RU', peers: [], focused: true, draft: '007',
  });
  await page.reload();await expect(grid).toBeVisible();
  const narrow = await page.evaluate(async () => {
    const sheet=window.sheet;
    sheet.setDefaultColumnWidth(79);
    sheet.applySnapshot({columns:['Статья','Количество','Цена','Сумма'].map((title,i)=>({id:String(i),title})),
      rows:[{id:'r',cells:['Запись','2','1500','=B1*C1']}]});
    const ctx = sheet.engine.getCanvasElement()!.getContext('2d')!, original=ctx.fillText;
    const texts:string[]=[];
    ctx.fillText=function(text,x,y,...args){texts.push(text);original.call(this,text,x,y,...args)};
    sheet.engine.getDirtyTracker()?.markDirty('full');sheet.engine.requestRender();
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    ctx.fillText=original;return texts;
  });
  expect(narrow).toEqual(expect.arrayContaining(['Статья','Цена','Сумма']));
  await grid.click({position:{x:120,y:16}});
  expect(await page.evaluate(()=>window.commands.length)).toBe(0);
  await page.locator('main').screenshot({path:test.info().outputPath('compact-headers.png')});
  await page.reload();await expect(grid).toBeVisible();
  const rejected = await page.evaluate(async () => {
    const sheet=window.sheet;
    sheet.applySnapshot({columns:[{id:'a',title:'Количество в коробке'},{id:'b',title:'Итого'}],
      rows:[{id:'r',cells:['1500','=A1*2']}],view:{sort:[{columnId:'a',direction:'asc'}],widths:[{columnId:'a',pixels:100}]}});
    const target=sheet.engine.getCanvasElement()!.getContext('2d')!;
    const original=target.fillText;
    const texts:{text:string;x:number;align:string}[]=[];
    target.fillText=function(text,x,y,...args){texts.push({text,x,align:this.textAlign});original.call(this,text,x,y,...args)};
    sheet.engine.getDirtyTracker()?.markDirty('full');sheet.engine.requestRender();
    await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
    target.fillText=original;
    window.offline=true;
    sheet.editCell({rowId:'r',columnId:'a'},'9','1500');
    sheet.commitEditing();
    await Promise.resolve(); await Promise.resolve();
    const id=[...sheet.pendingCommands.keys()][0];
    const value=sheet.engine.getCell(0,0)?.value,dependent=sheet.engine.getCell(0,1)?.value;
    const discarded=sheet.discardCommand(id);
    return {value,dependent,discarded,texts};
  });
  expect(rejected).toMatchObject({value:1500,dependent:3000,discarded:true});
  expect(rejected.texts.some(t=>t.text.startsWith('К') && t.text.endsWith('…') && t.x<100)).toBe(true);
  expect(rejected.texts).toContainEqual(expect.objectContaining({text:'3,000',align:'right'}));
  await page.reload();await expect(grid).toBeVisible();
  const disputed = await page.evaluate(async () => {
    const sheet = window.sheet;
    const state = {columns:[{id:'a',title:'A'},{id:'b',title:'B'}],rows:[{id:'r',cells:['001','=A1+1']}],
      view:{widths:[{columnId:'a',pixels:384},{columnId:'b',pixels:180}]}};
    sheet.applySnapshot({...state,calculation:{numericReferences:'arithmetic',errors:[{rowId:'r',columnId:'a',message:'Disputed'}]}});
    const source = sheet.engine.getCell(0,0);
    const dependent = sheet.engine.getCell(0,1)?.value;
    sheet.editCell({rowId:'r',columnId:'a'});
    const input = document.querySelector('textarea')?.value;
    sheet.commitEditing();
    const bytes = await sheet.exportExcel();
    await sheet.importExcel(bytes);
    const exported = window.commands.at(-1);
    sheet.applySnapshot({...state,rows:[{id:'r',cells:['=IF(TRUE,"004","x")','=A1+1']}],calculation:{numericReferences:'arithmetic'}});
    return {source,dependent,input,exported,computedText:sheet.engine.getCell(0,0)?.value,
      computedArithmetic:sheet.engine.getCell(0,1)?.value};
  });
  expect(disputed).toMatchObject({source:{value:'001',displayValue:'#VALUE!'},dependent:'#VALUE!',input:'001',
    computedText:'004',computedArithmetic:'#VALUE!',
    exported:{type:'replaceTable',snapshot:{rows:[{cells:['001','=A1+1']}],view:{widths:[{pixels:384},{pixels:180}]}}}});
  await page.reload();
  await expect(grid).toBeVisible();
  await page.locator('main').screenshot({ path: test.info().outputPath('formatted-table.png') });
  await grid.dblclick({ position: { x: 85, y: 47 } });
  const editor = page.locator('textarea');
  await expect(editor).toHaveValue('3');
  await editor.fill('42');
  await page.evaluate(() => {
    window.sheet.applySnapshot({
      columns: [
        { id: 'a', title: 'Quantity' },
        { id: 'b', title: 'Amount' },
      ],
      rows: [
        { id: 'new', cells: ['1', ''] },
        { id: 'first', cells: ['3', '=A2*2'] },
        { id: 'next', cells: ['5', '=B2+1'] },
      ],
    });
    window.sheet.setPresence([
      { clientId: 'peer', name: 'Peer', color: '#0055aa', rowId: 'next', columnId: 'b' },
    ]);
  });
  await expect(editor).toHaveValue('42');
  await expect(editor).toHaveAccessibleName('Edit first/a');
  await page.evaluate(()=>{window.hold=true});
  await editor.press('Enter');
  await grid.click({position:{x:220,y:108}});
  await expect(editor).toBeFocused();
  expect(await page.evaluate(()=>window.commands.length)).toBe(0);
  await page.evaluate(()=>{window.hold=false});
  await page
    .locator('main')
    .screenshot({ path: test.info().outputPath('stable-draft-and-peer.png') });
  await editor.press('Enter');
  expect(await page.evaluate(() => window.commands)).toEqual([
    { type: 'setCells', edits: [{ rowId: 'first', columnId: 'a', value: '42' }] },
  ]);
  const result = await page.evaluate(async () => {
    const data = await window.sheet.exportExcel();
    await window.sheet.importExcel(data);
    return { signature: Array.from(new Uint8Array(data, 0, 2)), command: window.commands.at(-1) };
  });
  expect(result.signature).toEqual([80, 75]);
  expect(result.command).toMatchObject({
    type: 'replaceTable',
    snapshot: {
      columns: [{ title: 'Quantity' }, { title: 'Amount' }],
      rows: [{ cells: ['1', ''] }, { cells: ['42', '=A2*2'] }, { cells: ['5', '=B2+1'] }],
    },
  });
  await page.evaluate(() => {
    window.sheet.applySnapshot({
      columns: [{ id: 'a', title: 'Quantity' }],
      rows: Array.from({ length: 1201 }, (_, i) => ({ id: String(i), cells: [String(i)] })),
      view: { filter: { columnId: 'a', text: '1200' } },
    });
  });
  await expect.poll(() => page.evaluate(() => window.sheet.isLoading)).toBe(false);
  expect(await page.evaluate(() => window.sheet.engine.getDataView().getPhysicalRow(0))).toBe(1200);
  await page.evaluate(() => {
    window.offline = true;
  });
  await grid.click({ button: 'right', position: { x: 22, y: 46 } });
  await page.getByText('Insert Row Below', { exact: true }).click();
  const pending = await page.evaluate(() => Array.from(window.sheet.pendingCommands));
  expect(pending).toEqual([
    [expect.any(String), { type: 'insertRow', rowId: '1200', position: 'after' }],
  ]);
  const revoked = await page.evaluate(async () => {
    window.sheet.setEditable(false);
    const calls = window.commands.length;
    await window.sheet.retryCommand([...window.sheet.pendingCommands.keys()][0]);
    return window.commands.length - calls;
  });
  expect.soft(revoked).toBe(0);
  await page.evaluate(async () => {
    window.sheet.setEditable(true);
    window.offline = false;
    await window.sheet.retryCommand([...window.sheet.pendingCommands.keys()][0]);
  });
  expect(await page.evaluate(() => window.ids.slice(-2))).toEqual([pending[0][0], pending[0][0]]);
  expect(await page.evaluate(() => window.sheet.pendingCommands.size)).toBe(0);
  const same = await page.evaluate(async () => {
    const sheet = window.sheet;
    const rows = Array.from({ length: 1201 }, (_, i) => ({ id: String(i), cells: [String(i)] }));
    const state = { columns: [{ id: 'a', title: 'Quantity' }], rows };
    sheet.applySnapshot(state);
    while (sheet.isLoading) await new Promise(requestAnimationFrame);
    const selection = sheet.engine.getSelectionManager();
    selection.selectCell(2, 0);
    selection.extendSelection(6, 0);
    sheet.engine.getInlineEditor()!.open(6, 0, 'not submitted');
    const input = document.activeElement;
    sheet.applySnapshot({
      ...state,
      rows: rows.map((r, i) => (i === 17 ? { ...r, cells: ['new'] } : r)),
    });
    const intact = input === document.activeElement;
    // The following two snapshots both change the row ordering while a load is in progress.
    const inserted = { id: 'inserted', cells: ['1'] };
    sheet.applySnapshot({ ...state, rows: [inserted, ...rows] });
    sheet.applySnapshot({
      ...state,
      rows: [{ id: 'inserted-again', cells: ['2'] }, inserted, ...rows],
    });
    while (sheet.isLoading) await new Promise(requestAnimationFrame);
    const editor = sheet.engine.getInlineEditor()!;
    return {
      intact,
      draft: editor.draftText,
      row: editor.editingRow,
      ranges: sheet.engine.getSelection().ranges,
    };
  });
  expect(same).toEqual({
    intact: true,
    draft: 'not submitted',
    row: 8,
    ranges: [{ startRow: 4, endRow: 8, startCol: 0, endCol: 0 }],
  });
  const y=(await editor.boundingBox())!.y;
  await grid.evaluate(el=>{el.scrollTop=24});
  await expect.poll(async()=>(await editor.boundingBox())!.y).toBe(y-24);
  await grid.evaluate(el=>{el.scrollTop=700});
  await expect(editor).toHaveAttribute('data-attached','false');
  await expect(editor).toHaveValue('not submitted');
  await grid.evaluate(el=>{el.scrollTop=0});
  await expect.poll(async()=>(await editor.boundingBox())!.y).toBe(y);
  await editor.fill('001');
  expect(unexpected).toEqual([]);
  await expect(page.getByRole('grid')).toBeVisible();
  const closed = await page.evaluate(async () => {
    const sheet = window.sheet;
    const calls = window.commands.length;
    sheet.engine.getInlineEditor()!.commitAndClose('enter');
    sheet.destroy();
    await Promise.resolve();
    const saved = Array.from(sheet.pendingCommands.entries());
    await sheet.retryCommand(saved[0][0]);
    return { extra: window.commands.length - calls, saved: saved[0][1] };
  });
  expect(closed).toEqual({
    extra: 0,
    saved: { type: 'setCells', edits: [{ rowId: '6', columnId: 'a', value: '001' }] },
  });
});
