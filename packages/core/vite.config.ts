import { defineConfig } from 'vite';
import { declarations } from '../../scripts/declarations.ts';

export default defineConfig({
  plugins: [
    declarations(),
  ],
  build: {
    lib: {
      entry: 'src/index.ts',
      name: 'Spreadsheet',
      formats: ['es', 'cjs'],
      fileName: 'index',
    },
    sourcemap: true,
    minify: false,
  },
});
