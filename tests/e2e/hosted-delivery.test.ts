import { expect, test, type Page } from '@playwright/test';
import type { SpreadsheetViewSettings } from '../../packages/plugins/src/index';
import { openGrid } from './fixtures/open-hosted-grid';

const first = { rowId: 'first', columnId: 'a' };
const second = { rowId: 'second', columnId: 'a' };
const twoColumns = {
  columns: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }],
  rows: [{ id: 'first', cells: ['2', 'x'] }, { id: 'second', cells: ['1', 'y'] }],
};
const ascending = { sort: [{ columnId: 'a', direction: 'asc' }] } as const;
const filter = (text: string) => ({ filter: { columnId: 'a', text } });
const write = (address: typeof first, value: string) => ({ type: 'setCells', edits: [{ ...address, value }] });
const edit = (value: string) => write(first, value);

async function show(page: Page, a = '2', b = '1', view?: SpreadsheetViewSettings) {
  await page.evaluate(snapshot => window.sheet.applySnapshot(snapshot), {
    columns: [{ id: 'a', title: 'A' }],
    rows: [{ id: 'first', cells: [a] }, { id: 'second', cells: [b] }],
    view,
  });
}

test.beforeEach(async ({ page }) => {
  await openGrid(page);
  await page.evaluate(() => { window.deliveries = []; });
  await show(page);
});

async function enter(page: Page, value: string, address = first) {
  await page.evaluate(({ address, value }) => {
    window.sheet.editCell(address, value);
    window.sheet.commitEditing();
  }, { address, value });
}

async function accept(page: Page, index: number) {
  await page.evaluate(i => window.deliveries![i].accept(), index);
  await expect.poll(() => page.evaluate(i =>
    window.sheet.pendingCommands.has(window.ids[i]), index)).toBe(false);
}

async function reject(page: Page, index: number) {
  await page.evaluate(i => window.deliveries![i].reject(new Error('Refused')), index);
}

async function rejectAndDiscard(page: Page, index = 0) {
  await reject(page, index);
  expect(await page.evaluate(i => window.sheet.discardCommand(window.ids[i]), index)).toBe(true);
}

const visibleA = (page: Page) => page.evaluate(() => {
  const grid = window.sheet.engine;
  return Array.from({ length: grid.getDataView().visibleRowCount }, (_, row) =>
    String(grid.getCell(row, 0)?.value));
});

async function expectSource(page: Page, expected: string) {
  expect(await page.evaluate(() => window.sheet.pendingCommands.size)).toBe(0);
  expect(await top(page)).toBe(expected);
  await page.evaluate(address => window.sheet.editCell(address), first);
  await expect(page.locator('textarea')).toHaveValue(expected);
  await page.locator('textarea').press('Escape');
}

const top = (page: Page) => page.evaluate(() => String(window.sheet.engine.getCell(0, 0)?.value));

async function undo(page: Page, expected: string[]) {
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(() => window.commands)).toEqual(expected.map(edit));
  const restored = expected.at(-1)!;
  expect(await top(page)).toBe(restored);
  await accept(page, expected.length - 1);
  await show(page, restored);
  await expectSource(page, restored);
}

test('a hold cannot target a replacement row before the menu opens', async ({ page }) => {
  const grid = page.getByRole('grid');
  const hold = (phase: 'start' | 'end' | 'system') => grid.evaluate((el, phase) => {
    const rect = el.getBoundingClientRect();
    const point = { clientX: rect.left + 22, clientY: rect.top + 47 };
    if (phase === 'system') {
      el.dispatchEvent(new MouseEvent('contextmenu', { ...point, bubbles: true, cancelable: true }));
      return;
    }
    const contact = new Touch({ target: el, identifier: 1, ...point });
    const event = new TouchEvent('touch' + phase, {
      bubbles: true, cancelable: true, touches: phase === 'start' ? [contact] : [], changedTouches: [contact],
    });
    Object.defineProperty(event, 'timeStamp', { value: phase === 'start' ? 100 : 800 });
    el.dispatchEvent(event);
  }, phase);
  const menu = page.locator('[data-menu-depth]');
  await hold('start');
  await show(page, '2', '1', ascending);
  await hold('end');
  expect(await menu.count()).toBe(0);
  await hold('start');
  await show(page);
  await hold('system');
  await hold('end');
  expect(await menu.count()).toBe(0);
  await hold('start');
  await page.evaluate(() => window.sheet.engine.replaceRows(0, [{ a: 'new' }]));
  await hold('end');
  expect(await menu.count()).toBe(0);
  await hold('start');
  await hold('end');
  await expect(page.getByText('Delete Row', { exact: true })).toBeVisible();
});

test('dismissing a neighboring menu resumes the original draft at the caret', async ({ page }) => {
  await page.evaluate(address => window.sheet.editCell(address, 'draft'), first);
  const input = page.locator('textarea');
  await input.evaluate(el => el.setSelectionRange(2, 2));
  const host = page.locator('main');
  await host.evaluate(el => Object.assign(el.style, { height: '62px', overflow: 'hidden' }));
  const grid = page.getByRole('grid');
  await expect(grid).toHaveCSS('height', '62px');
  await grid.click({ button: 'right', position: { x: 85, y: 15 } });
  await expect(page.locator('[data-menu-depth]')).toBeFocused();
  // Sorting puts the draft on the second row, with only its border in view.
  await show(page, '2', '1', ascending);
  await page.keyboard.press('Escape');
  await expect(input).toBeInViewport({ ratio: 1 });
  const position = await input.boundingBox();
  await page.keyboard.type('X');
  expect(await input.boundingBox()).toEqual(position);
  expect(await host.evaluate(el => el.scrollTop)).toBe(0);
  expect(await input.inputValue()).toBe('drXaft');
  expect(await page.evaluate(() => window.commands)).toEqual([]);
});

for (const [label, command] of [
  ['Delete Row', { type: 'deleteRow', rowId: 'first' }],
  ['Insert Row Above', { type: 'insertRow', rowId: 'first', position: 'before' }],
  ['Insert Row Below', { type: 'insertRow', rowId: 'first', position: 'after' }],
] as const) {
  test(`${label} keeps its original target when the host sorts with the menu open`, async ({ page }) => {
    const grid = page.getByRole('grid');
    await grid.click({ position: { x: 85, y: 47 } });
    await grid.click({ button: 'right', position: { x: 22, y: 47 } });
    const item = page.getByText(label, { exact: true });
    await expect(item).toBeVisible();
    await show(page, '2', '1', ascending);
    expect(await top(page)).toBe('1');
    expect(await page.locator('[data-menu-depth]').evaluate(el => el === document.activeElement)).toBe(true);
    await item.click();
    expect(await page.evaluate(() => window.commands)).toEqual([command]);
  });
}

test('a draft retains its conflict source but undo restores the confirmed value after discard', async ({ page }) => {
  await enter(page, '9');
  await page.evaluate(address => window.sheet.editCell(address, '7'), first);
  await rejectAndDiscard(page);
  await show(page, '11');
  expect(await top(page)).toBe('11');
  await expect(page.locator('textarea')).toHaveValue('7');
  expect(await page.evaluate(() => String(window.sheet.engine.getInlineEditor()?.input?.originalValue))).toBe('9');
  await page.locator('textarea').press('Enter');
  await accept(page, 1);
  await show(page, '7');
  await undo(page, ['9', '7', '11']);
});

