import { expect, test } from '@playwright/test';
import { openGrid } from './fixtures/open-hosted-grid';

for (const format of ['text/plain', 'text/html', 'menu'] as const) {
  test('host receives exact cell sources and physical addresses via ' + format, async ({ page }) => {
    await openGrid(page);
    const position = await page.evaluate((format) => {
      const { sheet } = window;
      const columns = ['order', 'code', 'label', 'formula', 'note'].map(id => ({ id, title: id }));
      const rows = [
        { id: 'source', cells: ['2', '001', ' 004 ', '=A1*2', 'First\n"second"\tline'] },
        { id: 'target', cells: ['1', '', '', '', ''] },
      ];
      sheet.applySnapshot({
        columns, rows, view: { sort: [{ columnId: 'order', direction: 'asc' }] },
      });
      const grid = sheet.engine;
      const selection = grid.getSelectionManager();
      selection.selectCell(1, 1);
      selection.extendSelection(1, 4);
      const container = grid.getScrollContainer()!;
      const copied = new DataTransfer();
      container.dispatchEvent(new ClipboardEvent('copy', { clipboardData: copied, cancelable: true }));
      if (format === 'menu') {
        // The target moves while clipboard access is pending. No system clipboard is involved.
        Object.defineProperty(navigator, 'clipboard', {
          value: {
            readText: async () => {
              sheet.applySnapshot({ columns, rows });
              return copied.getData('text/plain');
            },
          },
        });
      } else {
        sheet.selectCell({ rowId: 'target', columnId: 'code' });
        const paste = new DataTransfer();
        paste.setData(format, copied.getData(format));
        container.dispatchEvent(new ClipboardEvent('paste', { clipboardData: paste, cancelable: true }));
      }
      const { x, y } = grid.getLayoutEngine()!.getCellRect(0, 1);
      return { x: x + 20, y: y + 12 };
    }, format);
    if (format === 'menu') {
      await page.getByRole('grid').click({ button: 'right', position });
      await page.getByText('Paste', { exact: true }).click();
    }

    expect(await page.evaluate(() => window.commands)).toEqual([{
      type: 'setCells',
      edits: [
        { rowId: 'target', columnId: 'code', value: '001' },
        { rowId: 'target', columnId: 'label', value: ' 004 ' },
        { rowId: 'target', columnId: 'formula', value: '=A1*2' },
        { rowId: 'target', columnId: 'note', value: 'First\n"second"\tline' },
      ],
    }]);
    expect(await page.evaluate(() => window.selected)).toEqual({ rowId: 'target', columnId: 'code' });
  });
}

for (const action of ['Copy', 'Cut']) {
  test('menu ' + action + ' cannot use the replacement selection when the host hides its row', async ({ page }) => {
    await openGrid(page);
    const snapshot = {
      columns: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }],
      rows: [{ id: 'first', cells: ['2', 'x'] }, { id: 'second', cells: ['1', 'y'] }],
    };
    await page.evaluate(snapshot => {
      window.sheet.applySnapshot(snapshot);
      let contents = 'untouched';
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => { contents = text; },
          readText: async () => contents,
        },
      });
    }, snapshot);
    const grid = page.getByRole('grid');
    const position = { x: 85, y: 47 };
    await grid.click({ position });
    await grid.click({ button: 'right', position });
    await page.evaluate(snapshot => {
      window.sheet.applySnapshot({ ...snapshot, view: { filter: { columnId: 'b', text: 'y' } } });
    }, snapshot);
    expect(await page.evaluate(() => window.selected)).toEqual({ rowId: 'second', columnId: 'a' });
    await page.getByText(action, { exact: true }).click();
    expect(await page.evaluate(async () => ({
      clipboard: await navigator.clipboard.readText(),
      commands: window.commands,
      values: [0, 1].map(row => window.sheet.engine.getCellStore().get(row, 0)?.value),
    }))).toEqual({ clipboard: 'untouched', commands: [], values: [2, 1] });
  });
}

test('menu Cut needs a successful clipboard write and only clears the copied selection', async ({ page }) => {
  await openGrid(page);
  const grid = page.getByRole('grid');
  const position = { x: 85, y: 47 };
  await grid.click({ position });
  await page.evaluate(() => {
    let denied = true;
    let contents = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          if (denied) {
            denied = false;
            throw new DOMException('Denied', 'NotAllowedError');
          }
          contents = text;
          window.sheet.selectCell({ rowId: 'next', columnId: 'a' });
        },
        readText: async () => contents,
      },
    });
  });
  const cut = async () => {
    await grid.click({ button: 'right', position });
    await page.getByText('Cut', { exact: true }).click();
  };
  await cut();
  expect(await page.evaluate(() => ({
    commands: window.commands,
    value: window.sheet.engine.getCell(0, 0)?.value,
    canUndo: window.sheet.engine.getCommandManager().canUndo(),
  }))).toEqual({ commands: [], value: 3, canUndo: false });

  await cut();
  expect(await page.evaluate(async () => ({
    clipboard: await navigator.clipboard.readText(),
    commands: window.commands,
    other: window.sheet.engine.getCell(1, 0)?.value,
  }))).toEqual({
    clipboard: '3',
    commands: [{ type: 'setCells', edits: [{ rowId: 'first', columnId: 'a', value: '' }] }],
    other: 5,
  });
  await grid.press('Control+z');
  expect(await page.evaluate(() => window.sheet.engine.getCell(0, 0)?.value)).toBe(3);
});

