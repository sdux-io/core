// Checks the packages as someone outside this repository gets them: packs
// each one the way a release does, installs the tarballs into an empty
// project, then imports every entry point and type-checks a small consumer.
//
//   pnpm check:packages            (after `pnpm build`)
//   pnpm check:packages --tag v0.2.0    also require every package to be at that version
//
// It catches what the workspace hides: a file missing from `files`, an
// export that points nowhere, a dependency that only resolves here. The
// starter template is run against the same tarballs, as its first user would.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });

const packages = readdirSync(join(root, 'packages')).map((name) => {
  const dir = join(root, 'packages', name);
  return { dir, manifest: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) };
});

const tagAt = process.argv.indexOf('--tag');
const versions = new Set(packages.map(({ manifest }) => manifest.version));
const [version] = versions;
if (versions.size !== 1) throw new Error(`The packages are not at one version: ${[...versions].join(', ')}`);
if (tagAt !== -1) {
  const tag = process.argv[tagAt + 1];
  if (tag !== `v${[...versions][0]}`) throw new Error(`The tag is ${tag}, but the packages are at ${[...versions][0]}`);
}
for (const { manifest } of packages) {
  for (const field of ['description', 'license', 'repository', 'publishConfig']) {
    if (manifest[field] === undefined) throw new Error(`${manifest.name} has no "${field}"`);
  }
}