for (const timing of ['before', 'after'] as const) {
  test(`two rapid edits preserve the latest value and undo with snapshots ${timing} replies`, async ({ page }) => {
    await enter(page, '9');
    await enter(page, '7');
    expect(await top(page)).toBe('7');
    if (timing === 'before') await show(page, '9');
    await accept(page, 0);
    await expect.poll(() => page.evaluate(() => window.commands)).toEqual([edit('9'), edit('7')]);
    if (timing === 'after') await show(page, '9');
    expect.soft(await top(page)).toBe('7');
    if (timing === 'before') await show(page, '7');
    await accept(page, 1);
    await page.evaluate(() => window.sheet.flush());
    expect.soft(await top(page)).toBe('7');
    if (timing === 'after') await show(page, '7');
    await expectSource(page, '7');
    await undo(page, ['9', '7', '9']);
  });
}

test('undo of a later accepted edit skips the discarded edit it replaced', async ({ page }) => {
  await enter(page, '9');
  await enter(page, '7');
  await rejectAndDiscard(page);
  await expect.poll(() => page.evaluate(() => window.commands)).toEqual([edit('9'), edit('7')]);
  await show(page, '7');
  await accept(page, 1);
  await expectSource(page, '7');
  await undo(page, ['9', '7', '2']);
});

for (const target of [first, second]) {
  test(`after rejection undo still targets the last gesture on ${target.rowId}/a`, async ({ page }) => {
    const sameRow = target === first;
    await enter(page, '9');
    await enter(page, '7');
    await enter(page, '5', target);
    await rejectAndDiscard(page);
    await show(page, '7');
    await accept(page, 1);
    const values = sameRow ? ['5', '1'] : ['7', '5'];
    await show(page, values[0], values[1]);
    await accept(page, 2);
    await page.evaluate(() => window.sheet.flush());
    expect(await visibleA(page)).toEqual(values);
    await page.getByRole('grid').press('Control+z');
    expect(await page.evaluate(() => window.commands)).toEqual([
      edit('9'), edit('7'), write(target, '5'), write(target, sameRow ? '7' : '1'),
    ]);
    expect(await visibleA(page)).toEqual(['7', '1']);
    await accept(page, 3);
    await show(page, '7');
    await expectSource(page, '7');
    expect(await visibleA(page)).toEqual(['7', '1']);
  });
}

test('discarding the unsent edit and rejecting its predecessor restores the confirmed source without a snapshot', async ({ page }) => {
  await enter(page, '9');
  await enter(page, '7');
  const pending = await page.evaluate(() => Array.from(window.sheet.pendingCommands));
  expect(pending[1][1]).toEqual(edit('7'));
  expect(await page.evaluate(id => window.sheet.discardCommand(id), pending[1][0])).toBe(true);
  expect(await top(page)).toBe('9');
  await rejectAndDiscard(page);
  await page.evaluate(() => window.sheet.flush());
  expect(await page.evaluate(() => window.commands)).toEqual([edit('9')]);
  await expectSource(page, '2');
});

test('undo requested before either reply skips the rejected value once the second edit is accepted', async ({ page }) => {
  await enter(page, '9');
  await enter(page, '7');
  await page.getByRole('grid').press('Control+z');
  await rejectAndDiscard(page);
  await show(page, '7');
  await accept(page, 1);
  expect(await page.evaluate(() => window.commands)).toEqual([edit('9'), edit('7'), edit('2')]);
  expect(await top(page)).toBe('2');
  await accept(page, 2);
  await expectSource(page, '2');
});

test('undo of a pending edit does not fall back to a previous accepted edit on rejection', async ({ page }) => {
  await enter(page, '9');
  await show(page, '9');
  await accept(page, 0);
  await enter(page, '7');
  await page.getByRole('grid').press('Control+z');
  await rejectAndDiscard(page, 1);
  expect(await page.evaluate(() => window.commands)).toEqual([edit('9'), edit('7')]);
  await expectSource(page, '9');
  await undo(page, ['9', '7', '2']);
});

test('redo requested during undo restores the same edit after the host accepts undo', async ({ page }) => {
  await enter(page, '9');
  await show(page, '9');
  await accept(page, 0);
  const grid = page.getByRole('grid');
  await grid.press('Control+z');
  await grid.press('Control+y');
  await show(page, '2');
  await accept(page, 1);
  expect(await page.evaluate(() => window.commands)).toEqual([edit('9'), edit('2'), edit('9')]);
  await accept(page, 2);
  await expectSource(page, '9');
});

async function retry(page: Page, snapshotBeforeReply?: string) {
  await reject(page, 0);
  expect(await top(page)).toBe('2');
  const retried = page.evaluate(() => window.sheet.retryCommand(window.ids[0]));
  await expect.poll(() => page.evaluate(() => window.commands)).toEqual([edit('9'), edit('9')]);
  const ids = await page.evaluate(() => window.ids);
  expect(ids[1]).toBe(ids[0]);
  if (snapshotBeforeReply !== undefined) await show(page, snapshotBeforeReply);
  await accept(page, 1);
  expect(await retried).toBe(true);
}

for (const timing of ['before', 'after'] as const) {
  test(`a successful retry is undoable with a snapshot ${timing} the reply`, async ({ page }) => {
    await enter(page, '9');
    await retry(page, timing === 'before' ? '9' : undefined);
    if (timing === 'after') await show(page, '9');
    await expectSource(page, '9');
    await undo(page, ['9', '9', '2']);
  });
}

for (const direction of ['undo','redo'] as const) for(const recovery of ['discard','retry'] as const) {
  test(`a refused ${direction} keeps the last accepted target, value type and sorted order on ${recovery}`, async ({ page }) => {
    await show(page,'2','1',ascending);
    await enter(page,'9');
    await show(page,'9','1',ascending);
    await accept(page,0);
    await enter(page,'7',second);
    await show(page,'9','7',ascending);
    await accept(page,1);
    const grid=page.getByRole('grid');
    if(direction==='redo') {
      await grid.press('Control+z');
      await show(page,'9','1',ascending);
      await accept(page,2);
      await grid.press('Control+z');
      await show(page,'2','1',ascending);
      await accept(page,3);
    }
    const key=direction==='undo'?'Control+z':'Control+y';
    const index=direction==='undo'?2:4;
    const wanted=direction==='undo'?write(second,'1'):edit('9');
    await grid.press(key);
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(wanted);
    await reject(page,index);
    expect.soft(await page.evaluate(()=>[0,1].map(row=>window.sheet.engine.getCell(row,0)?.value)))
      .toEqual(direction==='undo'?[7,9]:[1,2]);
    const id=await page.evaluate(i=>window.ids[i],index);
    if(recovery==='retry'){
      const retried=page.evaluate(id=>window.sheet.retryCommand(id),id);
      await expect.poll(()=>page.evaluate(()=>window.ids)).toHaveLength(index+2);
      expect(await page.evaluate(()=>window.ids.at(-1))).toBe(id);
      expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(wanted);
      await show(page,'9','1',ascending);
      await accept(page,index+1);
      expect(await retried).toBe(true);
    }else expect(await page.evaluate(id=>window.sheet.discardCommand(id),id)).toBe(true);
    await page.evaluate(()=>window.sheet.flush());
    await grid.press(key);
    const nextIndex=index+(recovery==='retry'?2:1);
    const nextStep=direction==='undo'?edit('2'):write(second,'7');
    expect(await page.evaluate(i=>window.commands[i],nextIndex)).toEqual(recovery==='retry'?nextStep:wanted);
    await accept(page,nextIndex);
  });
}

