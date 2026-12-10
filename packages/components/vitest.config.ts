import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const core = (path: string) => fileURLToPath(new URL(`../core/src/${path}`, import.meta.url));

export default defineConfig({
  // Test against core's source, so the two packages need no build step between them.
  resolve: {
    alias: [
      { find: /^@sduxio\/core\/(.+)$/, replacement: core('$1/index.ts') },
      { find: /^@sduxio\/core$/, replacement: core('index.ts') },
    ],
  },
});
