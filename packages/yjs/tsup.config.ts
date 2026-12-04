import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', extension: 'src/extension.ts', portal: 'src/portal.ts', react: 'src/react.ts' },
  format: ['esm'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'es2022',
  external: ['@sdux/core', '@sdux/core/host', '@sdux/core/extension', '@sdux/react', 'react', 'yjs', 'y-protocols/awareness'],
});
