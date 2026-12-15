import { test, expect, type Page } from '@playwright/test';

async function openCellMenu(page: Page) {
  await page.goto('/demo/');
  await page.waitForFunction(() => (window as any).__witEngine?.getContextMenuManager());
  const position = await page.evaluate(() => {
    const engine = (window as any).__witEngine;
    const layout = engine.getLayoutEngine();
    engine.registerContextMenuItem({
      id: 'details', label: 'Details', contexts: ['cell'],
      submenu: ['Source', 'History'].map(label => ({
        id: label, label, contexts: ['cell'], action: () => { (window as any).chosen = label; },
      })),
    });
    return { x: layout.rowNumberWidth + 10, y: layout.headerHeight + 10 };
  });
  const grid = page.getByRole('grid', { name: 'Spreadsheet' });
  await grid.click({ button: 'right', position });
  const menu = page.locator('[data-menu-depth="0"]');
  await expect(menu).toBeFocused();
  return { grid, menu, position };
}

test('the marked parent opens on hover and its child accepts the pointer', async ({ page }) => {
  const { menu } = await openCellMenu(page);
  const parent = menu.locator('[data-index]').filter({ hasText: 'Details' });
  await expect(parent.locator('[data-chevron]')).toBeVisible();
  await parent.hover();
  await page.locator('[data-menu-depth="1"]').getByText('History').click();
  expect(await page.evaluate(() => (window as any).chosen)).toBe('History');
  await expect(menu).toHaveCount(0);
});

test('arrow keys navigate both levels and return control to the grid', async ({ page }) => {
  const { grid, menu } = await openCellMenu(page);
  const child = page.locator('[data-menu-depth="1"]');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await expect(child).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(child).toHaveCount(0);
  await expect(menu).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => (window as any).chosen)).toBe('History');
  await expect(menu).toHaveCount(0);
  await expect(grid).toBeFocused();
});

test('keyboard navigation cancels a hover that has not opened yet', async ({ page }) => {
  await page.clock.install();
  const { menu } = await openCellMenu(page);
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await menu.getByText('Details', { exact: true }).hover();
  await page.keyboard.press('ArrowUp');
  await page.clock.runFor(250);
  expect(await page.locator('[data-menu-depth]').count()).toBe(1);
});

test('no empty panel when every command is hidden', async ({ page }) => {
  const { grid, position } = await openCellMenu(page);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const engine = (window as any).__witEngine;
    for (const id of engine.getContextMenuManager().getItems().keys()) engine.unregisterContextMenuItem(id);
    engine.registerContextMenuItem({
      id: 'invisible', label: 'Invisible', contexts: ['cell'], isVisible: () => false,
    });
  });
  await grid.click({ button: 'right', position });
  expect(await page.evaluate(() => (window as any).__witEngine.getContextMenuManager().isOpen)).toBe(false);
  await expect(page.locator('[data-menu-depth]')).toHaveCount(0);
});
