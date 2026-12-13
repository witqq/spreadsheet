import { defineConfig } from 'vite';
import { declarations } from '../../scripts/declarations.ts';

export default defineConfig({
  plugins: [
    declarations(),
  ],
  build: {
    lib: {
      entry: { index: 'src/index.ts', hosted: 'src/hosted.tsx' },
      name: 'SpreadsheetReact',
      formats: ['es', 'cjs'],
      fileName: (format, name) => name + (format === 'es' ? '.js' : '.cjs'),
    },
    rollupOptions: {
      external: ['react', 'react-dom', 'react/jsx-runtime', '@witqq/spreadsheet', '@witqq/spreadsheet-plugins'],
    },
    sourcemap: true,
    minify: false,
  },
});
