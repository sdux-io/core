import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'es2022',
  external: ['@sdux/core', '@sdux/core/extension', '@sdux/core/host', '@sdux/core/testing', '@sdux/components'],
});
