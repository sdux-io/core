import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig({
  // Test against the other packages' source, so nothing has to be built first.
  resolve: {
    alias: [
      { find: /^@sduxio\/core\/(.+)$/, replacement: source('core/src/$1/index.ts') },
      { find: /^@sduxio\/core$/, replacement: source('core/src/index.ts') },
      { find: /^@sduxio\/components$/, replacement: source('components/src/index.ts') },
    ],
  },
});
