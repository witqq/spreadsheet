import ts from 'typescript';
import dts from 'vite-plugin-dts';

/** Publish relative declaration imports with the extension required by Node ESM resolution. */
export function declarations(options: Parameters<typeof dts>[0] = {}) {
  return dts({
    ...options,
    beforeWriteFile(filePath, content) {
      if (!filePath.endsWith('.d.ts')) return;
      const imports = ts.preProcessFile(content).importedFiles;
      for (const reference of imports.toReversed()) {
        const name = reference.fileName;
        if (!name.startsWith('.') || /\.(?:[cm]?js|json)$/.test(name)) continue;
        const end = reference.pos + 1 + name.length;
        content = content.slice(0, end) + '.js' + content.slice(end);
      }
      return { content };
    },
  });
}
