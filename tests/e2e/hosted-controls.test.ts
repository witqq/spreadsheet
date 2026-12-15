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

test('filter dismissal resumes search and the selected digit inside the time editor',async ({page})=>{
  await openGrid(page);
  const engine=await page.evaluateHandle(async ()=>{
    window.sheet.destroy();
    const {SpreadsheetEngine}:typeof import('../../packages/core/src/index')=await import(new URL('/core.js',location.href).href);
    const engine=new SpreadsheetEngine({
      columns:[
        {key:'fruit',type:'select',title:'Fruit',width:128,selectOptions:[{value:'apple'},{value:'apricot'}]},
        {key:'time',type:'datetime',title:'Time',width:128},
      ],
      data:[{fruit:'apple',time:'2026-03-01T04:30'}],rowCount:1,editable:true,
    });
    engine.mount(document.querySelector('main')!);
    return engine;
  });
  const grid=page.getByRole('grid');
  const inputs=page.getByRole('dialog').getByRole('textbox');
  const interrupt=()=>engine.evaluate(e=>{e.openFilterPanel(0);e.closeFilterPanel()});
  await grid.dblclick({position:{x:80,y:47}});
  await page.keyboard.type('ap');
  await grid.click({position:{x:22,y:16},button:'right'});
  await expect(inputs).toHaveValue('ap');
  await engine.evaluate(e=>e.openFilterPanel(1));
  await grid.click({position:{x:450,y:16}});
  await page.keyboard.type('r');
  await expect(inputs).toHaveValue('apr');
  await page.keyboard.press('Enter');
  expect(await engine.evaluate(e=>e.getCellStore().get(0,0)?.value)).toBe('apricot');

  await grid.dblclick({position:{x:218,y:47}});
  await page.keyboard.press('Tab');
  await interrupt();
  await page.keyboard.type('15');
  await expect(inputs.first()).toHaveValue('15');
  await interrupt();
  await page.keyboard.press('ArrowUp');
  await expect(inputs.first()).toHaveValue('16');
  await inputs.last().click();
  await interrupt();
  await page.keyboard.press('ArrowDown');
  await expect(inputs.last()).toBeFocused();
  await expect(inputs.last()).toHaveValue('29');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowRight');
  await interrupt();
  await page.keyboard.press('Backspace');
  await expect(inputs.last()).toHaveValue('0');
  await interrupt();
  await page.keyboard.type('4');
  await expect(inputs.last()).toHaveValue('40');
  await page.keyboard.press('Enter');
  expect(await engine.evaluate(e=>e.getCellStore().get(0,1)?.value)).toBe('2026-03-01T16:40');
});

test('calendar keeps keyboard input after filter dismissal and cannot write through a reused row',async ({page})=>{
  await openGrid(page);
  const engine=await page.evaluateHandle(async ()=>{
    window.sheet.destroy();
    const {SpreadsheetEngine}:typeof import('../../packages/core/src/index')=await import(new URL('/core.js',location.href).href);
    const engine=new SpreadsheetEngine({
      columns:[{key:'date',type:'date',title:'Date',width:128},{key:'amount',title:'Amount',width:128}],
      data:[{date:'2026-03-01',amount:2},{date:'2026-08-15',amount:4}],rowCount:2,editable:true,
    });
    engine.mount(document.querySelector('main')!);
    return engine;
  });
  const calendar=page.getByRole('dialog',{name:'Date picker'});
  const open=async ()=>{
    await page.getByRole('grid').dblclick({position:{x:80,y:47}});
    await expect(calendar).toBeFocused();
  };
  const chooseNext=async ()=>{
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
  };
  const dates=()=>engine.evaluate(e=>[0,1].map(row=>e.getCellStore().get(row,0)?.value));
  await open();
  await engine.evaluate(e=>{
    e.openFilterPanel(1);
    e.setColumnFilter(1,[{col:1,operator:'greaterThan',value:1}]);
  });
  await expect(calendar).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(calendar).toHaveCount(0);

  await open();
  await engine.evaluate(e=>e.replaceRows(1,[{date:'2030-01-02',amount:4}]));
  await chooseNext();
  expect(await dates()).toEqual(['2026-03-02','2030-01-02']);
  await open();
  await engine.evaluate(e=>e.replaceRows(0,[{date:'2027-01-01',amount:2}]));
  await expect(calendar).toHaveCount(0);
  await open();
  await engine.evaluate(e=>e.sortBy([{col:1,direction:'desc'}]));
  await expect(calendar).toHaveCount(0);
  await open();
  await engine.evaluate(e=>e.getCellStore().set(1,0,{value:'2030-01-02',readOnly:true}));
  await chooseNext();
  expect(await dates()).toEqual(['2027-01-01','2030-01-02']);
});

