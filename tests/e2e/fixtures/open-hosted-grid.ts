import { type Page, expect } from '@playwright/test';
import { join } from 'node:path';
import type { HostedSpreadsheet, SpreadsheetCommand, SpreadsheetSelection } from '../../../packages/plugins/src/index';

declare global {
  interface Window {
    sheet: HostedSpreadsheet;
    commands: SpreadsheetCommand[];
    deliveries?: Array<{ accept: () => void; reject: (reason: Error) => void }>;
    offline: boolean;
    ids: string[];
    hold: boolean;
    selected: SpreadsheetSelection | null;
    openedLink?: string;
  }
}

export async function openGrid(page: Page) {
  const unexpected: string[] = [];
  const dist = join(import.meta.dirname, '../../../packages/plugins/dist');
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://grid.test' && url.pathname === '/') {
      return route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><meta charset="utf-8">
        <main id="grid" style="position:relative;width:640px;height:340px"></main>
        <script type="importmap">{"imports":{"@witqq/spreadsheet":"/core.js"}}</script>
        <script type="module">
          import { HostedSpreadsheet } from './index.js';
          window.commands = [];
          window.ids = [];
          window.sheet = new HostedSpreadsheet(document.querySelector('main'), {
            onSelectionChange:cell=>{window.selected=cell},
            onLink:url=>{window.openedLink=url},
            beforeCommit:()=>!window.hold,getEditorLabel:a=>'Edit '+a.rowId+'/'+a.columnId,
            editable:true,onCommand:(c,id)=>{
              window.commands.push(window.deliveries ? structuredClone(c) : c);
              window.ids.push(id);
              if(window.offline) throw new Error('Offline');
              if(window.deliveries) return new Promise((accept,reject)=>{
                window.deliveries.push({accept,reject});
              });
            },snapshot:{
              columns:[{id:'a',title:'Quantity'},{id:'b',title:'Amount'}],
              rows:[{id:'first',cells:['3','=A1*2']},{id:'next',cells:['5','=B1+1']}],
              view:{decorators:[{rowId:'first',columnId:'a',progress:0.6,imageUrl:'https://private.example/image'}],
                conditionalFormatting:[{id:'large',priority:0,range:{startRowId:'first',endRowId:'next',
                  startColumnId:'b',endColumnId:'b'},condition:{type:'value',operator:'greaterThan',value:5},
                  style:{bgColor:'#50b090'}}]}
            }
          });
        </script>`,
      });
    }
    if (url.origin === 'https://grid.test' && /^\/[\w.-]+\.js$/.test(url.pathname)) {
      const path =
        url.pathname === '/core.js'
          ? join(dist, '../../core/dist/index.js')
          : join(dist, url.pathname.slice(1));
      return route.fulfill({ path, contentType: 'text/javascript' });
    }
    unexpected.push(url.href);
    await route.abort();
  });
  await page.goto('https://grid.test/');
  await expect(page.getByRole('grid')).toBeVisible();
  return unexpected;
}
