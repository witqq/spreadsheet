import { defineConfig } from 'vite';
import { declarations } from '../../scripts/declarations.ts';

export default defineConfig({
  plugins: [
    declarations(),
  ],
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'SpreadsheetAngular',
      formats: ['es', 'cjs'],
      fileName: 'index',
    },
    rollupOptions: {
      external: [
        '@angular/core',
        '@angular/common',
        '@witqq/spreadsheet',
        'rxjs',
      ],
    },
    sourcemap: true,
    minify: false,
  },
});
