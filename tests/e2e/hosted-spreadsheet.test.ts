import { test, expect } from '@playwright/test';
import * as XLSX from '../../packages/plugins/excel/vendor/xlsx.mjs';
import type { HostedSpreadsheetUpdate } from '../../packages/plugins/src/index';
import { openGrid } from './fixtures/open-hosted-grid';

test('one confirmed document supersedes local input even if it matches an earlier snapshot', async ({page}) => {
  await openGrid(page);
  const grid=page.getByRole('grid');
  await grid.dblclick({position:{x:85,y:47}});
  await page.locator('textarea').fill('9');
  await page.locator('textarea').press('Enter');
  expect(await page.evaluate(()=>window.sheet.pendingCommands.size)).toBe(0);
  const result=await page.evaluate(()=>{
    const sheet=window.sheet;
    sheet.applySnapshot({
      columns:[{id:'a',title:'Quantity'},{id:'b',title:'Amount'}],
      rows:[{id:'first',cells:['3','=A1*3']},{id:'next',cells:['5','=B1+1']}],
    });
    return [sheet.engine.getCell(0,0)?.value,sheet.engine.getCell(0,1)?.value];
  });
  expect(result).toEqual([3,9]);
  await grid.dblclick({position:{x:85,y:47}});
  await expect(page.locator('textarea')).toHaveValue('3');
});

for (const mode of ['sort','filter'] as const) {
  test(`local ${mode} keeps the reported selection and next input on the same record`,async ({page})=>{
    await openGrid(page);
    const grid=page.getByRole('grid');
    await page.evaluate(mode=>{
      const sheet=window.sheet;
      sheet.applySnapshot({
        columns:[{id:'a',title:'Quantity'},{id:'b',title:'Amount'}],
        rows:['2','1','3','4'].map((value,i)=>({id:String(i),cells:[value,i===1?'b':'a']})),
      });
      sheet.selectCell({rowId:mode==='sort'?'0':'2',columnId:'a'});
      if(mode==='sort') sheet.engine.sortBy([{col:0,direction:'asc'}]);
      else sheet.engine.setColumnFilter(1,[{col:1,operator:'contains',value:'a'}]);
    },mode);
    const target={rowId:mode==='sort'?'0':'2',columnId:'a'};
    expect(await page.evaluate(()=>window.selected)).toEqual(target);
    await grid.focus();
    await grid.press('9');
    await page.locator('textarea').press('Enter');
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setCells',edits:[{...target,value:'9'}]});
  });
}

for (const mode of ['new source','pending edit'] as const) {
  test(`an in-flight fill checks the final addresses with a ${mode}`,async ({page})=>{
    await openGrid(page);
    const snapshot=await page.evaluateHandle(()=>{
      const snapshot={
        columns:[{id:'a',title:'A'},{id:'b',title:'B'}],
        rows:[{id:'first',cells:['1','7']},{id:'second',cells:['3','8']},{id:'third',cells:['2','9']}],
        view:{filters:[{columnId:'a',operator:'lessThan' as const,value:3}]},
      };
      window.sheet.applySnapshot(snapshot);
      return snapshot;
    });
    const grid=page.getByRole('grid');
    if(mode==='pending edit') {
      await page.evaluate(()=>{window.deliveries=[];});
      await grid.dblclick({position:{x:235,y:47}});
      await page.locator('textarea').fill('12');
      await page.locator('textarea').press('Enter');
      await expect.poll(()=>page.evaluate(()=>window.deliveries?.length)).toBe(1);
    }
    const box=(await grid.boundingBox())!;
    await page.mouse.click(box.x+85,box.y+47);
    await page.mouse.move(box.x+178,box.y+60);
    await page.mouse.down();
    await page.mouse.move(box.x+110,box.y+74);
    if(mode==='new source') {
      await page.evaluate(()=>window.sheet.selectCell({rowId:'first',columnId:'b'}));
    } else {
      await page.evaluate(snapshot=>window.sheet.applyProjection({snapshot,
        presence:[{clientId:'p',name:'Anna',color:'#5859ac',rowId:'first',columnId:'a'}]}),snapshot);
    }
    await page.mouse.up();
    const rows=await page.evaluate(()=>[0,1,2].map(r=>[0,1].map(c=>
      Number(window.sheet.engine.getCellStore().get(r,c)?.value))));
    if(mode==='new source') {
      expect(rows).toEqual([[1,7],[3,8],[2,9]]);
      expect(await page.evaluate(()=>window.commands)).toEqual([]);
    } else {
      expect(rows).toEqual([[1,12],[3,8],[1,9]]);
      await page.evaluate(()=>window.deliveries![0].accept());
      await expect.poll(()=>page.evaluate(()=>window.commands.at(-1))).toEqual({
        type:'setCells',edits:[{rowId:'third',columnId:'a',value:'1'}],
      });
    }
  });
}