test('standalone menu and filter return typing to the surviving draft without taking another field’s focus',async ({page})=>{
  await openGrid(page);
  const engine=await page.evaluateHandle(async ()=>{
    window.sheet.destroy();
    const {SpreadsheetEngine}:typeof import('../../packages/core/src/index')=await import(new URL('/core.js',location.href).href);
    const engine=new SpreadsheetEngine({
      columns:[{key:'name',title:'Name',width:128},{key:'age',title:'Age',width:128}],
      data:[{name:'Alice',age:22},{name:'Bob',age:25}],rowCount:200,editable:true,
    });
    engine.mount(document.querySelector('main')!);
    document.body.append(document.createElement('input'));
    return engine;
  });
  const grid=page.getByRole('grid'), editor=page.locator('textarea');
  const menu=page.locator('[data-menu-depth]');
  const rowMenu=()=>grid.click({button:'right',position:{x:22,y:74}});
  await grid.dblclick({position:{x:80,y:47}});
  await editor.fill('draft');
  await editor.evaluate(field=>field.setSelectionRange(2,2));
  await rowMenu();
  await expect(menu).toBeFocused();
  await engine.evaluate(e=>e.replaceRows(1,[{name:'Bob2',age:26}]));
  await expect(menu).toHaveCount(0);
  await page.keyboard.type('X');
  await expect(editor).toHaveValue('drXaft');

  await engine.evaluate(e=>e.openFilterPanel(1));
  const filter=page.locator('.wit-filter-value').first();
  await filter.fill('unsent');
  await engine.evaluate(e=>e.setColumnFilter(0,[{col:0,operator:'isNotEmpty'}]));
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue('unsent');
  await engine.evaluate(e=>e.setColumnFilter(1,[{col:1,operator:'greaterThan',value:1}]));
  await expect(filter).toHaveCount(0);
  await page.keyboard.type('Y');
  await expect(editor).toHaveValue('drXYaft');

  await engine.evaluate(e=>e.clearFilters());
  await rowMenu();
  await grid.hover({position:{x:405,y:200}});
  await page.mouse.wheel(0,125);
  await expect(editor).toHaveCount(0);
  await expect(menu).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(grid).toBeFocused();

  const title=page.locator('body > input');
  for (const allow of [true,false]) {
    await engine.evaluate((e,allow)=>{
      const edit=e.getInlineEditor()!;
      edit.setHooks({beforeCommit:()=>allow});
      edit.open(9,0,allow?'saved':'draft');
    },allow);
    await title.focus();
    const before=await grid.evaluate(g=>g.scrollTop);
    await page.mouse.wheel(0,50);
    await expect.poll(()=>grid.evaluate(g=>g.scrollTop)).toBeGreaterThan(before);
    await page.keyboard.type('Z');
    await expect(title).toHaveValue(allow?'Z':'ZZ');
    await expect(editor).toHaveCount(allow?0:1);
  }
  await expect(editor).toHaveValue('draft');
});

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

