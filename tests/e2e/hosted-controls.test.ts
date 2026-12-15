import {test, expect, type Page} from '@playwright/test';
import type {SpreadsheetViewSettings} from '../../packages/plugins/src/index';
import {openGrid} from './fixtures/open-hosted-grid';

async function setup(page:Page, height:number, filters:SpreadsheetViewSettings['filters']=[]) {
  await openGrid(page);
  await page.evaluate(({height,filters})=>{
    const host=document.querySelector('main')!;
    Object.assign(host.style,{width:'358px',height:height+'px',overflow:'hidden'});
    window.sheet.applySnapshot({
      columns:['a','b','c','d'].map(id=>({id,title:id.toUpperCase()})),
      rows:['1','3','5'].map(x=>({id:x,cells:[x,x,x,x]})),
      view:{filters,widths:['a','b','c','d'].map(columnId=>({columnId,pixels:columnId==='a'?300:136}))},
    });
  },{height,filters});
  return page.getByRole('grid');
}

async function visibleRows(page:Page) {
  return page.evaluate(()=>{
    const g=window.sheet.engine;
    return Array.from({length:g.getDataView().visibleRowCount},(_,i)=>Number(g.getCell(i,0)?.value));
  });
}

async function clickVisible(page:Page, selector:string) {
  const button=page.locator(selector);
  await expect(button).toBeInViewport({ratio:1});
  expect(await button.evaluate(el=>{
    const r=el.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;
    return el.contains(document.elementFromPoint(x,y));
  })).toBe(true);
  await button.click();
}

test('nested menu stays under the pointer and respects the whole branch on keyboard activation',async ({page})=>{
  await page.clock.install();
  await openGrid(page);
  await page.evaluate(()=>{
    window.sheet.engine.registerContextMenuItem({
      id:'format',label:'Format',contexts:['corner'],isDisabled:()=>window.hold,
      submenu:[{id:'align',label:'Alignment',contexts:['corner'],submenu:[
        {id:'left',label:'Left',contexts:['corner'],action:()=>window.ids.push('left')},
      ]}],
    });
  });
  await page.evaluate(()=>window.sheet.engine.registerContextMenuItem({
    id:'insert',label:'Insert',contexts:['corner'],action:()=>window.ids.push('insert'),
  }));
  const corner=()=>page.getByRole('grid').click({button:'right',position:{x:22,y:16}});
  const levels=page.locator('[data-menu-depth]');
  await corner();
  for (const name of ['Format','Alignment','Left']) {
    await page.getByText(name,{exact:true}).hover();
    await page.clock.fastForward(250);
  }
  await expect(levels).toHaveCount(3);
  await page.evaluate(()=>{
    const manager=window.sheet.engine.getContextMenuManager()!;
    const format=manager.getItems().get('format')!;
    manager.setItems([format]);
  });
  await page.getByText('Left',{exact:true}).click();
  expect(await page.evaluate(()=>window.ids)).toEqual(['left']);

  await corner();
  for (const key of ['ArrowDown','ArrowRight','ArrowRight']) await page.keyboard.press(key);
  await expect(levels).toHaveCount(3);
  await page.evaluate(()=>{window.hold=true});
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>window.ids)).toEqual(['left']);
  await corner();
  for (const key of ['ArrowDown','ArrowRight']) await page.keyboard.press(key);
  await expect(levels).toHaveCount(1);

  await page.evaluate(()=>{window.hold=false});
  await page.getByText('Format',{exact:true}).click();
  await expect(levels).toHaveCount(2);
  for (const key of ['ArrowDown','ArrowRight']) await page.keyboard.press(key);
  await expect(levels).toHaveCount(3);
  await page.evaluate(()=>window.sheet.engine.unregisterContextMenuItem('format'));
  await expect(levels).toHaveCount(0);
  await expect(page.getByRole('grid')).toBeFocused();
});

test('menu returns to the nearest visible level when the last displayed choice disappears',async ({page})=>{
  await openGrid(page);
  await page.evaluate(()=>window.sheet.engine.registerContextMenuItem({
    id:'format',label:'Format',contexts:['corner'],submenu:[
      {id:'left',label:'Left',contexts:['corner'],isVisible:()=>!window.hold,action:()=>window.ids.push('left')},
      {id:'right',label:'Right',contexts:['corner'],isVisible:()=>!!window.hold && !window.ids.length,
        action:()=>window.ids.push('right')},
    ],
  }));
  const grid=page.getByRole('grid');
  const panels=page.locator('[data-menu-depth]');
  const open=async ()=>{
    await grid.click({button:'right',position:{x:22,y:16}});
    for (const key of ['ArrowDown','ArrowRight']) await page.keyboard.press(key);
    await expect(panels.last()).toHaveText('Left');
    await page.evaluate(()=>{window.hold=true});
    await page.keyboard.press('Enter');
  };
  await open();
  await expect(panels).toHaveCount(1);
  for (const key of ['ArrowRight','Enter']) await page.keyboard.press(key);
  expect(await page.evaluate(()=>window.ids)).toEqual(['right']);

  await page.evaluate(()=>{window.hold=false});
  await grid.dblclick({position:{x:80,y:49}});
  const editor=page.locator('textarea');
  await editor.fill('draft');
  await open();
  await expect(panels).toHaveCount(0);
  await expect(editor).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(editor).toHaveValue('draft!');
  expect(await page.evaluate(()=>window.ids)).toEqual(['right']);
});

