import { defineConfig } from 'vite';
import dts from 'vite-plugin-dts';
import { readFileSync } from 'node:fs';

export default defineConfig({
  plugins: [
    dts({ rollupTypes: true }),
    {
      name: 'sheetjs-license',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'SheetJS-LICENSE.txt',
          source: readFileSync(new URL('./excel/vendor/LICENSE', import.meta.url), 'utf8') });
      },
    },
  ],
  build: {
    rollupOptions: { external: ['@witqq/spreadsheet'] },
    lib: {
      entry: 'src/index.ts',
      name: 'SpreadsheetPlugins',
      formats: ['es', 'cjs'],
      fileName: 'index',
    },
    sourcemap: true,
    minify: false,
  },
});
