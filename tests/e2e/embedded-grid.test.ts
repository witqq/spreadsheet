import { expect, test } from '@playwright/test';
import { openGrid } from './fixtures/open-hosted-grid';

test.use({ hasTouch: true, viewport: { width: 390, height: 520 } });

for (const embedded of [false, true]) {
  test(`cell input and context menu in a ${embedded ? 'non-editable block inside a text editor' : 'standalone grid'}`, async ({
    page,
  }, info) => {
    await openGrid(page);
    await page.evaluate((embedded) => {
      const host = document.querySelector('main')!;
      host.style.cssText = 'width:240px;height:96px;overflow:hidden;position:relative';
      document.body.style.minHeight = '150vh';
      if (embedded) {
        document.body.contentEditable = 'true';
        host.contentEditable = 'false';
      }
      window.sheet.applyProjection({ editOnTap: true });
    }, embedded);
    const grid = page.getByRole('grid');
    const menu = page.locator('[data-menu-depth="0"]');
    const position = { x: 78, y: 46 };
    await grid.click({ button: 'right', position });
    await expect(menu).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    // A cancelled touch can be followed by the platform's own contextmenu.
    // Observe transient opens as well as the final state of the document.
    await grid.focus();
    const openings = await grid.evaluateHandle((el) => {
      let count = 0;
      const observer = new MutationObserver((records) => {
        for (const record of records)
          for (const node of record.addedNodes) {
            if (node instanceof HTMLElement && node.matches('[data-menu-depth]')) count++;
          }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      return () => count;
    });
    for (const gesture of [
      'move',
      'cancel',
      'scroll',
      'scroll-before-release',
      'document-scroll',
      'document-menu',
      'hold',
    ]) {
      await grid.evaluate(async (el, gesture) => {
        const rect = el.getBoundingClientRect();
        const contact = (dy: number) =>
          new Touch({
            target: el,
            identifier: 1,
            clientX: rect.left + 78,
            clientY: rect.top + 46 + dy,
          });
        const send = (type: string, time: number, dy = 0) => {
          const touch = contact(dy);
          const event = new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            changedTouches: [touch],
            touches: type === 'touchstart' || type === 'touchmove' ? [touch] : [],
          });
          Object.defineProperty(event, 'timeStamp', { value: time });
          el.dispatchEvent(event);
        };
        const systemMenu = () =>
          el.dispatchEvent(
            new PointerEvent('contextmenu', {
              pointerType: 'touch',
              clientX: rect.left + 78,
              clientY: rect.top + 46,
              bubbles: true,
              cancelable: true,
            }),
          );
        send('touchstart', 100);
        if (gesture === 'move') send('touchmove', 300, 21);
        // The finger still points to A1 despite the real scroll.
        if (gesture === 'scroll') {
          if (el.scrollWidth - el.clientWidth < 20) throw new Error('Expected a scrollable sheet');
          await new Promise<void>((resolve) => {
            el.addEventListener('scroll', () => resolve(), { once: true });
            el.scrollLeft = 20;
          });
          if (window.sheet.engine.getScrollManager()?.scrollX !== 20)
            throw new Error('Expected a 20px scroll');
          el.scrollLeft = 0;
        }
        if (gesture === 'scroll-before-release') {
          el.scrollLeft = 20;
          systemMenu();
        }
        if (gesture === 'document-scroll' || gesture === 'document-menu') {
          const delta = gesture === 'document-scroll' ? 8 : -8;
          window.scrollBy(0, delta);
          if (rect.top - el.getBoundingClientRect().top !== delta)
            throw new Error('Expected document scroll');
          if (gesture === 'document-menu') systemMenu();
        }
        send(gesture === 'cancel' ? 'touchcancel' : 'touchend', 800);
        systemMenu();
      }, gesture);
      expect(await openings.evaluate((read) => read()), gesture).toBe(gesture === 'hold' ? 1 : 0);
      if (gesture !== 'hold') await expect(grid).toBeFocused();
    }
    await expect(menu).toBeFocused();
    await menu.locator('[data-index]').last().click({ trial: true });
    if (embedded) await page.screenshot({ path: info.outputPath('short-grid.png') });
    await page.keyboard.press('Escape');
    await grid.tap({ position });
    const editor = page.locator('textarea');
    await expect(editor).toBeFocused();
    await editor.fill('12');
    await editor.press('Enter');
    await expect
      .poll(() => page.evaluate(() => window.commands))
      .toEqual([{ type: 'setCells', edits: [{ rowId: 'first', columnId: 'a', value: '12' }] }]);
  });
}

test('a real nested editor retains its own context and touch gestures', async ({ page }) => {
  await openGrid(page);
  const result = await page.getByRole('grid').evaluate((el) => {
    const field = document.createElement('div');
    field.contentEditable = 'plaintext-only';
    const text = document.createElement('span');
    text.textContent = 'Editable';
    field.append(text);
    el.append(field);
    field.focus();
    const rect = el.getBoundingClientRect();
    const point = { clientX: rect.left + 78, clientY: rect.top + 46 };
    const touch = new Touch({ target: text, identifier: 1, ...point });
    const options = { bubbles: true, cancelable: true };
    const accepted = [
      new MouseEvent('mousedown', { ...options, ...point, button: 2 }),
      new MouseEvent('mousedown', { ...options, ...point, button: 0 }),
      ...['copy', 'cut', 'paste'].map(
        (type) => new ClipboardEvent(type, { ...options, clipboardData: new DataTransfer() }),
      ),
      new MouseEvent('contextmenu', { ...options, ...point }),
      new TouchEvent('touchstart', { ...options, touches: [touch] }),
      new TouchEvent('touchend', { ...options, changedTouches: [touch] }),
    ].map((event) => text.dispatchEvent(event));
    return { accepted, focused: document.activeElement === field };
  });
  await page.keyboard.press('End');
  await page.keyboard.type('x');
  expect(result.focused).toBe(true);
  expect(result.accepted).not.toContain(false);
  await expect(page.locator('[contenteditable=plaintext-only]')).toHaveText('Editablex');
  await expect(page.locator('[data-menu-depth]')).toHaveCount(0);
});