test('nested menu applies the target region before evaluating plugin conditions',async ({page})=>{
  await openGrid(page);
  await page.evaluate(()=>window.sheet.engine.registerContextMenuItem({
    id:'insert',label:'Insert',contexts:['header','cell'],submenu:[
      {id:'row',label:'Row Above',contexts:['cell'],
        isVisible:ctx=>{window.ids.push('row '+ctx.row);return true},
        action:()=>window.ids.push('row')},
      {id:'column',label:'Column Left',contexts:['header'],
        action:ctx=>window.ids.push('column '+ctx.col)},
    ],
  }));
  await page.getByRole('grid').click({button:'right',position:{x:85,y:16}});
  for (const key of ['ArrowUp','ArrowRight']) await page.keyboard.press(key);
  await expect(page.locator('[data-menu-depth="1"]')).toHaveText('Column Left');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>window.ids)).toEqual(['column 0']);
});

test('blank header and gutter keep the draft, last column and row still accept commands',async ({page})=>{
  const errors:string[]=[];
  page.on('pageerror',err=>errors.push(err.message));
  await openGrid(page);
  const grid=page.getByRole('grid');
  const menu=page.locator('[data-menu-depth]');
  const editor=page.locator('textarea');
  await grid.dblclick({position:{x:80,y:49}});
  await editor.fill('draft');
  for (const position of [{x:450,y:16},{x:22,y:220}]) {
    await grid.click({position,button:'right'});
    await expect(menu).toHaveCount(0);
    await expect(editor).toBeFocused();
  }
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await expect(editor).toHaveValue('draft!');
  expect(await page.evaluate(()=>[window.selected,window.sheet.engine.getSortColumns(),window.commands]))
    .toEqual([{rowId:'first',columnId:'a'},[],[]]);
  await page.keyboard.press('Escape');
  await grid.click({position:{x:220,y:16},button:'right'});
  await menu.getByText('Insert Column After',{exact:true}).click();
  await grid.click({position:{x:22,y:75},button:'right'});
  await menu.getByText('Insert Row Below',{exact:true}).click();
  expect(await page.evaluate(()=>window.commands)).toEqual([
    {type:'insertColumn',columnId:'b',position:'after'},
    {type:'insertRow',rowId:'next',position:'after'},
  ]);
  expect(errors).toEqual([]);
});

test('a slight drag with the secondary button never resizes or fills cells',async ({page})=>{
  await openGrid(page);
  const grid=page.getByRole('grid');
  await grid.click({position:{x:80,y:45}});
  const box=await grid.boundingBox();
  const geometry=()=>page.evaluate(()=>{
    const layout=window.sheet.engine.getLayoutEngine()!;
    return [0,1].map(i=>({
      right:layout.rowNumberWidth+layout.getColumnX(i)+layout.getColumnWidth(i),
      bottom:layout.headerHeight+layout.getRowY(i)+layout.getRowHeight(i),
    }));
  });
  const before=await geometry();
  const [first,last]=before;
  for (const [x,y,dx,dy] of [[last.right+2,16,3,0],[22,last.bottom+2,0,3],[first.right-1,first.bottom-1,3,0]]) {
    await page.mouse.move(box!.x+x,box!.y+y);
    await page.mouse.down({button:'right'});
    await page.mouse.move(box!.x+x+dx,box!.y+y+dy);
    await page.mouse.up({button:'right'});
  }
  expect(await geometry()).toEqual(before);
  expect(await page.evaluate(()=>[window.commands,window.sheet.engine.getCell(0,1)?.formula]))
    .toEqual([[],'=A1*2']);
});