test('presence follows actual row, sheet and disjoint selections across different filters',async ({page})=>{
  await openGrid(page);
  const result=await page.evaluate(async ()=>{
    const sheet=window.sheet;
    const columns=[{id:'a',title:'A'},{id:'b',title:'B'}];
    const rows=['yes','no','yes'].map((value,i)=>({id:String(i),cells:[value,String(i+1)]}));
    sheet.applySnapshot({columns,rows});
    const grid=sheet.engine, selection=grid.getSelectionManager();
    selection.selectRow(1);
    const row=window.selected;
    selection.selectAll();
    const all=window.selected;
    selection.selectCell(0,0);
    selection.addRange(2,1);
    const disjoint=window.selected;
    grid.setColumnFilter(0,[{col:0,operator:'contains',value:'yes'}]);
    selection.selectCell(0,1);
    selection.extendSelection(1,1);
    const filtered=window.selected!;
    grid.clearFilters();
    selection.selectCell(1,0);
    sheet.setPresence([{...filtered,clientId:'p',color:'#ff0000',name:'Peer'}]);
    const visible=async ()=>{
      await new Promise(requestAnimationFrame);
      const canvas=grid.getCanvasElement()!,ctx=canvas.getContext('2d')!;
      return Array.from({length:grid.getDataView().visibleRowCount},(_,i)=>{
        const {x,y,width}=grid.getLayoutEngine()!.getCellRect(i,1);
        const [r,g]=ctx.getImageData((x+width/2)*devicePixelRatio,(y+8)*devicePixelRatio,1,1).data;
        return r-g>25;
      });
    };
    const before=await visible();
    grid.setColumnFilter(1,[{col:1,operator:'contains',value:'1'}]);
    const hidden=await visible();
    grid.clearFilters();
    return {row,all,disjoint,filtered,before,hidden};
  });
  await page.locator('main').screenshot({path:test.info().outputPath('disjoint-selection.png')});
  expect(result.row?.ranges).toEqual([{rowIds:['1'],columnIds:['a','b']}]);
  expect(result.all?.ranges).toEqual([{rowIds:['0','1','2'],columnIds:['a','b']}]);
  expect(result.disjoint?.ranges).toEqual([{rowIds:['0'],columnIds:['a']},{rowIds:['2'],columnIds:['b']}]);
  expect(result.filtered?.ranges).toEqual([{rowIds:['0','2'],columnIds:['b']}]);
  expect(result.before).toEqual([true,false,true]);
  expect(result.hidden).toEqual([true]);
});

test('filtering out the selected row reports the new target or an empty selection',async ({page})=>{
  await openGrid(page);
  const selection=await page.evaluate(()=>{
    const sheet=window.sheet;
    sheet.selectCell({rowId:'first',columnId:'a'});
    const filter=(value:string)=>sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value}]);
    filter('5');
    const visible=window.selected;
    filter('none');
    return [visible,window.selected];
  });
  expect(selection).toEqual([{rowId:'next',columnId:'a'},null]);
});

test('discarded input cannot overwrite a later author through undo or redo',async ({page})=>{
  await openGrid(page);
  const grid=page.getByRole('grid');
  await page.evaluate(()=>{window.offline=true;});
  await grid.dblclick({position:{x:85,y:47}});
  await page.locator('textarea').fill('9');
  await page.locator('textarea').press('Enter');
  expect(await page.evaluate(()=>{
    const sheet=window.sheet;
    const discarded=sheet.discardCommand([...sheet.pendingCommands.keys()][0]);
    window.offline=false;
    sheet.applySnapshot({
      columns:[{id:'a',title:'Quantity'},{id:'b',title:'Amount'}],
      rows:[{id:'first',cells:['11','=A1*2']},{id:'next',cells:['5','=B1+1']}],
    });
    return discarded;
  })).toBe(true);
  await grid.press('Control+z');
  await grid.press('Control+y');
  expect(await page.evaluate(()=>[window.commands.length,window.sheet.engine.getCell(0,0)?.value])).toEqual([1,11]);
});

