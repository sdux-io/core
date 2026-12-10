import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  // Test against the other packages' source, so no build step is needed between them.
  resolve: {
    alias: [
      { find: /^@sduxio\/core\/(.+)$/, replacement: source('core/src/$1/index.ts') },
      { find: /^@sduxio\/core$/, replacement: source('core/src/index.ts') },
      { find: /^@sduxio\/react$/, replacement: source('react/src/index.ts') },
    ],
  },
  esbuild: { jsx: 'automatic' },
});