test('reopen both bounds from the filter icon and the column menu',async ({page})=>{
  const grid=await setup(page,192,[{columnId:'a',operator:'between',value:2,valueTo:4}]);
  expect(await visibleRows(page)).toEqual([3]);
  await grid.click({position:{x:329,y:16}});
  await expect(page.locator('.wit-filter-value')).toHaveValue('2');
  await expect(page.locator('.wit-filter-value-to')).toHaveValue('4');
  await clickVisible(page,'.wit-filter-apply');
  expect(await visibleRows(page)).toEqual([3]);
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
  await grid.click({position:{x:85,y:16},button:'right'});
  await page.getByText('Filter column',{exact:true}).click();
  await page.locator('.wit-filter-value-to').fill('5');
  await clickVisible(page,'.wit-filter-apply');
  expect(await visibleRows(page)).toEqual([3,5]);
  const saved=await page.evaluate(()=>{
    const cmd=window.commands.at(-1);
    return cmd?.type==='setView'?cmd.view.filters:undefined;
  });
  expect(saved).toEqual([{columnId:'a',operator:'between',value:2,valueTo:'5'}]);
});

for (const operator of ['in','notIn','group'] as const) {
  test(`reopen ${operator} without losing a stored condition`,async ({page})=>{
    const filters: SpreadsheetViewSettings['filters']=operator==='group'
      ? [{columnId:'a',operator:'greaterThan',value:1},{columnId:'a',operator:'lessThan',value:5}]
      : [{columnId:'a',operator,values:[1,5]}];
    const errors:string[]=[];
    page.on('pageerror',err=>errors.push(err.message));
    const grid=await setup(page,192,filters);
    await grid.click({position:{x:329,y:16}});
    await clickVisible(page,'.wit-filter-apply');
    expect(errors).toEqual([]);
    expect(await page.evaluate(()=>window.commands)).toEqual([]);
    expect(await visibleRows(page)).toEqual(operator==='in'?[1,5]:[3]);
    await grid.click({position:{x:329,y:16}});
    if (operator==='group') {
      await page.locator('.wit-filter-operator').selectOption('greaterThan');
      await page.locator('.wit-filter-value').fill('1');
      await clickVisible(page,'.wit-filter-apply');
      expect(await visibleRows(page)).toEqual([3,5]);
      return;
    }
    await page.locator('.wit-filter-operator').selectOption('equals');
    await page.locator('.wit-filter-value').fill('5');
    await clickVisible(page,'.wit-filter-apply');
    expect(await visibleRows(page)).toEqual([5]);
  });
}