test('a later gesture stays above a retried write in undo history', async ({ page }) => {
  await enter(page, '9');
  await reject(page, 0);
  const retried = page.evaluate(() => window.sheet.retryCommand(window.ids[0]));
  await expect.poll(() => page.evaluate(() => window.commands.length)).toBe(2);
  await enter(page, '5', second);
  await accept(page, 1);
  expect(await retried).toBe(true);
  await accept(page, 2);
  await show(page, '9', '5');
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(() => window.commands.at(-1))).toEqual(write(second, '1'));
  await accept(page, 3);
  expect(await visibleA(page)).toEqual(['9', '1']);
});

for (const change of ['a renamed column', 'a row inserted above'] as const) {
  test(`reopening a pending cell after ${change} appends to the local source at the same address`, async ({ page }) => {
    const inserted = change === 'a row inserted above';
    const snapshot = (value: string) => ({
      columns: [{ id: 'a', title: inserted ? 'A' : 'Renamed' }],
      rows: [
        ...(inserted ? [{ id: 'new', cells: ['8'] }] : []),
        { id: 'first', cells: [value] },
        { id: 'second', cells: ['1'] },
      ],
    });
    await enter(page, '9');
    await page.evaluate(state => window.sheet.applySnapshot(state), snapshot('2'));
    expect.soft(await visibleA(page)).toEqual(inserted ? ['8', '9', '1'] : ['9', '1']);
    await page.evaluate(address => window.sheet.editCell(address), first);
    expect.soft(await page.locator('textarea').inputValue()).toBe('9');
    await page.keyboard.press('End');
    await page.keyboard.type('5');
    await page.evaluate(state => window.sheet.applySnapshot(state), snapshot('9'));
    await accept(page, 0);
    const original = await page.evaluate(() => {
      const source = window.sheet.engine.getInlineEditor()?.input?.originalValue;
      window.sheet.commitEditing();
      return String(source);
    });
    expect.soft(original).toBe('9');
    expect(await page.evaluate(() => window.commands)).toEqual([edit('9'), edit('95')]);
    await accept(page, 1);
    expect(await visibleA(page)).toEqual(inserted ? ['8', '95', '1'] : ['95', '1']);
  });
}

test('rejecting a pending edit after a column rename restores the confirmed source', async ({ page }) => {
  await enter(page, '9');
  await page.evaluate(() => window.sheet.applySnapshot({
    columns: [{ id: 'a', title: 'Renamed' }],
    rows: [{ id: 'first', cells: ['2'] }, { id: 'second', cells: ['1'] }],
  }));
  expect.soft(await top(page)).toBe('9');
  await rejectAndDiscard(page);
  await expectSource(page, '2');
  expect(await page.evaluate(() => window.commands)).toEqual([edit('9')]);
});

test('a remote row insertion keeps typing in the external title while retaining the cell draft', async ({page})=>{
  await page.evaluate(address=>{
    window.sheet.editCell(address,'4275');
    const title=document.createElement('input');
    title.id='title';
    document.body.prepend(title);
    title.value='Note';
    title.focus();
    title.setSelectionRange(4,4);
    window.sheet.applySnapshot({
      columns:[{id:'a',title:'A'}],
      rows:[{id:'new',cells:['8']},{id:'first',cells:['2']},{id:'second',cells:['1']}],
    });
  },first);
  await page.keyboard.press('9');
  expect(await page.locator('#title').inputValue()).toBe('Note9');
  expect(await page.locator('textarea').inputValue()).toBe('4275');
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
});

for (const owner of ['field', 'menu', 'filter']) test(`a new row preserves the selected draft text with the ${owner} focused`, async ({ page }) => {
  await page.evaluate(address => window.sheet.editCell(address, '4275'), first);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  if (owner === 'filter') {
    await page.evaluate(() => window.sheet.engine.openFilterPanel(0));
    await expect(page.locator('.wit-filter-value').first()).toBeFocused();
  } else if (owner === 'menu') {
    await page.getByRole('grid').click({ button: 'right', position: { x: 85, y: 15 } });
    await expect(page.locator('[data-menu-depth]')).toBeFocused();
  }
  await page.evaluate(() => window.sheet.applySnapshot({
    columns: [{ id: 'a', title: 'A' }],
    rows: [{ id: 'new', cells: ['8'] }, { id: 'first', cells: ['2'] }, { id: 'second', cells: ['1'] }],
  }));
  await expect(page.locator('[data-menu-depth]')).toHaveCount(0);
  await page.keyboard.type('9');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.commands)).toEqual([edit('4295')]);
  await accept(page, 0);
});

for (const delivery of ['initial delivery', 'retry'] as const) {
  test(`a newer snapshot during ${delivery} wins and cannot be overwritten by undo`, async ({ page }) => {
    await enter(page, '9');
    if (delivery === 'retry') {
      await retry(page, '11');
    } else {
      await show(page, '11');
      await accept(page, 0);
    }
    await expectSource(page, '11');
    await page.getByRole('grid').press('Control+z');
    const sent = delivery === 'retry' ? [edit('9'), edit('9')] : [edit('9')];
    expect(await page.evaluate(() => window.commands)).toEqual(sent);
    expect(await top(page)).toBe('11');
  });
}

for (const setting of ['filter', 'sort'] as const) {
  test(`accepting a cell edit keeps the accepted ${setting} before the combined snapshot`, async ({ page }) => {
    const filtering = setting === 'filter';
    const view = filtering ? { filter: { columnId: 'b', text: 'x' } } : ascending;
    await page.evaluate(({ snapshot, filtering }) => {
      window.sheet.applySnapshot(snapshot);
      const grid = window.sheet.engine;
      if (filtering) grid.setColumnFilter(1, [{ col: 1, operator: 'contains', value: 'x' }]);
      else grid.sortBy([{ col: 0, direction: 'asc' }]);
    }, { snapshot: twoColumns, filtering });
    expect(await visibleA(page)).toEqual(filtering ? ['2'] : ['1', '2']);
    await enter(page, '9');
    await accept(page, 0);
    await accept(page, 1);
    await page.evaluate(() => window.sheet.flush());
    const expected = filtering ? ['9'] : ['1', '9'];
    expect.soft(await visibleA(page)).toEqual(expected);
    expect.soft(await page.evaluate(() => {
      const grid = window.sheet.engine;
      return {
        filters: grid.getFilterEngine().conditions.map(({ col, operator, value }) => ({ col, operator, value })),
        sort: grid.getSortColumns(),
      };
    })).toEqual({
      filters: filtering ? [{ col: 1, operator: 'contains', value: 'x' }] : [],
      sort: filtering ? [] : [{ col: 0, direction: 'asc' }],
    });
    const confirmed = structuredClone(twoColumns);
    confirmed.rows[0].cells[0] = '9';
    await page.evaluate(snapshot => window.sheet.applySnapshot(snapshot), { ...confirmed, view });
    expect(await visibleA(page)).toEqual(expected);
    expect(await page.evaluate(() => window.commands)).toEqual([{ type: 'setView', view }, edit('9')]);
  });
}

test('duplicate retry requests while waiting for another cell reserve one delivery and one history entry', async ({page})=>{
  await enter(page,'9');
  await reject(page,0);
  await enter(page,'5',second);
  const attempts=page.evaluate(()=>{
    const retry=()=>window.sheet.retryCommand(window.ids[0]);
    return Promise.all([retry(),retry()]);
  });
  await show(page,'2','5');
  await accept(page,1);
  await expect.poll(()=>page.evaluate(()=>window.commands.length)).toBe(3);
  await reject(page,2);
  expect(await page.evaluate(()=>window.commands)).toEqual([edit('9'),write(second,'5'),edit('9')]);
  expect(await attempts).toEqual([false,false]);
  const again=page.evaluate(()=>window.sheet.retryCommand(window.ids[0]));
  await expect.poll(()=>page.evaluate(()=>window.commands.length)).toBe(4);
  await show(page,'9','5');
  await accept(page,3);
  expect(await again).toBe(true);
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(edit('2'));
  await accept(page,4);
  expect(await visibleA(page)).toEqual(['2','5']);
});

