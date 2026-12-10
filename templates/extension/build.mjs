// Builds the extension into the one file a portal runs: dist/extension.js.
//
//   node build.mjs            build once, for release
//   node build.mjs --watch    rebuild on every change, and preview it in a local portal
//
// Beside the script it writes dist/manifest.json: what to give whoever runs
// the portal. Set SCRIPT_URL to where the script will be served from.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { context } from 'esbuild';

const watch = process.argv.includes('--watch');
const { id, manifest = {} } = JSON.parse(readFileSync('sdux.dev.json', 'utf8'));

/** The manifest pins the script by hash: a portal will not start a file that differs from it. */
const writeManifest = {
  name: 'manifest',
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length > 0) return;
      const integrity = `sha384-${createHash('sha384').update(readFileSync('dist/extension.js')).digest('base64')}`;
      const script = process.env.SCRIPT_URL ?? 'https://REPLACE-WITH-YOUR-SITE/extension.js';
      mkdirSync('dist', { recursive: true });
      writeFileSync('dist/manifest.json', `${JSON.stringify({ id, ...manifest, script, integrity }, null, 2)}\n`);
    });
  },
};

const builder = await context({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/extension.js',
  bundle: true, // one file, nothing to fetch beside it
  format: 'iife',
  target: 'es2022',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
  plugins: [writeManifest],
});

await builder.rebuild();
if (!watch) {
  await builder.dispose();
} else {
  await builder.watch();
  const { resolvePreview, startPreview } = await import('@sduxio/dev');
  const settings = resolvePreview({ cwd: process.cwd() });
  const preview = await startPreview(settings);
  const first = settings.extensions[0];
  console.log(`\n  Preview: ${preview.url}${first.manifest?.mount ?? `/${first.id}`}\n`);
}
