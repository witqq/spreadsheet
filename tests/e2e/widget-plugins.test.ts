import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';
import type { SpreadsheetEngine } from '../../packages/core/src/index';
import type { ConditionalFormattingPlugin } from '../../packages/plugins/src/index';
import { openGrid } from './fixtures/open-hosted-grid';

declare global {
  interface Window {
    Spreadsheet: typeof import('../../packages/widget/src/index');
    pluginGrid: SpreadsheetEngine;
  }
}

type Client = 'widget' | 'core' | 'hosted';

async function openExample(page: Page, client: Client, disputed: boolean) {
  await openGrid(page);
  if (client === 'widget') {
    await page.addScriptTag({
      path: join(import.meta.dirname, '../../packages/widget/dist/witqq-spreadsheet-widget.umd.cjs'),
    });
  }
  await page.evaluate(async ({ client, disputed }) => {
    const condition = { type: 'value', operator: 'greaterThan', value: 0 } as const;
    const style = disputed ? { textColor: '#bb0000' } : { bgColor: '#50b090' };
    const rule = { id: 'positive', priority: 0, condition, style };
    let engine: SpreadsheetEngine;
    if (client === 'hosted') {
      window.sheet.applySnapshot({
        columns: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }],
        rows: [{ id: 'first', cells: ['2', '=A1*2'] }, { id: 'reference', cells: ['', ''] }],
        calculation: {
          numericReferences: 'arithmetic',
          errors: [{ rowId: 'first', columnId: 'a', message: 'Disputed' }],
        },
        view: { conditionalFormatting: [{
          ...rule,
          range: { startRowId: 'first', endRowId: 'first', startColumnId: 'a', endColumnId: 'a' },
        }] },
      });
      engine = window.sheet.engine;
    } else {
      window.sheet.destroy();
      const { SpreadsheetEngine }: typeof import('../../packages/core/src/index') =
        await import(new URL('/core.js', location.href).href);
      const { ConditionalFormattingPlugin, FormulaPlugin, FormulaError, FormulaErrorType }:
        typeof import('../../packages/plugins/src/index') = await import(new URL('/index.js', location.href).href);
      const config = {
        columns: [{ key: 'a', title: 'A', width: 128 }, { key: 'b', title: 'B', width: 128 }],
        data: [{ a: 2, b: '=A1*2' }], rowCount: 3, editable: true,
      };
      const container = document.querySelector('main')!;
      if (client === 'widget') {
        engine = window.Spreadsheet.create(container, config);
      } else {
        engine = new SpreadsheetEngine(config);
        engine.mount(container);
      }
      const error = new FormulaError(FormulaErrorType.VALUE, 'Disputed');
      if (disputed) engine.bulkLoadCellData([[{ value: 2, displayValue: error.type }]]);
      engine.installPlugin(new FormulaPlugin({
        numericReferences: 'arithmetic',
        resolveReference: (row, col, value) => disputed && row === 0 && col === 0 ? error : value,
      }));
      const formatting = new ConditionalFormattingPlugin();
      engine.installPlugin(formatting);
      formatting.addRule({
        ...rule, range: { startRow: 0, endRow: 0, startCol: 0, endCol: disputed ? 0 : 1 },
      });
    }

    // The second row uses ordinary values and native cell styles as the visual reference.
    const expected = disputed ? ['#VALUE!'] : [9, 18];
    engine.bulkLoadCellData([expected.map(value => ({
      value, style: { ref: 'expected', style: { ...style, textAlign: 'right' as const } },
    }))], 1);
    engine.selectCell(1, 1);
    engine.requestRender();
    window.pluginGrid = engine;
  }, { client, disputed });
}