const work = mkdtempSync(join(tmpdir(), 'sdux-packages-'));
try {
  const tarballs = join(work, 'tarballs');
  mkdirSync(tarballs);
  for (const { dir } of packages) run('pnpm', ['pack', '--pack-destination', tarballs], dir);
  const files = readdirSync(tarballs).map((file) => join(tarballs, file));
  if (files.length !== packages.length) throw new Error(`Expected ${packages.length} tarballs, got ${files.length}`);

  const consumer = join(work, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true, type: 'module' }));
  // What the packages need from their user, and nothing from this workspace.
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', ...files, 'react@^19', 'react-dom@^19', 'yjs@^13', 'y-protocols@^1', 'typescript@^5.9', '@types/react@^19', '@types/react-dom@^19'], consumer);

  // Every entry point each package declares.
  const entries = packages.flatMap(({ manifest }) => Object.keys(manifest.exports).map((path) => (path === '.' ? manifest.name : `${manifest.name}/${path.slice(2)}`)));
  writeFileSync(
    join(consumer, 'imports.mjs'),
    `${entries.map((entry, index) => `import * as m${index} from ${JSON.stringify(entry)};`).join('\n')}
const loaded = [${entries.map((entry, index) => `[${JSON.stringify(entry)}, m${index}]`).join(', ')}];
for (const [name, module] of loaded) {
  if (Object.keys(module).length === 0) throw new Error(name + ' exports nothing');
  console.log('  ok  ' + name + ' (' + Object.keys(module).length + ' exports)');
}
`,
  );
  process.stdout.write(run('node', ['imports.mjs'], consumer));

  // The types, as an extension author and a portal author would use them.
  writeFileSync(
    join(consumer, 'consumer.ts'),
    `import { ui } from '@sduxio/components';
import { extensionLink, type SduxNode } from '@sduxio/core';
import { connect, type SduxExtension } from '@sduxio/core/extension';
import { applyRegistry, createHost, parseRegistry, type SduxHost } from '@sduxio/core/host';
import { createTestPortal, type TestPortal } from '@sduxio/testing';
import { SduxProvider } from '@sduxio/react';
import { mountDevtools } from '@sduxio/devtools';
import { shareDoc } from '@sduxio/yjs/extension';
import { resolvePreview, type PreviewConfig } from '@sduxio/dev';

export function start(ext: SduxExtension): void {
  ext.route('/', () => {
    const tree: SduxNode = ui.stack({}, [ui.link({ text: 'Open', href: extensionLink({ extension: 'demo', type: 'thing', params: { id: 1 } }) })]);
    void ext.render('main', tree);
  });
}
export const host: SduxHost = createHost({ surfaces: ['main'] });
applyRegistry(host, parseRegistry({ sdux: 'registry', v: 1, extensions: [] }).extensions);
export const portal: TestPortal = createTestPortal({ extension: { id: 'demo', start } });
export const preview: PreviewConfig = { id: 'demo', script: 'dist/extension.js' };
export const used = [connect, SduxProvider, mountDevtools, shareDoc, resolvePreview];
`,
  );
  writeFileSync(
    join(consumer, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmit: true, skipLibCheck: false, lib: ['ES2022', 'DOM', 'DOM.Iterable'], jsx: 'react-jsx' }, include: ['consumer.ts'] }),
  );
  run(join(consumer, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'], consumer);
  console.log('  ok  types check in a project outside the workspace');

  // And the harness really runs there.
  writeFileSync(
    join(consumer, 'run.mjs'),
    `import { ui } from '@sduxio/components';
import { createTestPortal } from '@sduxio/testing';
const portal = createTestPortal({ extension: { id: 'demo', start: (ext) => ext.route('/', () => void ext.render('main', ui.text({ text: 'Hello' }))) } });
await portal.goto('/demo');
if (!portal.screen.has('Hello') || portal.violations.length > 0) throw new Error('the test portal did not show the page');
portal.close();
console.log('  ok  an extension runs in @sduxio/testing from the published files');
`,
  );
  process.stdout.write(run('node', ['run.mjs'], consumer));

  // The preview command is there, and serves its own portal page with nothing else installed.
  if (!run(join(consumer, 'node_modules/.bin/sdux-dev'), ['--help'], consumer).includes('sdux-dev [script]')) throw new Error('sdux-dev --help did not print its usage');
  writeFileSync(join(consumer, 'extension.js'), '');
  writeFileSync(
    join(consumer, 'preview.mjs'),
    `import { resolvePreview, startPreview } from '@sduxio/dev';
const preview = await startPreview(resolvePreview({ cwd: process.cwd(), script: 'extension.js', id: 'demo', port: 5290 }), { watch: false });
try {
  const page = await (await fetch(preview.url + '/demo')).text();
  const script = await (await fetch(preview.url + '/_sdux/portal.js')).text();
  const registry = await (await fetch(preview.registryUrl)).json();
  if (!page.includes('/_sdux/portal.js') || script.length < 10000 || registry.extensions[0].id !== 'demo') throw new Error('the preview did not serve its portal');
} finally {
  await preview.close();
}
console.log('  ok  sdux-dev serves its portal from the published files');
`,
  );
  process.stdout.write(run('node', ['preview.mjs'], consumer));

  // The starter template, as someone who copied it would use it, but with these packages instead of npm's.
  const template = join(work, 'template');
  cpSync(join(root, 'templates/extension'), template, { recursive: true });
  const starter = JSON.parse(readFileSync(join(template, 'package.json'), 'utf8'));
  for (const dependencies of [starter.dependencies, starter.devDependencies]) {
    for (const name of Object.keys(dependencies).filter((dependency) => dependency.startsWith('@sduxio/'))) {
      if (dependencies[name] !== `^${version}`) throw new Error(`The template asks for ${name}@${dependencies[name]}, but the packages are at ${version}: run pnpm version:set`);
      dependencies[name] = `file:${join(tarballs, `${name.slice(1).replace('/', '-')}-${version}.tgz`)}`;
    }
  }
  writeFileSync(join(template, 'package.json'), JSON.stringify(starter, null, 2));
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], template);
  for (const script of ['typecheck', 'test', 'build']) run('npm', ['run', script, '--silent'], template);
  const built = JSON.parse(readFileSync(join(template, 'dist/manifest.json'), 'utf8'));
  if (!existsSync(join(template, 'dist/extension.js')) || !/^sha384-/.test(built.integrity) || built.id !== 'projects') throw new Error('the template did not build a script and its manifest');
  console.log('  ok  the starter template type-checks, passes its tests and builds');
  console.log(`\n${packages.length} packages at ${[...versions][0]} are fit to publish`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
