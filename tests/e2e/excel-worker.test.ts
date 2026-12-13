import { expect, test, type Page } from '@playwright/test';
import * as XLSX from '../../packages/plugins/excel/vendor/xlsx.mjs';
import type { SpreadsheetEngine } from '../../packages/core/src/index';
import { openGrid } from './fixtures/open-hosted-grid';

declare global {
  interface Window {
    importing: SpreadsheetEngine;
    finishImport: () => Promise<void>;
  }
}

async function openExcel(page: Page, rowCount = 2) {
  await openGrid(page);
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['A','B','C'],[9,2,0],[3,6,0]]);
  sheet.B2.f = 'A2*2';
  XLSX.utils.book_append_sheet(book, sheet, 'Data');
  const bytes = Array.from(new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })));
  await page.evaluate(async rowCount => {
    window.sheet.destroy();
    const { SpreadsheetEngine }: typeof import('../../packages/core/src/index') =
      await import(new URL('/core.js', location.href).href);
    const { ExcelPlugin }: typeof import('../../packages/plugins/src/index') =
      await import(new URL('/index.js', location.href).href);
    const engine = window.importing = new SpreadsheetEngine({
      columns: ['A','B','C'].map(key => ({ key, title: key, width: 128 })), rowCount, editable: true,
    });
    engine.mount(document.querySelector('main')!);
    engine.installPlugin(new ExcelPlugin());
  }, rowCount);
  return bytes;
}

async function dragFirstCell(page: Page) {
  const box = (await page.locator('main').boundingBox())!;
  await page.mouse.click(box.x + 85, box.y + 47);
  await page.mouse.move(box.x + 178, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + 122, box.y + 74);
}

for (const mode of ['sort', 'filter', 'release during calculation', 'release after calculation', 'release after growth'] as const) {
  test(`Excel ${mode} does not accept edits against a temporary row order`, async ({ page }) => {
    const bytes = await openExcel(page, mode === 'release after growth' ? 1 : 2);
    const filling = mode.startsWith('release');
    if (filling) await dragFirstCell(page);
    await page.evaluate(async ({ bytes, mode }) => {
      const { FormulaPlugin }: typeof import('../../packages/plugins/src/index') =
        await import(new URL('/index.js', location.href).href);
      const engine = window.importing;
      const excel = engine.getPlugin('excel') as import('../../packages/plugins/src/index').ExcelPlugin;
      // Hold the worker's first nonempty calculation until a real gesture has occurred.
      const worker = {
        onmessage: (_: unknown) => {},
        postMessage({ id, cells }: { id: number; cells?: unknown[] }) {
          const results = cells?.length ? [{ row: 0, col: 1, formula: '=A1*2', value: 18 }] : [];
          const reply = () => this.onmessage({ data: { id, type: 'results', results } });
          if (results.length && !window.finishImport) {
            window.finishImport = async () => { reply(); await pending; };
          } else queueMicrotask(reply);
        },
        terminate() {},
      };
      engine.installPlugin(new FormulaPlugin({ worker: worker as unknown as Worker }));
      if (mode !== 'filter') engine.sortBy([{ col: 1, direction: 'asc' }]);
      else engine.setColumnFilter(1, [{ col: 1, operator: 'greaterThan', value: 5 }]);
      const pending = excel.importExcel(Uint8Array.from(bytes).buffer);
    }, { bytes, mode });
    await page.waitForFunction(() => !!window.finishImport);
    const box = (await page.locator('main').boundingBox())!;
    if (filling) {
      if (mode === 'release during calculation') await page.mouse.up();
    } else if (mode === 'sort') {
      await page.mouse.dblclick(box.x + 85, box.y + 47);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('42');
    } else {
      await page.mouse.click(box.x + 340, box.y + 47);
      await page.evaluate(() => {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', '42');
        document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true }));
      });
    }
    await page.evaluate(() => window.finishImport());
    if (filling && mode !== 'release during calculation') await page.mouse.up();
    if (!filling) await page.keyboard.press('Enter');
    const rows = await page.evaluate(() => {
      const grid = window.importing;
      return Array.from({ length: grid.getDataView().visibleRowCount }, (_, r) =>
        [0,1,2].map(c => grid.getCell(r,c)?.value));
    });
    expect(rows).toEqual(mode !== 'filter' ? [[3,6,0],[9,18,0]] : [[9,18,0],[3,6,0]]);
    if (filling) {
      expect(await page.evaluate(() => window.importing.getCommandManager().canUndo())).toBe(false);
      await dragFirstCell(page);
      await page.mouse.up();
      expect(await page.evaluate(() => window.importing.getCell(1,0)?.value)).toBe(3);
      return;
    }
    await page.getByRole('grid').dblclick({ position: { x: 85, y: 47 } });
    await expect(page.locator('textarea')).toHaveValue(mode === 'sort' ? '3' : '9');
  });
}

