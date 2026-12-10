import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const source = (path: string) => fileURLToPath(new URL(`../packages/${path}`, import.meta.url));

export default defineConfig({
  // Test against the packages' source, so no build step is needed first.
  resolve: {
    alias: [
      { find: /^@sduxio\/core\/(.+)$/, replacement: source('core/src/$1/index.ts') },
      { find: /^@sduxio\/core$/, replacement: source('core/src/index.ts') },
      { find: /^@sduxio\/components\/(.+)$/, replacement: source('components/src/$1.ts') },
      { find: /^@sduxio\/components$/, replacement: source('components/src/index.ts') },
      { find: /^@sduxio\/testing$/, replacement: source('testing/src/index.ts') },
    ],
  },
  test: { environment: 'jsdom', include: ['*/test/**/*.test.ts'] },
});