for(const retrySort of [false,true])test(`a queued filter preserves the confirmed sort and peer decoration, retry=${retrySort}`,async({page})=>{
  await page.evaluate(snapshot=>{
    window.sheet.applySnapshot(snapshot);
    window.sheet.engine.sortBy([{col:0,direction:'asc'}]);
  },twoColumns);
  const sortIndex=retrySort?1:0;
  if(retrySort)await reject(page,0);
  const retry=retrySort?page.evaluate(()=>window.sheet.retryCommand(window.ids[0])):undefined;
  await expect.poll(()=>page.evaluate(()=>window.commands.length)).toBe(sortIndex+1);
  await page.evaluate(()=>window.sheet.engine.setColumnFilter(1,[{col:1,operator:'contains',value:'x'}]));
  expect(await page.evaluate(()=>window.commands.length)).toBe(sortIndex+1);
  const view={...ascending,decorators:[{...first,link:{url:'x'}}]};
  await page.evaluate(snapshot=>window.sheet.applySnapshot(snapshot),{...twoColumns,view});
  await accept(page,sortIndex);
  if(retry)expect(await retry).toBe(true);
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({
    type:'setView',view:{...view,filter:{columnId:'b',text:'x'}},
  });
  await rejectAndDiscard(page,sortIndex+1);
  expect(await visibleA(page)).toEqual(['1','2']);
  expect(await page.evaluate(()=>window.sheet.engine.getCellStore().get(0,0)?.metadata?.link?.url)).toBe('x');
});

const largeSheet=()=>({
  columns:[{id:'a',title:'A'}],
  rows:[{id:'first',cells:['2']},...Array.from({length:1000},(_,i)=>({id:'extra'+i,cells:['1']}))],
});

test('retry waits for the stored source of a reloading cell before reserving undo',async({page})=>{
  await enter(page,'9');
  await reject(page,0);
  const result=await page.evaluate(async snapshot=>{
    const id=window.ids[0];
    window.sheet.applySnapshot(snapshot);
    const loading=window.sheet.isLoading;
    const attempt=window.sheet.retryCommand(id);
    await Promise.resolve();
    window.deliveries![1]?.reject(new Error('Refused'));
    return {loading,accepted:await attempt,commands:window.commands,pending:window.sheet.pendingCommands.has(id)};
  },largeSheet());
  expect(result).toEqual({loading:true,accepted:false,commands:[edit('9')],pending:true});
  await page.waitForFunction(()=>!window.sheet.isLoading);
  expect(await top(page)).toBe('2');
  const retry=page.evaluate(()=>window.sheet.retryCommand(window.ids[0]));
  await expect.poll(()=>page.evaluate(()=>window.commands.length)).toBe(2);
  await accept(page,1);
  expect(await retry).toBe(true);
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(edit('2'));
  await accept(page,2);
});

test('retry keeps the same view payload when the host only reordered object keys', async ({page})=>{
  const view={decorators:[{...first,link:{url:'x'}}]};
  await show(page,'2','1',view);
  await page.evaluate(()=>window.sheet.engine.sortBy([{col:0,direction:'asc'}]));
  await reject(page,0);
  await show(page,'2','1',{decorators:[{columnId:'a',link:{url:'x'},rowId:'first'}]});
  const answer=await page.evaluate(async()=>{
    window.deliveries=undefined;
    const retried=await window.sheet.retryCommand(window.ids[0]);
    return {retried,sameId:window.ids[1]===window.ids[0],commands:window.commands};
  });
  const original={type:'setView',view:{...view,...ascending}};
  expect(answer).toEqual({retried:true,sameId:true,commands:[original,original]});
});

for(const change of ['confirmed','rejected'] as const)test(`progressive loading reflects a ${change} column width`,async({page})=>{
  if(change==='rejected'){
    const point=await page.evaluate(()=>{
      const grid=window.sheet.engine, box=grid.getScrollContainer()!.getBoundingClientRect();
      const rect=grid.getLayoutEngine()!.getCellRect(0,0);
      return {x:box.x+rect.x+rect.width,y:box.y+rect.y/2};
    });
    await page.mouse.move(point.x,point.y);
    await page.mouse.down();
    await page.mouse.move(point.x+32,point.y,{steps:4});
    await page.mouse.up();
    expect(await page.evaluate(()=>window.commands)).toEqual([{type:'setView',view:{widths:[{columnId:'a',pixels:160}]}}]);
  }
  const loading=await page.evaluate(({snapshot,change})=>{
    window.sheet.applySnapshot(snapshot);
    if(change==='confirmed') window.sheet.applySnapshot({...snapshot,view:{widths:[{columnId:'a',pixels:210}]}});
    else window.deliveries![0].reject(new Error('Refused'));
    return window.sheet.isLoading;
  },{snapshot:largeSheet(),change});
  expect(loading).toBe(true);
  if(change==='rejected') expect(await page.evaluate(()=>window.sheet.discardCommand(window.ids[0]))).toBe(true);
  await page.waitForFunction(()=>!window.sheet.isLoading);
  expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(change==='confirmed'?210:128);
});

test('flush waits for the queued filter when the sort is accepted during progressive loading', async ({ page }) => {
  await page.evaluate(snapshot => {
    window.sheet.applySnapshot(snapshot);
    const grid = window.sheet.engine;
    grid.sortBy([{ col: 0, direction: 'asc' }]);
    grid.setColumnFilter(1, [{ col: 1, operator: 'contains', value: 'x' }]);
  }, twoColumns);
  expect(await page.evaluate(() => window.commands)).toEqual([{ type: 'setView', view: ascending }]);
  const loading = await page.evaluate(snapshot => {
    for (let n = 3; n <= 1001; n++) snapshot.rows.push({ id: 'r' + n, cells: [String(n), 'y'] });
    window.sheet.applySnapshot(snapshot);
    const duringLoad = window.sheet.isLoading;
    window.deliveries![0].accept();
    return duringLoad;
  }, { ...twoColumns, view: ascending });
  expect(loading).toBe(true);
  await page.waitForFunction(() => !window.sheet.isLoading);
  const result = await page.evaluate(async () => {
    let filterAccepted = false;
    const flushed = window.sheet.flush().then(() => filterAccepted);
    await new Promise(requestAnimationFrame);
    const filter = window.deliveries![1];
    filterAccepted = !!filter;
    filter?.accept();
    return { waited: await flushed, commands: window.commands };
  });
  expect(result).toEqual({
    waited: true,
    commands: [
      { type: 'setView', view: ascending },
      { type: 'setView', view: { ...ascending, filter: { columnId: 'b', text: 'x' } } },
    ],
  });
  expect(await visibleA(page)).toEqual(['2']);
});

test('retry refuses a stale full view when another author added a link after sort rejection', async ({ page }) => {
  await page.evaluate(() => window.sheet.engine.sortBy([{ col: 0, direction: 'asc' }]));
  await reject(page, 0);
  await show(page, '2', '1', { decorators: [{ ...first, link: { url: 'x' } }] });
  const result = await page.evaluate(async () => {
    const id = window.ids[0];
    // Let an unexpected retry complete so the test reports its actual payload.
    window.deliveries = undefined;
    const retried = await window.sheet.retryCommand(id);
    const discarded = window.sheet.discardCommand(id);
    return { retried, discarded, commands: window.commands };
  });
  expect(result).toEqual({
    retried: false,
    discarded: true,
    commands: [{ type: 'setView', view: ascending }],
  });
  expect(await visibleA(page)).toEqual(['2', '1']);
  const position = await page.evaluate(() => {
    const { x, y, width } = window.sheet.engine.getLayoutEngine()!.getCellRect(0, 0);
    return { x: x + width - 9, y: y + 8 };
  });
  await page.getByRole('grid').click({ position });
  expect(await page.evaluate(() => window.openedLink)).toBe('x');
});

