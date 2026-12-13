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
  await button.scrollIntoViewIfNeeded();
  expect(await button.evaluate(el=>{
    const r=el.getBoundingClientRect(), main=document.querySelector('main')!.getBoundingClientRect();
    const x=r.left+r.width/2, y=r.top+r.height/2;
    return x>=main.left && x<=main.right && y>=main.top && y<=main.bottom &&
      el.contains(document.elementFromPoint(x,y));
  })).toBe(true);
  await button.click();
}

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
      await page.locator('main').screenshot({path:test.info().outputPath('compact-filter-dark.png')});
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
  const grid=await setup(page,160);
  await grid.click({position:{x:85,y:16},button:'right'});
  const menu=page.locator('[data-menu-depth="0"]');
  await page.keyboard.press('ArrowUp');
  const item=page.getByText('Delete Column',{exact:true});
  await expect(item).toBeVisible();
  expect(await menu.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollTop>0)).toBe(true);
  await page.locator('main').screenshot({path:test.info().outputPath('compact-column.png')});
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
  await expect(upper).toHaveValue('5');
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
