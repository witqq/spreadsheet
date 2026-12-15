import { test, expect } from '@playwright/test';

test.describe('Context Menu', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/demo/');
    await page.waitForFunction(() => {
      const w = (window as unknown as { __witEngine: { getContextMenuManager: () => unknown } })
        .__witEngine;
      return w && w.getContextMenuManager();
    });
  });

  /** Get the scroll container (the main grid element). */
  function getScrollContainer(page: import('@playwright/test').Page) {
    return page.getByRole('grid', { name: 'Spreadsheet' });
  }

  /** Compute coordinates for a cell at (logicalRow, colIndex). */
  async function getCellCoords(
    page: import('@playwright/test').Page,
    row: number,
    col: number,
  ): Promise<{ x: number; y: number }> {
    return page.evaluate(({ row, col }: { row: number; col: number }) => {
      const engine = (window as any).__witEngine;
      const layout = engine.getLayoutEngine();
      const scrollMgr = engine.getScrollManager();
      const frozenRows = engine.getConfig().frozenRows ?? 0;
      const frozenCols = engine.getConfig().frozenColumns ?? 0;

      let x = layout.rowNumberWidth;
      for (let i = 0; i < col; i++) x += layout.getColumnWidth(i);
      x += layout.getColumnWidth(col) / 2;

      let y = layout.headerHeight;
      for (let i = 0; i < row; i++) y += layout.getRowHeight(i);
      y += layout.getRowHeight(row) / 2;

      // Adjust for scroll position (non-frozen cells)
      if (col >= frozenCols) x -= scrollMgr.scrollX;
      if (row >= frozenRows) y -= scrollMgr.scrollY;

      return { x, y };
    }, { row, col });
  }

  /** Compute coordinates for a column header. */
  async function getHeaderCoords(
    page: import('@playwright/test').Page,
    col: number,
  ): Promise<{ x: number; y: number }> {
    return page.evaluate((ci: number) => {
      const engine = (window as any).__witEngine;
      const layout = engine.getLayoutEngine();
      let x = layout.rowNumberWidth;
      for (let i = 0; i < ci; i++) x += layout.getColumnWidth(i);
      x += layout.getColumnWidth(ci) / 2;
      const y = layout.headerHeight / 2;
      return { x, y };
    }, col);
  }

  /** Compute coordinates for a row number cell. */
  async function getRowNumberCoords(
    page: import('@playwright/test').Page,
    row: number,
  ): Promise<{ x: number; y: number }> {
    return page.evaluate((ri: number) => {
      const engine = (window as any).__witEngine;
      const layout = engine.getLayoutEngine();
      const frozenRows = engine.getConfig().frozenRows ?? 0;
      const scrollMgr = engine.getScrollManager();

      const x = layout.rowNumberWidth / 2;
      let y = layout.headerHeight;
      for (let i = 0; i < ri; i++) y += layout.getRowHeight(i);
      y += layout.getRowHeight(ri) / 2;

      if (ri >= frozenRows) y -= scrollMgr.scrollY;
      return { x, y };
    }, row);
  }

  async function openMenu(page: import('@playwright/test').Page, position: {x:number; y:number}) {
    await getScrollContainer(page).click({ button: 'right', position });
    const menu = page.locator('[data-menu-depth="0"]');
    await expect(menu).toBeVisible();
    return menu;
  }

  test('cell commands dismiss on Escape and on outside input', async ({ page }) => {
    const position = await getCellCoords(page, 0, 1);
    const menu = await openMenu(page, position);
    for (const command of ['Cut', 'Copy', 'Paste']) await expect(menu.getByText(command, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(getScrollContainer(page)).toBeFocused();
    await openMenu(page, position);
    await page.locator('h1').click();
    await expect(menu).toHaveCount(0);
  });

  test('the header keeps clipboard actions and applies the chosen sort before closing', async ({ page }) => {
    await page.evaluate(() => (window as any).__witEngine.unmergeCells(3, 2));
    const menu = await openMenu(page, await getHeaderCoords(page, 0));
    for (const command of ['Cut', 'Copy', 'Sort Descending']) await expect(menu.getByText(command, { exact: true })).toBeVisible();
    await menu.getByText('Sort Ascending', { exact: true }).click();
    await expect(menu).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__witEngine.getSortColumns())).toMatchObject([{ col: 0, direction: 'asc' }]);
  });

  test('right-click on a row number exposes row actions', async ({ page }) => {
    const menu = await openMenu(page, await getRowNumberCoords(page, 5));
    for (const command of ['Insert Row Above', 'Insert Row Below', 'Delete Row']) {
      await expect(menu.getByText(command, { exact: true })).toBeVisible();
    }
  });

  test('nested custom actions follow the parent and keep the original address', async ({ page }) => {
    await page.evaluate(() => {
      const w = window as any;
      w.__witEngine.registerContextMenuItem({
        id: 'custom-e2e-test', label: 'Custom E2E Item', contexts: ['cell'],
        submenu: [{ id: 'inspect', label: 'Inspect cell', contexts: ['cell'],
          action: ({ row, col }: { row: number; col: number }) => { w.__chosenCell = { row, col }; } }],
      });
    });
    const menu = await openMenu(page, await getCellCoords(page, 0, 1));
    await menu.getByText('Custom E2E Item').click();
    const child = page.getByText('Inspect cell', { exact: true });
    await expect(child).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(child).toHaveCount(0);
    await expect(menu).toBeVisible();
    await menu.getByText('Custom E2E Item').click();
    await child.click();
    expect(await page.evaluate(() => (window as any).__chosenCell)).toEqual({ row: 0, col: 1 });
    await expect(menu).toHaveCount(0);
  });
});