test('a filter entered during a pending sort never delivers the rejected sort to the host', async ({ page }) => {
  await page.evaluate(() => window.sheet.engine.sortBy([{ col: 0, direction: 'asc' }]));
  await page.evaluate(() => window.sheet.engine.setColumnFilter(0, [
    { col: 0, operator: 'contains', value: '1' },
  ]));
  expect(await page.evaluate(() => window.sheet.engine.getDataView().visibleRowCount)).toBe(1);
  expect.soft(await page.evaluate(() => window.commands)).toEqual([{ type: 'setView', view: ascending }]);
  await rejectAndDiscard(page);
  await expect.poll(() => page.evaluate(() => window.commands.length)).toBe(2);
  await accept(page, 1);
  await page.evaluate(() => window.sheet.engine.clearFilters());
  expect(await page.evaluate(() => window.commands)).toEqual([
    { type: 'setView', view: ascending },
    { type: 'setView', view: filter('1') },
    { type: 'setView', view: { filters: [] } },
  ]);
  expect(await top(page)).toBe('2');
});

test('a queued filter on B keeps only B after rejection of the filter on A', async ({ page }) => {
  await page.evaluate(snapshot => {
    window.sheet.applySnapshot(snapshot);
    const grid = window.sheet.engine;
    grid.setColumnFilter(0, [{ col: 0, operator: 'contains', value: '1' }]);
    grid.setColumnFilter(1, [{ col: 1, operator: 'contains', value: 'x' }]);
  }, twoColumns);
  await rejectAndDiscard(page);
  await expect.poll(() => page.evaluate(() => window.commands.length)).toBe(2);
  expect(await page.evaluate(() => {
    const grid = window.sheet.engine;
    return {
      commands: window.commands,
      count: grid.getDataView().visibleRowCount,
      firstRow: [grid.getCell(0, 0)?.value, grid.getCell(0, 1)?.value],
    };
  })).toEqual({
    commands: [
      { type: 'setView', view: filter('1') },
      { type: 'setView', view: { filter: { columnId: 'b', text: 'x' } } },
    ],
    count: 1,
    firstRow: [2, 'x'],
  });
});

test('adding B as a second sort key does not resubmit a rejected primary key A', async ({ page }) => {
  await page.evaluate(snapshot => {
    window.sheet.applySnapshot(snapshot);
    const grid = window.sheet.engine;
    grid.sortBy([{ col: 0, direction: 'asc' }]);
    grid.sortBy([{ col: 0, direction: 'asc' }, { col: 1, direction: 'desc' }]);
  }, twoColumns);
  await rejectAndDiscard(page);
  await expect.poll(() => page.evaluate(() => window.commands.length)).toBe(2);
  expect(await page.evaluate(() => ({
    commands: window.commands,
    keys: window.sheet.engine.getSortColumns(),
  }))).toEqual({
    commands: [
      { type: 'setView', view: ascending },
      { type: 'setView', view: { sort: [{ columnId: 'b', direction: 'desc' }] } },
    ],
    keys: [{ col: 1, direction: 'desc' }],
  });
});

test('revoking edit rights removes an unsent filter and leaves the next sort independent', async ({ page }) => {
  await page.evaluate(snapshot => {
    window.sheet.applySnapshot(snapshot);
    const grid = window.sheet.engine;
    grid.sortBy([{ col: 0, direction: 'asc' }]);
    grid.setColumnFilter(1, [{ col: 1, operator: 'contains', value: 'x' }]);
  }, twoColumns);
  await page.evaluate(() => window.sheet.setEditable(false));
  await rejectAndDiscard(page);
  const restored = await page.evaluate(snapshot => {
    const sheet = window.sheet;
    sheet.setEditable(true);
    sheet.applySnapshot(snapshot);
    return {
      pending: sheet.pendingCommands.size,
      count: sheet.engine.getDataView().visibleRowCount,
      sort: sheet.engine.getSortColumns(),
    };
  }, twoColumns);
  expect.soft(restored).toEqual({ pending: 0, count: 2, sort: [] });
  await page.evaluate(() => window.sheet.engine.sortBy([{ col: 0, direction: 'desc' }]));
  expect(await page.evaluate(() => window.commands)).toEqual([
    { type: 'setView', view: ascending },
    { type: 'setView', view: { sort: [{ columnId: 'a', direction: 'desc' }] } },
  ]);
});

for (const setting of ['sort', 'filter'] as const) {
  test(`a pending ${setting} cannot mask an invalid host setting or let new data through`, async ({ page }) => {
    await page.evaluate(snapshot => window.sheet.applySnapshot(snapshot), twoColumns);
    const view = setting === 'sort'
      ? { sort: [{ columnId: 'a', direction: 'bad' }] }
      : { filters: [{ columnId: 'a', operator: 'bad', value: '1' }] };
    const invalid = { ...structuredClone(twoColumns), view: view as unknown as SpreadsheetViewSettings };
    invalid.rows[0].cells[0] = '8';
    const apply = () => page.evaluate(snapshot => {
      let rejected = false;
      try {
        window.sheet.applyProjection({ snapshot });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        rejected = true;
      }
      return { rejected, source: window.sheet.engine.getCellStore().get(0, 0)?.value };
    }, invalid);
    expect(await apply()).toEqual({ rejected: true, source: 2 });
    await page.evaluate(setting => {
      const grid = window.sheet.engine;
      if (setting === 'sort') grid.sortBy([{ col: 0, direction: 'asc' }]);
      else grid.setColumnFilter(0, [{ col: 0, operator: 'contains', value: '1' }]);
    }, setting);
    expect(await page.evaluate(() => window.commands)).toEqual([
      { type: 'setView', view: setting === 'sort' ? ascending : filter('1') },
    ]);
    expect(await apply()).toEqual({ rejected: true, source: 2 });
  });
}

test('confirming an edit that fails the current filter removes its row and reports the new selection', async ({ page }) => {
  await show(page, 'yes', 'yes', filter('yes'));
  await page.evaluate(address => window.sheet.selectCell(address), first);
  expect(await page.evaluate(() => window.selected)).toEqual(first);
  await enter(page, 'no');
  expect(await page.evaluate(() => window.commands)).toEqual([edit('no')]);
  await accept(page, 0);
  await show(page, 'no', 'yes', filter('yes'));
  expect(await page.evaluate(() => ({
    count: window.sheet.engine.getDataView().visibleRowCount,
    top: window.sheet.engine.getCell(0, 0)?.value,
    selected: window.selected,
  }))).toEqual({ count: 1, top: 'yes', selected: { rowId: 'second', columnId: 'a' } });
});

test('a data update during sorting leaves the confirmed order applied to the new values', async ({ page }) => {
  await page.evaluate(() => window.sheet.engine.sortBy([{ col: 0, direction: 'asc' }]));
  expect(await top(page)).toBe('1');
  await show(page, '3');
  await show(page, '3', '1', ascending);
  await accept(page, 0);
  expect(await page.evaluate(() => ({
    commands: window.commands,
    sort: window.sheet.engine.getSortColumns(),
    values: [0, 1].map(row => window.sheet.engine.getCell(row, 0)?.value),
  }))).toEqual({
    commands: [{ type: 'setView', view: ascending }],
    sort: [{ col: 0, direction: 'asc' }],
    values: [1, 3],
  });
});