for (const side of ['left','right'] as const) {
  test(`compact filter at ${side} edge stays actionable`,async ({page})=>{
    const left=side==='left';
    const grid=await setup(page,left?192:140,[{columnId:left?'a':'b',operator:'isEmpty'}]);
    if (!left) await page.evaluate(async ()=>{
      const {darkTheme,ruLocale}=await import(new URL('/core.js',location.href).href);
      window.sheet.applyProjection({theme:darkTheme,locale:ruLocale});
    });
    const scroll=left?260:150;
    await grid.evaluate((el,x)=>{el.scrollLeft=x;},scroll);
    await expect.poll(()=>page.evaluate(()=>window.sheet.engine.getScrollManager()!.scrollX)).toBe(scroll);
    const position={x:left?69:315,y:16};
    await grid.click({position});
    const panel=page.locator('.wit-filter-panel');
    await expect(panel).toBeVisible();
    const hostBox=(await page.locator('main').boundingBox())!, box=(await panel.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(hostBox.x);
    expect(box.x+box.width).toBeLessThanOrEqual(hostBox.x+hostBox.width);
    await page.locator('.wit-filter-operator').selectOption('between');
    await page.locator('.wit-filter-value').fill('2');
    await page.locator('.wit-filter-value-to').fill('4');
    if (!left) {
      expect(await panel.evaluate(el=>el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth)).toBe(true);
      await page.screenshot({path:test.info().outputPath('compact-filter-dark.png')});
    }
    await clickVisible(page,'.wit-filter-apply');
    expect(await visibleRows(page)).toEqual([3]);
    await grid.click({position});
    await page.locator('.wit-filter-value-to').fill('9');
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    expect(await visibleRows(page)).toEqual([3]);
    await grid.click({position});
    await expect(page.locator('.wit-filter-value-to')).toHaveValue('4');
    await clickVisible(page,'.wit-filter-clear');
    expect(await visibleRows(page)).toEqual([1,3,5]);
  });
}

test('the last header command is visible and operates on the chosen column',async ({page})=>{
  await page.setViewportSize({width:390,height:540});
  const grid=await setup(page,90);
  await page.locator('main').evaluate(el=>Object.assign(el.style,{marginTop:'395px',transform:'translateZ(0)'}));
  await grid.click({position:{x:85,y:16},button:'right'});
  const menu=page.locator('[data-menu-depth="0"]');
  await page.keyboard.press('ArrowUp');
  const item=page.getByText('Delete Column',{exact:true});
  await expect(item).toBeVisible();
  expect(await menu.evaluate(el=>el.scrollHeight<=el.clientHeight)).toBe(true);
  await expect(item).toBeInViewport({ratio:1});
  await page.screenshot({path:test.info().outputPath('compact-column.png')});
  await page.setViewportSize({width:390,height:150});
  await expect.poll(()=>menu.evaluate(el=>el.scrollHeight>el.clientHeight)).toBe(true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect.poll(()=>menu.evaluate(el=>el.scrollTop)).toBeGreaterThan(0);
  await clickVisible(page,'[data-menu-depth="0"] [data-index]:last-child');
  expect(await page.evaluate(()=>window.commands)).toEqual([{type:'deleteColumn',columnId:'a'}]);
});

test('a multiline comparison survives confirmation without edits',async ({page})=>{
  const grid=await setup(page,192);
  await page.evaluate(()=>window.sheet.applySnapshot({
    columns:[{id:'a',title:'A'}],
    rows:[{id:'x',cells:['x\ny']},{id:'y',cells:['xy']}],
    view:{filters:[{columnId:'a',operator:'contains',value:'x\ny'}]},
  }));
  await grid.click({position:{x:157,y:16}});
  await clickVisible(page,'.wit-filter-apply');
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
  expect(await page.evaluate(()=>window.sheet.engine.getCell(0,0)?.value)).toBe('x\ny');
});

test('a remote change closes only the stale filter panel',async ({page})=>{
  const grid=await setup(page,192,[{columnId:'a',operator:'between',value:2,valueTo:4}]);
  await grid.click({position:{x:329,y:16}});
  const upper=page.locator('.wit-filter-value-to');
  await upper.fill('5');
  const update=(value:number)=>page.evaluate(value=>window.sheet.applySnapshot({
    columns:['a','b','c','d'].map(id=>({id,title:id.toUpperCase()})),
    rows:['1','3','5'].map(x=>({id:x,cells:[x,x,x,x]})),
    view:{filters:[{columnId:'a',operator:'between',value,valueTo:4},{columnId:'d',operator:'isNotEmpty'}],
      widths:['a','b','c','d'].map(columnId=>({columnId,pixels:columnId==='a'?300:136}))},
  }),value);
  await update(2);
  await page.keyboard.type('0');
  expect(await upper.inputValue()).toBe('50');
  await update(3);
  if(await upper.isVisible())await clickVisible(page,'.wit-filter-apply');
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
  await expect(upper).toHaveCount(0);
  await grid.click({position:{x:329,y:16}});
  await expect(page.locator('.wit-filter-value')).toHaveValue('3');
  await upper.fill('5');
  await clickVisible(page,'.wit-filter-apply');
  expect(await visibleRows(page)).toEqual([3,5]);
  expect(await page.evaluate(()=>{
    const cmd=window.commands.at(-1);
    return cmd?.type==='setView'?cmd.view.filters:undefined;
  })).toContainEqual({columnId:'a',operator:'between',value:3,valueTo:'5'});
});

test('a sorted sheet without filters announces its sort on mount',async ({page})=>{
  await openGrid(page);
  await page.evaluate(async ()=>{
    window.sheet.destroy();
    const {HostedSpreadsheet}: typeof import('../../packages/plugins/src/index') =
      await import(new URL('/index.js',location.href).href);
    window.sheet=new HostedSpreadsheet(document.querySelector('main')!,{
      editable:true,onCommand(){},
      snapshot:{columns:[{id:'a',title:'A'}],rows:[{id:'first',cells:['2']},{id:'second',cells:['1']}],
        view:{sort:[{columnId:'a',direction:'asc'}]}},
    });
  });
  expect(await visibleRows(page)).toEqual([1,2]);
  await expect(page.getByRole('status')).toHaveText('Sorted by A ascending');
});

test.describe('compact table on a touch screen',()=>{
  test.use({hasTouch:true,viewport:{width:390,height:540}});
  test('choose the filter value explicitly and return to editing with a tap',async({page})=>{
    const grid=await setup(page,90);
    await page.evaluate(()=>{
      document.querySelector('main')!.style.marginTop='170px';
      window.sheet.applyProjection({editOnTap:true});
    });
    await grid.tap({position:{x:329,y:16}});
    const filter=page.locator('.wit-filter-panel');
    await expect(filter).toBeFocused();
    const value=filter.locator('input').first();
    await value.tap();
    await expect(value).toBeFocused();
    await page.setViewportSize({width:390,height:290});
    await value.fill('3');
    await clickVisible(page,'.wit-filter-apply');
    expect(await visibleRows(page)).toEqual([3]);
    await grid.tap({position:{x:329,y:16}});
    await expect(filter).toBeVisible();
    await page.touchscreen.tap(20,18);
    await expect(filter).toHaveCount(0);
    await grid.tap({position:{x:85,y:47}});
    await expect(page.locator('textarea')).toBeFocused();
    await expect(page.locator('[data-menu-depth]')).toHaveCount(0);
  });
});