async function compareWithReference(page: Page, columns: number, image: string) {
  await page.locator('main').screenshot({ path: test.info().outputPath(image) });
  const matches = await page.evaluate(columns => {
    const engine = window.pluginGrid;
    const ctx = engine.getCanvasElement()!.getContext('2d')!;
    const layout = engine.getLayoutEngine()!;
    const dpr = devicePixelRatio;
    const pixels = (row: number, col: number) => {
      const { x, y, width, height } = layout.getCellRect(row, col);
      // Exclude grid lines and the change indicator in the top right corner.
      return ctx.getImageData((x + 2) * dpr, (y + 9) * dpr, (width - 4) * dpr, (height - 12) * dpr).data;
    };
    return Array.from({ length: columns }, (_, col) => {
      const actual = pixels(0, col);
      const expected = pixels(1, col);
      return expected.some((v, i) => v !== expected[i % 4]) && actual.every((v, i) => v === expected[i]);
    });
  }, columns);
  expect(matches).toEqual(Array(columns).fill(true));
}

for (const client of ['widget', 'core'] as const) {
  test(`${client} recalculates on paste and keeps both numbers visible above the fill`, async ({ page }) => {
    await openExample(page, client, false);
    const grid = page.getByRole('grid');
    await grid.click({ position: { x: 85, y: 47 } });
    const values = await grid.evaluate(element => {
      const engine = window.pluginGrid;
      const before = engine.getCell(0, 1)?.value;
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', '9');
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
      const after = [engine.getCell(0, 0)?.value, engine.getCell(0, 1)?.value];
      engine.selectCell(2, 0);
      return { before, after };
    });
    expect.soft(values).toEqual({ before: 4, after: [9, 18] });
    await compareWithReference(page, 2, `${client}-paste.png`);

    // Replace and then detach the rules on the same grid. The underlying font,
    // formatted number, alignment and original color must survive both changes.
    for (const active of [true, false]) {
      await page.evaluate(active => {
        const engine = window.pluginGrid;
        const formatting = engine.getPlugin('conditional-format') as ConditionalFormattingPlugin;
        const base = { fontWeight: 'bold', textAlign: 'center', textColor: '#572681' } as const;
        const override = { textColor: '#bb0000' };
        if (active) {
          const [rule] = formatting.getRules();
          formatting.clearRules();
          formatting.addRule({ ...rule, style: override });
          formatting.addRule({
            id: 'arrow', priority: 1, range: { ...rule.range, startCol: 1 },
            condition: { type: 'iconSet', iconSet: 'arrows', thresholds: [{ value: 0, icon: '▲' }] },
          });
          engine.getCellTypeRegistry().register('number', {
            align: 'right', format: value => 'USD ' + value,
          });
          engine.bulkLoadCellData([[{ value: 9, style: { ref: 'base', style: base } }]]);
        } else {
          engine.removePlugin('conditional-format');
        }
        engine.bulkLoadCellData([[{
          value: 'USD 9',
          style: { ref: 'reference', style: active ? { ...base, ...override } : base },
        }, {
          value: active ? '▲' : 'USD 18',
          style: { ref: 'arrow', style: { textAlign: 'right', ...(active ? override : {}) } },
        }]], 1);
      }, active);
      await compareWithReference(page, 2, `${client}-${active ? 'recolored' : 'removed'}.png`);
    }
  });
}

for (const client of ['widget', 'core', 'hosted'] as const) {
  test(`${client} shows and announces the disputed value error while editing its source`, async ({ page }) => {
    await openExample(page, client, true);
    expect(await page.evaluate(() => window.pluginGrid.getCell(0, 1)?.value)).toBe('#VALUE!');
    await compareWithReference(page, 1, `${client}-disputed.png`);
    const grid = page.getByRole('grid');
    await grid.click({ position: { x: 85, y: 47 } });
    await expect(page.getByRole('status')).toHaveText('A, Row 1: #VALUE!');
    await grid.press('F2');
    await expect(page.locator('textarea')).toHaveValue('2');
    await page.locator('main').screenshot({ path: test.info().outputPath(`${client}-source.png`) });
  });
}