test('dependent undo waits for acceptance and stops after a refused move', async ({page}) => {
  await enter(page,'9');
  await accept(page,0);
  await show(page,'9');
  await enter(page,'7');
  await accept(page,1);
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await grid.press('Control+z');
  await rejectAndDiscard(page,2);
  expect(await page.evaluate(()=>window.commands)).toEqual(['9','7','9'].map(edit));
  await expectSource(page,'7');
  await grid.press('Control+z');
  await grid.press('Control+z');
  await accept(page,3);
  expect(await page.evaluate(()=>window.commands)).toEqual(['9','7','9','9','2'].map(edit));
  await accept(page,4);
  await show(page,'2');
  await grid.press('Control+y');
  await grid.press('Control+y');
  await accept(page,5);
  await accept(page,6);
  expect(await page.evaluate(()=>window.commands.slice(-2))).toEqual(['9','7'].map(edit));
  await show(page,'7');
  await expectSource(page,'7');
});

async function beginWidth(page:Page, from:number) {
  const { x, y, width } = await page.evaluate(() => {
    const engine = window.sheet.engine;
    const box = engine.getScrollContainer()!.getBoundingClientRect();
    const rect = engine.getLayoutEngine()!.getCellRect(0, 0);
    return { x: box.left + rect.x + rect.width, y: box.top + rect.y / 2, width: rect.width };
  });
  expect(width).toBe(from);
  await page.mouse.move(x, y);
  await page.mouse.down();
  return {x,y};
}

async function dragWidth(page:Page, from:number, to:number) {
  const {x,y}=await beginWidth(page,from);
  await page.mouse.move(x + to - from, y, { steps: 4 });
  await page.mouse.up();
}

async function resize(page:Page) {
  await dragWidth(page,128,160);
  expect(await page.evaluate(() => window.commands)).toEqual([
    { type: 'setView', view: { widths: [{ columnId: 'a', pixels: 160 }] } },
  ]);
  await accept(page, 0);
}

test('a refused resize undo restores the accepted width and can be retried', async ({page}) => {
  await resize(page);
  await show(page,'2','1',{widths:[{columnId:'a',pixels:160}]});
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await reject(page,1);
  expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(160);
  const retry=page.evaluate(()=>window.sheet.retryCommand(window.ids[1]));
  await expect.poll(()=>page.evaluate(()=>window.ids.length)).toBe(3);
  expect(await page.evaluate(()=>window.ids[1]===window.ids[2])).toBe(true);
  await accept(page,2);
  expect(await retry).toBe(true);
  await show(page,'2','1',{widths:[{columnId:'a',pixels:128}]});
  await grid.press('Control+y');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{widths:[{columnId:'a',pixels:160}]}});
  await accept(page,3);
});

test('queued resize gestures skip a refused width when undoing the accepted one', async ({page}) => {
  await dragWidth(page,128,160);
  await dragWidth(page,160,190);
  await rejectAndDiscard(page);
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{widths:[{columnId:'a',pixels:190}]}});
  await accept(page,1);
  await show(page,'2','1',{widths:[{columnId:'a',pixels:190}]});
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{widths:[{columnId:'a',pixels:128}]}});
  await accept(page,2);
});

const widthView = (pixels:number)=>({widths:[{columnId:'a',pixels}]});

for (const outcome of ['accept','reject undo','retry'] as const) {
  test(`newer width survives ${outcome} and a subsequent filter`, async ({page})=>{
    await dragWidth(page,128,160);
    const undoing = outcome==='reject undo';
    if (undoing) {
      await accept(page,0);
      await show(page,'2','1',widthView(160));
      await page.getByRole('grid').press('Control+z');
    }
    if (outcome==='retry') await reject(page,0);
    await show(page,'2','1',widthView(210));
    if (outcome==='accept') await accept(page,0);
    if (undoing) await rejectAndDiscard(page,1);
    if (outcome==='retry') {
      expect(await page.evaluate(async()=>{
        window.deliveries=undefined;
        const id=window.ids[0];
        return [await window.sheet.retryCommand(id),window.sheet.discardCommand(id)];
      })).toEqual([false,true]);
    }
    await page.getByRole('grid').press('Control+z');
    expect(await page.evaluate(()=>window.commands.length)).toBe(undoing?2:1);
    expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(210);
    await page.evaluate(()=>window.sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'2'}]));
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{...widthView(210),...filter('2')}});
    if (outcome!=='retry') await accept(page,undoing?2:1);
    await expectExportedWidth(page,210);
  });
}

test('rebuilding the grid invalidates a refused resize undo', async ({page})=>{
  await resize(page);
  await show(page,'2','1',widthView(160));
  await page.getByRole('grid').press('Control+z');
  await reject(page,1);
  const retry=await page.evaluate(async view=>{
    window.sheet.applySnapshot({columns:[{id:'a',title:'Renamed'}],rows:[{id:'first',cells:['2']},{id:'second',cells:['1']}],view});
    window.deliveries=undefined;
    return window.sheet.retryCommand(window.ids[1]);
  },widthView(160));
  expect(retry).toBe(false);
  expect(await page.evaluate(()=>window.commands.length)).toBe(2);
});

test('removing earlier width history keeps a refused undo below the later accepted edit',async({page})=>{
  await resize(page);
  await show(page,'2','1',widthView(160));
  await enter(page,'9');
  await accept(page,1);
  await show(page,'9','1',widthView(160));
  await page.getByRole('grid').press('Control+z');
  await show(page,'9','1',widthView(210));
  await enter(page,'5',second);
  await rejectAndDiscard(page,2);
  await accept(page,3);
  await show(page,'9','5',widthView(210));
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(write(second,'1'));
  await accept(page,4);
});

test('deferred width undo keeps the preceding queued filter after both are accepted',async({page})=>{
  await dragWidth(page,128,160);
  await page.evaluate(()=>window.sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'2'}]));
  await page.getByRole('grid').press('Control+z');
  await accept(page,0);
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{...widthView(160),...filter('2')}});
  await accept(page,1);
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{...widthView(128),...filter('2')}});
  await accept(page,2);
  expect(await visibleA(page)).toEqual(['2']);
});

for(const gesture of ['undo','drag'] as const) test(`newer width replaces history hidden by queued ${gesture}`,async({page})=>{
  await resize(page);
  await show(page,'2','1',widthView(160));
  await page.evaluate(()=>window.sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'2'}]));
  const grid=page.getByRole('grid');
  if (gesture==='undo') await grid.press('Control+z');
  else await dragWidth(page,160,190);
  const peer={...widthView(210),...filter('2')};
  await show(page,'2','1',peer);
  await accept(page,1);
  if (gesture==='drag') {
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{...widthView(190),...filter('2')}});
    await accept(page,2);
    await grid.press('Control+z');
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:peer});
    await accept(page,3);
  }
  await grid.press('Control+z');
  expect(await page.evaluate(()=>window.commands.length)).toBe(gesture==='undo'?2:4);
  expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(210);
});

