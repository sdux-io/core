import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts' },
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'es2022',
  external: ['@sduxio/core', '@sduxio/core/extension', '@sduxio/core/host', '@sduxio/core/testing', '@sduxio/components'],
});