test('a rejected edit leaves undo and redo of an accepted cell available',async ({page})=>{
  await openGrid(page);
  const grid=page.getByRole('grid');
  await page.evaluate(()=>{
    window.sheet.editCell({rowId:'next',columnId:'a'},'8');
    window.sheet.commitEditing();
  });
  await page.evaluate(()=>{
    window.sheet.applySnapshot({
      columns:[{id:'a',title:'Quantity'},{id:'b',title:'Amount'}],
      rows:[{id:'first',cells:['3','=A1*2']},{id:'next',cells:['8','=B1+1']}],
    });
    window.offline=true;
    window.sheet.editCell({rowId:'first',columnId:'a'},'9');
    window.sheet.commitEditing();
  });
  expect(await page.evaluate(()=>{
    window.offline=false;
    return window.sheet.discardCommand([...window.sheet.pendingCommands.keys()][0]);
  })).toBe(true);
  await grid.press('Control+z');
  await grid.press('Control+y');
  expect(await page.evaluate(()=>window.commands.slice(2))).toEqual(['5','8'].map(value=>({
    type:'setCells',edits:[{rowId:'next',columnId:'a',value}],
  })));
});

test('discarded sorting is absent from both the grid and the next filter',async ({page})=>{
  await openGrid(page);
  await page.evaluate(()=>{
    window.offline=true;
    window.sheet.engine.sortBy([{col:0,direction:'desc'}]);
  });
  const result=await page.evaluate(()=>{
    const sheet=window.sheet;
    const discarded=sheet.discardCommand([...sheet.pendingCommands.keys()][0]);
    window.offline=false;
    const top=sheet.engine.getCell(0,0)?.value;
    sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'3'}]);
    return {discarded,top};
  });
  const command=await page.evaluate(()=>window.commands.at(-1));
  expect({result,command}).toMatchObject({result:{discarded:true,top:3},command:{type:'setView',view:{filter:{text:'3'}}}});
  expect(command).not.toHaveProperty('view.sort');
});

test('host-owned grid retains an active draft by ID, calculates, and round-trips an offline workbook', async ({page}) => {
  const unexpected=await openGrid(page);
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

for (const mode of ['sort','filter','presence'] as const) {
  test(`an in-flight fill respects a ${mode} update`,async ({page})=>{
    await openGrid(page);
    await page.evaluate(()=>{
      window.sheet.applySnapshot({
        columns:[{id:'a',title:'A'}],
        rows:[{id:'first',cells:['1']},{id:'second',cells:['3']},{id:'third',cells:['2']}],
      });
    });
    const grid=page.getByRole('grid');
    const box=(await grid.boundingBox())!;
    async function drag() {
      await page.mouse.click(box.x+85,box.y+47);
      await page.mouse.move(box.x+178,box.y+60);
      await page.mouse.down();
      await page.mouse.move(box.x+110,box.y+74);
    }
    await drag();
    await page.evaluate(mode=>{
      if(mode==='presence') window.sheet.setPresence([{clientId:'p',name:'Anna',color:'#5859ac',rowId:'first',columnId:'a'}]);
      else window.sheet.applySnapshot({
        columns:[{id:'a',title:'A'}],
        rows:[{id:'first',cells:['1']},{id:'second',cells:['3']},{id:'third',cells:['2']}],
        view:mode==='sort'?{sort:[{columnId:'a',direction:'asc'}]}:
          {filters:[{columnId:'a',operator:'lessThan',value:3}]},
      });
    },mode);
    await page.mouse.up();
    const state=()=>page.evaluate(()=>{
      const grid=window.sheet.engine;
      return {commands:window.commands,undo:grid.getCommandManager().canUndo(),
        rows:[0,1,2].map(r=>Number(grid.getCellStore().get(r,0)?.value))};
    });
    if(mode!=='presence') {
      expect(await state()).toEqual({commands:[],undo:false,rows:[1,3,2]});
      await drag();
      await page.mouse.up();
    }
    const result=await state();
    expect(result.commands).toEqual([{type:'setCells',edits:[
      {rowId:mode==='presence'?'second':'third',columnId:'a',value:'1'},
    ]}]);
    expect(result.rows).toEqual(mode==='presence'?[1,1,2]:[1,3,1]);
  });
}
