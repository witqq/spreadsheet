import { test, expect } from '@playwright/test';
import { build } from 'vite';
import { resolve } from 'node:path';

test.use({hasTouch:true});

async function openClient(page: import('@playwright/test').Page, fixture='hosted-react') {
  const result = await build({configFile:false,logLevel:'silent',define:{'process.env.NODE_ENV':'"production"'},
    build:{write:false,lib:{entry:resolve('tests/e2e/fixtures/'+fixture+'.tsx'),formats:['iife'],name:'Consumer'},
      rolldownOptions:{output:{codeSplitting:false}}}});
  const outputs = Array.isArray(result) ? result : [result];
  const bundle = outputs.flatMap(r => 'output' in r ? r.output : []).find(c => c.type === 'chunk');
  if (!bundle || bundle.type !== 'chunk') throw new Error('Consumer did not build');
  await page.goto('about:blank');
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({content:bundle.code});
  const grid=page.getByRole('grid');
  await expect(grid).toHaveCount(1);
  return grid;
}

for (const mode of ['Same snapshot','Combined snapshot']) {
  test(`React applies ${mode} after delivery but preserves pending input on a presence update`,async ({page})=>{
    const grid=await openClient(page);
    await page.getByText('Start delayed write').click();
    await grid.dblclick({position:{x:85,y:47}});
    const editor=page.locator('textarea');
    await editor.fill('9');
    await editor.press('Enter');
    await page.getByText('Presence').click();
    await page.getByText('Read cells').click();
    expect(JSON.parse(await page.locator('output').innerText()).map(Number)).toEqual([9,18]);
    await page.getByText('Accept',{exact:true}).click();
    await expect(page.locator('output')).toContainText('"value":"9"');
    await page.getByText(mode,{exact:true}).click();
    await page.getByText('Read cells').click();
    expect(JSON.parse(await page.locator('output').innerText())).toEqual([2,mode==='Same snapshot'?4:6]);
    await grid.dblclick({position:{x:85,y:47}});
    await expect(editor).toHaveValue('2');
    await editor.fill('7');
    await editor.press('Enter');
    await expect(page.locator('output')).toContainText('"value":"7"');
  });
}

test('the official React hosted entry keeps the editor and sends the current callback once', async ({page}) => {
  const grid=await openClient(page);
  await grid.tap({position:{x:85,y:47}});
  await expect(page.locator('textarea')).toHaveCount(0);
  await grid.dblclick({position:{x:85,y:47}});
  const editor=page.locator('textarea');
  await editor.fill('42');
  const input = await editor.elementHandle();
  const width = (await editor.boundingBox())!.width;
  await page.getByText('Reject update').evaluate(button=>(button as HTMLElement).click());
  await expect(page.getByRole('alert')).toContainText('Column width must be positive');
  await expect(editor).toHaveValue('42');
  expect(await input!.evaluate(e=>e===document.activeElement)).toBe(true);
  expect((await editor.boundingBox())!.width).toBe(width);
  await editor.press('Enter');
  await expect(page.locator('output')).toContainText('"revision":1');
  await grid.dblclick({position:{x:85,y:47}});
  await editor.fill('43');
  const resumed = await editor.elementHandle();
  await page.getByText('Refresh',{exact:true}).evaluate(button=>(button as HTMLElement).click());
  await expect(page.getByRole('alert')).toBeEmpty();
  await expect(editor).toHaveValue('43');
  expect(await resumed!.evaluate(e=>e===document.activeElement)).toBe(true);
  expect((await editor.boundingBox())!.width).toBeLessThan(width);
  await page.locator('#root').screenshot({path:test.info().outputPath('react-hosted.png')});
  await editor.press('Enter');
  await expect(page.locator('output')).toContainText('"revision":2');
  const event=JSON.parse(await page.locator('output').innerText());
  expect(event.edits).toEqual([{rowId:'one',columnId:'quantity',value:'43'}]);
  await grid.tap({position:{x:85,y:47}});
  await expect(editor).toHaveValue('43');
  await page.getByText('Reject update').evaluate(button=>(button as HTMLElement).click());
  await expect(page.getByRole('alert')).toContainText('Column width must be positive');
  await expect(editor).toHaveValue('43');
  await page.getByText('Close',{exact:true}).click();
  await expect(grid).toHaveCount(0);
});

for (const policy of ['remove','deny','replace'] as const) {
  test(`React applies image permission ${policy} before the decorated row is visible`,async ({page})=>{
    const requests:string[]=[];
    await page.route('https://images.test/**',async route=>{
      requests.push(route.request().url());
      await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'});
    });
    const grid=await openClient(page,'image-policy');
    await grid.dblclick({position:{x:85,y:47}});
    const editor=page.locator('textarea');
    await editor.fill('426');
    const element=await editor.elementHandle();
    await editor.evaluate(input=>(input as HTMLTextAreaElement).setSelectionRange(1,2));
    const failed=await page.evaluate(()=>window.imagePolicy('throw',true));
    expect(failed.error).toContain('Rejected image policy');
    expect(failed.neighbor).toBe('item');
    expect(failed.url).toBe('https://images.test/allow/photo');
    const result=await page.evaluate(policy=>window.imagePolicy(policy,policy==='deny'),policy);
    expect(result.same).toBe(true);
    expect(result.neighbor).toBe(policy==='deny'?'changed':'item');
    expect(result.url).toBe(policy==='replace'?'https://images.test/replace/photo':undefined);
    await expect(editor).toHaveValue('426');
    expect(await element!.evaluate(e=>{
      const input=e as HTMLTextAreaElement;
      return [e===document.activeElement,input.selectionStart,input.selectionEnd];
    })).toEqual([true,1,2]);
    if (policy==='replace') await grid.screenshot({path:test.info().outputPath('image-policy-draft.png')});
    expect(requests).toEqual([]);
    await editor.press('Escape');
    await grid.evaluate(e=>{e.scrollTop=e.scrollHeight;});
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    if(policy!=='replace') {
      expect(requests).toEqual([]);
      await page.evaluate(()=>window.imagePolicy('replace'));
    }
    await expect.poll(()=>requests).toEqual(['https://images.test/replace/photo']);
  });
}