test('retry of an older refused undo respects the newer pending move',async({page})=>{
  const grid=page.getByRole('grid');
  await enter(page,'9');
  await accept(page,0);
  await show(page,'9');
  await grid.press('Control+z');
  await reject(page,1);
  await enter(page,'7');
  await accept(page,2);
  await show(page,'7');
  await grid.press('Control+z');
  const blocked=page.evaluate(()=>window.sheet.retryCommand(window.ids[1]));
  expect(await page.evaluate(()=>{
    const manager=window.sheet.engine.getCommandManager();
    return [manager.undoCount,manager.redoCount,window.sheet.pendingCommands.has(window.ids[1])];
  })).toEqual([1,1,true]);
  expect(await blocked).toBe(false);
  await rejectAndDiscard(page,3);
  expect(await page.evaluate(()=>window.commands)).toEqual(['9','2','7','9'].map(edit));
  expect(await page.evaluate(()=>window.sheet.retryCommand(window.ids[1]))).toBe(false);
  await grid.press('Control+z');
  await accept(page,4);
  await show(page,'9');
  const retry=page.evaluate(()=>window.sheet.retryCommand(window.ids[1]));
  await expect.poll(()=>page.evaluate(()=>window.commands.length)).toBe(6);
  expect(await page.evaluate(()=>window.ids[5]===window.ids[1])).toBe(true);
  await accept(page,5);
  expect(await retry).toBe(true);
  await show(page,'2');
  await grid.press('Control+y');
  await accept(page,6);
  await grid.press('Control+y');
  await accept(page,7);
  expect(await page.evaluate(()=>window.commands.slice(-2))).toEqual(['9','7'].map(edit));
});

test('a refused resize cannot hide an outstanding cell undo from a second undo',async({page})=>{
  await enter(page,'9');
  await accept(page,0);
  await show(page,'9');
  await enter(page,'7');
  await accept(page,1);
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await dragWidth(page,128,160);
  await rejectAndDiscard(page,3);
  await grid.press('Control+z');
  await rejectAndDiscard(page,2);
  expect(await page.evaluate(()=>window.commands.slice(4))).toEqual([]);
  await expectSource(page,'7');
  await grid.press('Control+z');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(edit('9'));
  await accept(page,4);
  await show(page,'9');
  await grid.press('Control+y');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(edit('7'));
  await accept(page,5);
});

for (const timing of ['before','after'] as const) test(`a refused drag preserves redo accepted ${timing} the drag`,async({page})=>{
  await enter(page,'7');
  await accept(page,0);
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  if (timing==='before') await accept(page,1);
  await dragWidth(page,128,160);
  if (timing==='after') await accept(page,1);
  await rejectAndDiscard(page,2);
  await show(page,'2');
  await grid.press('Control+y');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(edit('7'));
  await accept(page,3);
  await expectSource(page,'7');
});

test('accepting a new drag retires redo but cannot unblock the outstanding undo',async({page})=>{
  await enter(page,'9');
  await accept(page,0);
  await show(page,'9');
  await enter(page,'7');
  await accept(page,1);
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await dragWidth(page,128,160);
  await accept(page,3);
  await show(page,'7','1',widthView(210));
  await grid.press('Control+z');
  await rejectAndDiscard(page,2);
  expect(await page.evaluate(()=>window.commands.slice(4))).toEqual([]);
  await expectSource(page,'7');
});

test('an accepted drag can be undone after the preceding undo leaves the redo stack',async({page})=>{
  await enter(page,'7');
  await accept(page,0);
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await dragWidth(page,128,160);
  await accept(page,2);
  await grid.press('Control+z');
  await accept(page,1);
  expect(await page.evaluate(()=>window.commands.slice(3))).toEqual([{type:'setView',view:widthView(128)}]);
  await accept(page,3);
  await grid.press('Control+y');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:widthView(160)});
  await accept(page,4);
  expect(await page.evaluate(()=>window.sheet.engine.getCommandManager().canRedo())).toBe(false);
});

for (const cause of ['another accepted edit','grid replacement'] as const) test(`retired redo cannot retry as a new edit after ${cause}`,async({page})=>{
  await enter(page,'7');
  await accept(page,0);
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await accept(page,1);
  await show(page,'2');
  await grid.press('Control+y');
  if (cause==='another accepted edit') {
    await dragWidth(page,128,160);
    await accept(page,3);
  } else {
    await page.evaluate(()=>window.sheet.applySnapshot({columns:[{id:'a',title:'New'}],rows:[{id:'first',cells:['2']},{id:'second',cells:['1']}]}));
  }
  await reject(page,2);
  await show(page,'11','1',widthView(160));
  expect(await page.evaluate(async()=>{
    window.deliveries=undefined;
    const id=window.ids[2];
    return {accepted:await window.sheet.retryCommand(id),discarded:window.sheet.discardCommand(id)};
  })).toEqual({accepted:false,discarded:true});
  await expectSource(page,'11');
});

async function discardDuringNotification(page:Page, kind:'setCells'|'setView') {
  await page.evaluate(kind=>{
    const Grid=window.sheet.constructor as typeof import('../../packages/plugins/src/index').HostedSpreadsheet;
    window.sheet.destroy();
    window.sheet=new Grid(document.querySelector('main')!,{
      editable:true,
      snapshot:{columns:[{id:'a',title:'A'}],rows:[{id:'first',cells:['2']},{id:'second',cells:['1']}]},
      onPending(command,id) {
        if (command.type===kind && !window.sheet.discardCommand(id)) throw new Error('Unsent discard failed');
      },
      onCommand(command){window.commands.push(command);}
    });
  },kind);
}

test('discarding the formula in onPending restores the source and workbook',async({page})=>{
  await discardDuringNotification(page,'setCells');
  await enter(page,'=4+5');
  await page.evaluate(()=>window.sheet.flush());
  expect(await page.evaluate(()=>window.commands)).toEqual([]);
  await expectSource(page,'2');
  const exported=await page.evaluate(async()=>{
    await window.sheet.importExcel(await window.sheet.exportExcel());
    return window.commands.at(-1);
  });
  expect(exported).toMatchObject({type:'replaceTable',snapshot:{rows:[{cells:['2']},{cells:['1']}]}});
});

test('discarding a drag in onPending leaves confirmed redo available',async({page})=>{
  await discardDuringNotification(page,'setView');
  await enter(page,'7');
  await page.evaluate(()=>window.sheet.flush());
  await show(page,'7');
  const grid=page.getByRole('grid');
  await grid.press('Control+z');
  await page.evaluate(()=>window.sheet.flush());
  await show(page,'2');
  await dragWidth(page,128,160);
  await page.evaluate(()=>window.sheet.flush());
  expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(128);
  await grid.press('Control+y');
  await page.evaluate(()=>window.sheet.flush());
  expect(await page.evaluate(()=>window.commands)).toEqual(['7','2','7'].map(edit));
  await expectSource(page,'7');
});

for(const axis of ['column','row'] as const) test(`inline draft follows ${axis} geometry before and after acceptance`,async({page})=>{
  const row=axis==='row'?1:0;
  const target={rowId:row?'second':'first',columnId:'b'};
  await page.evaluate(({state,target})=>{
    window.sheet.applySnapshot(state);
    window.sheet.editCell(target,'Draft');
    document.querySelector('textarea')!.setSelectionRange(1,4);
  },{state:twoColumns,target});
  const field=page.locator('textarea');
  const alignment=async()=>{
    const result=await page.evaluate(row=>{
      const engine=window.sheet.engine, box=engine.getScrollContainer()!.getBoundingClientRect();
      const cell=engine.getLayoutEngine()!.getCellRect(row,1);
      const input=document.querySelector('textarea')!, rect=input.getBoundingClientRect();
      return {field:[rect.x,rect.y,rect.width,rect.height],
        cell:[box.x+cell.x,box.y+cell.y,cell.width,cell.height],selection:[input.selectionStart,input.selectionEnd]};
    },row);
    expect(result.field).toEqual(result.cell);
    expect(result.selection).toEqual([1,4]);
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('Draft');
  };
  await alignment();
  for(const index of [0,1]){
    const {x,y}=await page.evaluate(({axis,index})=>{
      const engine=window.sheet.engine, box=engine.getScrollContainer()!.getBoundingClientRect();
      const r=engine.getLayoutEngine()!.getCellRect(index,index);
      return axis==='column'?{x:box.x+r.x+r.width,y:box.y+12}:{x:box.x+12,y:box.y+r.y+r.height};
    },{axis,index});
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+(axis==='column'?(index?52:172):0),y+(axis==='row'?50:0),{steps:4});
    await alignment();
    await page.mouse.up();
    if(axis==='column'){
      await accept(page,index);
      await page.evaluate(snapshot=>window.sheet.applySnapshot(snapshot),{...twoColumns,view:{widths:[
        {columnId:'a',pixels:300},...(index?[{columnId:'b',pixels:180}]:[])]}});
    }
    await alignment();
  }
  await page.locator('main').screenshot({path:test.info().outputPath('resize-'+axis+'.png')});
  await page.keyboard.type('X');
  await field.press('Enter');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual(write(target,'DXt'));
  await accept(page,axis==='row'?0:2);
});