test('empty context requests and dismissals inside the grid preserve the actual typing target',async ({page})=>{
  await openGrid(page);
  const grid=page.getByRole('grid'), editor=page.locator('textarea');
  const panels=page.locator('[data-menu-depth], .wit-filter-panel');
  const menu=async ()=>{
    await grid.click({position:{x:22,y:74},button:'right'});
    await expect(panels.first()).toBeFocused();
  };
  const filter=async ()=>{
    await page.evaluate(()=>window.sheet.engine.openFilterPanel(1));
    await expect(page.locator('.wit-filter-value').first()).toBeFocused();
  };
  await grid.click({position:{x:80,y:47}});
  const edge=await page.evaluate(()=>{
    const layout=window.sheet.engine.getLayoutEngine()!;
    return {x:layout.rowNumberWidth+layout.getColumnWidth(0),y:layout.headerHeight+layout.getRowHeight(0)};
  });
  await menu();
  await grid.click({position:{x:edge.x+2,y:edge.y+2}});
  await page.keyboard.type('draft');
  await expect(editor).toHaveValue('draft');
  await editor.evaluate(el=>el.setSelectionRange(2,2));
  await page.evaluate(()=>window.sheet.engine.registerContextMenuItem({
    id:'hidden',label:'Hidden',contexts:['corner'],isVisible:()=>false,
  }));
  await grid.click({position:{x:22,y:16},button:'right'});
  await expect(panels).toHaveCount(0);
  await page.keyboard.type('X');
  await expect(editor).toHaveValue('drXaft');

  await page.evaluate(()=>{const input=document.createElement('input');input.id='title';document.body.append(input)});
  const title=page.locator('#title');
  let letter='X';
  for (const open of [menu,filter]) {
    const empty=[{x:450,y:16},{x:22,y:240},{x:450,y:240}];
    const boundary=open===menu?{x:edge.x-1,y:16}:{x:22,y:edge.y-1};
    for (const position of [...empty,boundary]) {
      await editor.evaluate(el=>el.setSelectionRange(2,3));
      await open();
      await grid.click({position});
      await expect(panels).toHaveCount(0);
      letter=letter==='X'?'Y':'X';
      await page.keyboard.type(letter);
      await expect(editor).toHaveValue('dr'+letter+'aft');
    }
    await open();
    await title.click();
    await page.keyboard.type('N');
    await expect(title).toHaveValue('N');
    await title.clear();
    await expect(editor).toHaveValue('dr'+letter+'aft');
    await editor.focus();
  }
  await page.keyboard.press('Enter');
  expect(await page.evaluate(()=>window.commands)).toEqual([
    {type:'setCells',edits:[{rowId:'first',columnId:'a',value:'drXaft'}]},
  ]);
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
  test('a hold without commands after a filter returns typing to the draft',async({page})=>{
    await openGrid(page);
    await page.evaluate(()=>{
      window.sheet.editCell({rowId:'first',columnId:'a'},'draft');
      document.querySelector('textarea')!.setSelectionRange(2,2);
      window.sheet.engine.openFilterPanel(1);
    });
    await expect(page.locator('.wit-filter-panel')).toBeFocused();
    const grid=page.getByRole('grid');
    await grid.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      const point={clientX:rect.left+22,clientY:rect.top+16};
      el.dispatchEvent(new PointerEvent('pointerdown',{...point,pointerType:'touch',bubbles:true}));
      const contact=new Touch({target:el,identifier:1,...point});
      for (const phase of ['touchstart','touchend']) {
        const event=new TouchEvent(phase,{bubbles:true,cancelable:true,
          touches:phase==='touchstart'?[contact]:[],changedTouches:[contact]});
        Object.defineProperty(event,'timeStamp',{value:phase==='touchstart'?100:800});
        el.dispatchEvent(event);
      }
    });
    await expect(page.locator('[data-menu-depth],.wit-filter-panel')).toHaveCount(0);
    await page.keyboard.type('X');
    await expect(page.locator('textarea')).toHaveValue('drXaft');
  });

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
