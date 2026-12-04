import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const core = (path: string) => fileURLToPath(new URL(`../core/src/${path}`, import.meta.url));
const components = fileURLToPath(new URL('../components/src/index.ts', import.meta.url));

export default defineConfig({
  // Test against the other packages' source, so no build step is needed between them.
  resolve: {
    alias: [
      { find: /^@sdux\/core\/(.+)$/, replacement: core('$1/index.ts') },
      { find: /^@sdux\/core$/, replacement: core('index.ts') },
      { find: /^@sdux\/components$/, replacement: components },
    ],
  },
  esbuild: { jsx: 'automatic' },
  test: { environment: 'jsdom' },
});