test('undo of an accepted edit keeps the visible progress bar and clickable link beside colored text', async ({ page }) => {
  await openGrid(page);
  const state = {
    columns: [{ id: 'a', title: 'Quantity' }],
    rows: [{ id: 'first', cells: ['2'] }, { id: 'next', cells: ['3'] }],
    view: {
      decorators: [{ rowId: 'first', columnId: 'a', progress: 0.5, link: { url: 'x' } }],
      conditionalFormatting: [{
        id: 'positive', priority: 0,
        range: { startRowId: 'first', endRowId: 'first', startColumnId: 'a', endColumnId: 'a' },
        condition: { type: 'value', operator: 'greaterThan', value: 0 } as const,
        style: { textColor: '#bb0000' },
      }],
    },
  };
  await page.evaluate(state => window.sheet.applySnapshot(state), state);
  const grid = page.getByRole('grid');
  await grid.dblclick({ position: { x: 85, y: 47 } });
  await page.locator('textarea').fill('9');
  await page.locator('textarea').press('Enter');
  await page.evaluate(state => {
    state.rows[0].cells[0] = '9';
    window.sheet.applySnapshot(state);
  }, state);
  await grid.press('Control+z');
  expect(await page.evaluate(() => window.commands)).toEqual([
    { type: 'setCells', edits: [{ rowId: 'first', columnId: 'a', value: '9' }] },
    { type: 'setCells', edits: [{ rowId: 'first', columnId: 'a', value: '2' }] },
  ]);
  const result = await page.evaluate(async state => {
    window.sheet.applySnapshot(state);
    const engine = window.sheet.engine;
    await new Promise(requestAnimationFrame);
    const { x, y, width, height } = engine.getLayoutEngine()!.getCellRect(0, 0);
    const canvas = engine.getCanvasElement()!;
    const ctx = canvas.getContext('2d')!;
    const scale = canvas.width / canvas.clientWidth;
    const green = (fraction: number) => {
      const [r, g] = ctx.getImageData((x + width * fraction) * scale, (y + height - 4) * scale, 1, 1).data;
      return g - r;
    };
    const rightEdge = (offset: number) =>
      ctx.getImageData((x + width - offset) * scale, (y + 3) * scale, 14 * scale, 18 * scale).data;
    const number = rightEdge(32);
    const icon = rightEdge(16);
    return {
      value: engine.getCell(0, 0)?.value,
      redNumber: number.some((r, i) => i % 4 === 0 && r - number[i + 2] > 80),
      blueLink: icon.some((r, i) => i % 4 === 0 && icon[i + 2] - r > 80),
      greenContrast: green(0.25) - green(0.75),
      link: { x: x + width - 9, y: y + 8 },
    };
  }, state);
  await page.locator('main').screenshot({ path: test.info().outputPath('undo-decorators.png') });
  expect(result.value).toBe(2);
  expect(result.redNumber).toBe(true);
  expect(result.blueLink).toBe(true);
  expect(result.greenContrast).toBeGreaterThan(15);
  await grid.click({ position: result.link, button: 'right' });
  await expect(page.locator('[data-menu-depth]')).toBeVisible();
  const secondary = await page.evaluate(() => {
    const value = window.openedLink;
    delete window.openedLink;
    return value;
  });
  await page.keyboard.press('Escape');
  await grid.evaluate((el, link) => {
    const rect = el.getBoundingClientRect();
    for (const [type, dx] of [['touchstart', -12], ['touchend', -8]] as const) {
      const touch = new Touch({ target: el, identifier: 5, clientX: rect.left + link.x + dx, clientY: rect.top + link.y });
      el.dispatchEvent(new TouchEvent(type, {
        cancelable: true, bubbles: true, touches: type === 'touchstart' ? [touch] : [], changedTouches: [touch],
      }));
    }
  }, result.link);
  expect([secondary, await page.evaluate(() => window.openedLink)]).toEqual([undefined, undefined]);
  await grid.click({ position: result.link });
  expect(await page.evaluate(() => window.openedLink)).toBe('x');
});