for (const cause of ['rejected','external'] as const) for(const moved of [false,true]) {
  test(`obsolete drag cannot replace the ${cause} width, moved=${moved}`,async({page})=>{
    await dragWidth(page,128,160);
    if(cause==='external'){
      await accept(page,0);
      await show(page,'2','1',widthView(160));
    }
    const start=await beginWidth(page,160);
    if(moved)await page.mouse.move(start.x+50,start.y,{steps:3});
    const pixels=cause==='rejected'?128:210;
    if(cause==='rejected')await rejectAndDiscard(page);
    else await show(page,'2','1',widthView(210));
    if(moved)await page.mouse.move(start.x+63,start.y);
    await page.mouse.up();
    expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(pixels);
    expect(await page.evaluate(()=>window.commands.length)).toBe(1);
    await page.getByRole('grid').press('Control+z');
    expect(await page.evaluate(()=>window.commands.length)).toBe(1);
    await page.evaluate(()=>window.sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'2'}]));
    const view=cause==='rejected'?filter('2'):{...widthView(210),...filter('2')};
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view});
    await accept(page,1);
    await expectExportedWidth(page,pixels);
  });
}

test('a width update in B preserves the ongoing drag in A and both settings on release',async({page})=>{
  await page.evaluate(snapshot=>window.sheet.applySnapshot(snapshot),twoColumns);
  const {x,y}=await beginWidth(page,128);
  await page.mouse.move(x+32,y);
  const peer={columnId:'b',pixels:210};
  await page.evaluate(snapshot=>window.sheet.applySnapshot(snapshot),{...twoColumns,view:{widths:[peer]}});
  await page.mouse.up();
  expect(await page.evaluate(()=>window.commands)).toEqual([
    {type:'setView',view:{widths:[peer,{columnId:'a',pixels:160}]}},
  ]);
  await accept(page,0);
  expect(await page.evaluate(()=>[0,1].map(col=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(col)))).toEqual([160,210]);
});

test('undo during an active drag owns the width after release and can be redone',async({page})=>{
  await resize(page);
  await show(page,'2','1',widthView(160));
  const {x,y}=await beginWidth(page,160);
  await page.mouse.move(x+32,y);
  await page.evaluate(()=>{window.sheet.engine.getCommandManager().undo();});
  await accept(page,1);
  await page.mouse.up();
  expect(await page.evaluate(()=>window.commands)).toEqual([160,128].map(pixels=>({type:'setView',view:widthView(pixels)})));
  expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(128);
  await page.getByRole('grid').press('Control+y');
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:widthView(160)});
  await accept(page,2);
});

for(const response of ['accept','reject'] as const) test(`obsolete drag during delayed ${response} cannot overwrite the confirmed width`,async({page})=>{
  await dragWidth(page,128,160);
  const {x,y}=await beginWidth(page,160);
  await page.mouse.move(x+50,y);
  await show(page,'2','1',widthView(210));
  await page.mouse.move(x+63,y);
  await page.mouse.up();
  if(response==='accept')await accept(page,0);
  else await rejectAndDiscard(page);
  await page.getByRole('grid').press('Control+z');
  expect(await page.evaluate(()=>window.commands)).toEqual([{type:'setView',view:widthView(160)}]);
  expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(210);
  await page.evaluate(()=>window.sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'2'}]));
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:{...widthView(210),...filter('2')}});
  await accept(page,1);
  await expectExportedWidth(page,210);
});

for(const incoming of ['same object','replacement','acknowledgement'] as const) {
  test(`confirmed width basis before a delayed response: ${incoming}`,async({page})=>{
    const snapshot=await page.evaluateHandle(()=>{
      const previous={columns:[{id:'a',title:'A'}],rows:[{id:'first',cells:['2']},{id:'second',cells:['1']}],
        view:{widths:[{columnId:'a',pixels:128}]}};
      window.sheet.applySnapshot(previous);
      return previous;
    });
    await dragWidth(page,128,160);
    await accept(page,0);
    await dragWidth(page,160,190);
    const {x,y}=await beginWidth(page,190);
    await page.mouse.move(x+50,y);
    await page.evaluate(()=>window.sheet.setPresence([]));
    const echoed=incoming==='acknowledgement';
    if(incoming==='same object')await page.evaluate(previous=>window.sheet.applySnapshot(previous),snapshot);
    else await show(page,'2','1',widthView(echoed?160:128));
    await page.mouse.move(x+63,y);
    await page.mouse.up();
    await accept(page,1);
    const changes=echoed?[160,190,253]:[160,190];
    expect(await page.evaluate(()=>window.commands)).toEqual(changes.map(pixels=>({type:'setView',view:widthView(pixels)})));
    if(echoed)await accept(page,2);
    expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(echoed?253:128);
    await expectExportedWidth(page,echoed?253:128);
  });
}

test('width history reaches the writer, filters and exported workbook', async ({page}) => {
  await resize(page);
  const width=widthView;
  await show(page,'2','1',width(160));
  const grid=page.getByRole('grid');
  for(const [index,pixels] of [128,160,128].entries()){
    await grid.press(pixels===128?'Control+z':'Control+y');
    expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view:width(pixels)});
    await accept(page,index+1);
    await show(page,'2','1',width(pixels));
    expect(await page.evaluate(()=>window.sheet.engine.getLayoutEngine()!.getColumnWidth(0))).toBe(pixels);
  }
  await page.evaluate(()=>window.sheet.engine.setColumnFilter(0,[{col:0,operator:'contains',value:'2'}]));
  const view={...width(128),...filter('2')};
  expect(await page.evaluate(()=>window.commands.at(-1))).toEqual({type:'setView',view});
  await accept(page,4);
  await show(page,'2','1',view);
  await page.locator('main').screenshot({path:test.info().outputPath('undo-width.png')});
  await expectExportedWidth(page,128);
});

async function expectExportedWidth(page: Page, pixels:number) {
  const exported=await page.evaluate(async()=>{
    window.deliveries=undefined;
    await window.sheet.importExcel(await window.sheet.exportExcel());
    return window.commands.at(-1);
  });
  expect(exported).toMatchObject({type:'replaceTable',snapshot:{view:{widths:[{pixels}]}}});
}

test('a confirmed snapshot without widths restores the default and removes obsolete resize history', async ({ page }) => {
  await resize(page);
  await show(page);
  expect(await page.evaluate(() => ({
    width: window.sheet.engine.getLayoutEngine()!.getColumnWidth(0),
    canUndo: window.sheet.engine.getCommandManager().canUndo(),
  }))).toEqual({ width: 128, canUndo: false });
});
