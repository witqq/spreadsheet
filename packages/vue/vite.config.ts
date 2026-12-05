import { defineConfig } from 'vite';
import { declarations } from '../../scripts/declarations.ts';

export default defineConfig({
  plugins: [
    declarations(),
  ],
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'SpreadsheetVue',
      formats: ['es', 'cjs'],
      fileName: 'index',
    },
    rollupOptions: {
      external: ['vue', '@witqq/spreadsheet'],
    },
    sourcemap: true,
    minify: false,
  },
});
