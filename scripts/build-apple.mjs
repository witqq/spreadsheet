// SPDX-License-Identifier: BUSL-1.1
import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const resources = root + 'Sources/WitSpreadsheet/Resources/';
const bundle = await build({
  absWorkingDir: root, entryPoints:['packages/plugins/apple/runtime.ts'],
  outfile: resources + 'spreadsheet.js', bundle:true, format:'iife',
  globalName:'WitSpreadsheetRuntime', target:'safari16', minify:true, legalComments:'inline', write:false,
  alias:{'@witqq/spreadsheet':'./packages/core/src/index.ts'},
});
const files = [
  ['spreadsheet.js', Buffer.from(bundle.outputFiles[0].contents)],
  ['SheetJS-LICENSE.txt', await readFile(root + 'packages/plugins/excel/vendor/LICENSE')],
];
const references = await build({
  absWorkingDir: root, entryPoints:['packages/plugins/src/hosted/formula-rebase.ts'],
  bundle:true, format:'iife', globalName:'WitSpreadsheetReferences', target:'safari16', minify:true, write:false,
});
files.push(['references.js', Buffer.from(references.outputFiles[0].contents)]);
for (const [name, content] of files) {
  if (process.argv.includes('--check')) {
    if (!(await readFile(resources + name)).equals(content)) throw new Error('Rebuild Swift package resource ' + name);
  } else await writeFile(resources + name, content);
}