test('Excel keeps the fill source within the filtered rows after recalculation', async ({page}) => {
  await openExcel(page, 3);
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([['A','B'],[9,18],[3,6],[1,30]]);
  sheet.B4.f = 'A4*2';
  XLSX.utils.book_append_sheet(book, sheet, 'Data');
  const bytes = Array.from(new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' })));
  await page.evaluate(async () => {
    const { FormulaPlugin }: typeof import('../../packages/plugins/src/index') =
      await import(new URL('/index.js', location.href).href);
    const grid = window.importing;
    for (let r = 0; r < 3; r++) grid.getCellStore().set(r,1,{value:10});
    grid.installPlugin(new FormulaPlugin({syncOnly:true}));
    grid.setColumnFilter(1,[{col:1,operator:'greaterThan',value:5}]);
  });
  const box = (await page.locator('main').boundingBox())!;
  await page.mouse.click(box.x + 85, box.y + 103);
  expect(await page.evaluate(() => window.importing.getSelection().activeCell.row)).toBe(2);
  const selection = await page.evaluate(async bytes => {
    const grid = window.importing;
    const excel = grid.getPlugin('excel') as import('../../packages/plugins/src/index').ExcelPlugin;
    await excel.importExcel(Uint8Array.from(bytes).buffer);
    return grid.getSelection();
  }, bytes);
  await page.mouse.move(box.x + 178, box.y + 88);
  await page.mouse.down();
  await page.mouse.move(box.x + 115, box.y + 46);
  await page.mouse.up();
  expect(await page.evaluate(() => [0,1,2].map(r => window.importing.getCellStore().get(r,0)?.value))).toEqual([3,3,1]);
  expect(selection).toMatchObject({activeCell:{row:1},anchorCell:{row:1},ranges:[{startRow:1,endRow:1}]});
});

test('Excel reports the full sheet and accepts input only when there is a visible row', async ({page}) => {
  const bytes = await openExcel(page, 1);
  await page.evaluate(async bytes => {
    const { FormulaPlugin }: typeof import('../../packages/plugins/src/index') =
      await import(new URL('/index.js', location.href).href);
    const grid = window.importing;
    grid.installPlugin(new FormulaPlugin({syncOnly:true}));
    grid.setColumnFilter(1,[{col:1,operator:'greaterThan',value:20}]);
    const excel = grid.getPlugin('excel') as import('../../packages/plugins/src/index').ExcelPlugin;
    await excel.importExcel(Uint8Array.from(bytes).buffer);
  }, bytes);
  const grid = page.getByRole('grid');
  expect(await page.evaluate(() => window.importing.getDataView().visibleRowCount)).toBe(0);
  await grid.focus();
  await page.keyboard.type('42');
  await page.keyboard.press('Enter');
  await grid.press('F2');
  const state = await page.evaluate(() => {
    const grid = window.importing;
    return {
      total: grid.getScrollContainer()?.getAttribute('aria-rowcount'),
      editing: grid.isEditing,
      undo: grid.getCommandManager().canUndo(),
      rows: [...grid.getCellStore().entries()].map(({row}) => row).sort(),
    };
  });
  expect(state).toEqual({total:'2', editing:false, undo:false, rows:[0,0,0,1,1,1]});
  await page.evaluate(() => window.importing.setColumnFilter(1, []));
  await grid.press('F2');
  await expect(page.locator('textarea')).toHaveValue('9');
});

for (const hidden of [['B'], ['A','B','D'], ['A','B','C','D']]) {
  test(`Excel exports widths by header with hidden ${hidden.join(',')}`, async ({ page }) => {
    await openGrid(page);
    const files = await page.evaluate(async hidden => {
      window.sheet.destroy();
      const { SpreadsheetEngine }: typeof import('../../packages/core/src/index') =
        await import(new URL('/core.js', location.href).href);
      const { ExcelPlugin }: typeof import('../../packages/plugins/src/index') =
        await import(new URL('/index.js', location.href).href);
      const columns = ['A','B','C','D'].map((key,i) => ({
        key, title:key, width:[120,80,160,210][i], hidden:hidden.includes(key),
      }));
      const grid = new SpreadsheetEngine({ columns, rowCount:1 });
      const excel = new ExcelPlugin();
      grid.mount(document.querySelector('main')!);
      grid.installPlugin(excel);
      try {
        const store = grid.getCellStore();
        store.setValue(0,0,9);
        store.setValue(0,1,7);
        store.setValue(0,2,3);
        store.set(0,3,{ value:12, formula:'=A1+C1' });
        const write = async () => Array.from(new Uint8Array(await excel.exportExcel()));
        const initial = await write();
        const c = columns.filter(col=>!col.hidden).findIndex(col=>col.key==='C');
        if (c >= 0) grid.applyColumnWidths(new Map([[c,252]]));
        return [initial, await write()];
      } finally { grid.destroy(); }
    },hidden);
    for (const [index, bytes] of files.entries()) {
      const ws = XLSX.read(Uint8Array.from(bytes),{type:'array',cellStyles:true}).Sheets.Sheet1;
      expect(['A','B','C','D'].map(col=>ws[col+'1'].v)).toEqual(['A','B','C','D']);
      expect(['A','B','C','D'].map(col=>ws[col+'2'].v)).toEqual([9,7,3,12]);
      expect(ws.D2.f).toBe('A2+C2');
      const c = index===1 && !hidden.includes('C') ? 252 : 160;
      expect(ws['!cols']?.map(col=>col.wpx)).toEqual([120,80,c,210]);
    }
  });
}
