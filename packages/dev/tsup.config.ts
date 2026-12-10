import { fileURLToPath } from 'node:url';
import { defineConfig } from 'tsup';

const source = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export default defineConfig([
  // The command and the server behind it: Node, no dependencies.
  {
    entry: { index: 'src/index.ts', cli: 'src/cli.ts' },
    format: ['esm'],
    platform: 'node',
    dts: { entry: { index: 'src/index.ts' } },
    clean: true,
    sourcemap: true,
    target: 'node20',
  },
  // The portal page it serves: one script with everything in it, so the package needs nothing installed beside it.
  {
    entry: { portal: 'src/portal/main.tsx' },
    outDir: 'dist/portal',
    format: ['iife'],
    platform: 'browser',
    target: 'es2022',
    minify: true,
    noExternal: [/.*/],
    outExtension: () => ({ js: '.js' }),
    publicDir: 'static',
    define: { 'process.env.NODE_ENV': '"production"' },
    esbuildOptions(options) {
      // From the other packages' source, so this builds whether or not they have been built.
      options.alias = {
        '@sduxio/core/host': source('core/src/host/index.ts'),
        '@sduxio/core/extension': source('core/src/extension/index.ts'),
        '@sduxio/core': source('core/src/index.ts'),
        '@sduxio/components': source('components/src/index.ts'),
        '@sduxio/react': source('react/src/index.ts'),
        '@sduxio/devtools/react': source('devtools/src/react.ts'),
        '@sduxio/devtools': source('devtools/src/index.ts'),
      };
      options.jsx = 'automatic';
    },
  },
]);
