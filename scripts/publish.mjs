// Publishes every package under packages/ to npm, from the Release workflow.
//
//   node scripts/publish.mjs --tag latest
//   node scripts/publish.mjs --tag latest --dry-run     pack and check, publish nothing
//
// There is no token: npm trusts this repository's Release workflow for each
// package (see RELEASING.md), and the npm CLI proves which workflow it is
// running in. pnpm packs, because it knows how to turn `workspace:` ranges
// into real ones; npm publishes the tarballs, because it does the proving.
//
// A version that is already on npm is skipped, so a run that failed part-way
// can simply be run again.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dryRun = process.argv.includes('--dry-run');
const tagAt = process.argv.indexOf('--tag');
const tag = tagAt === -1 ? undefined : process.argv[tagAt + 1];
if (!/^[a-z][a-z0-9-]*$/.test(tag ?? '')) {
  console.error('Usage: node scripts/publish.mjs --tag <latest|next> [--dry-run]');
  process.exit(1);
}

const packages = readdirSync(join(root, 'packages')).map((name) => {
  const dir = join(root, 'packages', name);
  return { dir, manifest: JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) };
});

// What the others depend on goes first, so nothing on npm ever points at a version that is not there yet.
const ordered = [];
const place = (entry) => {
  if (ordered.includes(entry)) return;
  for (const name of Object.keys({ ...entry.manifest.dependencies, ...entry.manifest.peerDependencies })) {
    const dependency = packages.find(({ manifest }) => manifest.name === name);
    if (dependency) place(dependency);
  }
  ordered.push(entry);
};
packages.forEach(place);

/** Whether this exact version is on npm already. Any answer but "not found" is taken at its word. */
function published(name, version) {
  try {
    return execFileSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() === version;
  } catch (error) {
    if (/E404/.test(String(error.stderr))) return false;
    throw new Error(`Could not ask npm about ${name}@${version}: ${String(error.stderr).trim()}`);
  }
}

const tarballs = mkdtempSync(join(tmpdir(), 'sdux-publish-'));
try {
  for (const { dir, manifest } of ordered) {
    const { name, version } = manifest;
    if (published(name, version)) {
      console.log(`  skip  ${name}@${version} is already on npm`);
      continue;
    }
    execFileSync('pnpm', ['pack', '--pack-destination', tarballs], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
    const tarball = join(tarballs, `${name.slice(1).replace('/', '-')}-${version}.tgz`);
    execFileSync('npm', ['publish', tarball, '--access', 'public', '--tag', tag, ...(dryRun ? ['--dry-run'] : [])], { stdio: 'inherit' });
    console.log(`  ${dryRun ? 'would publish' : 'published'}  ${name}@${version} as ${tag}`);
  }
} finally {
  rmSync(tarballs, { recursive: true, force: true });
}
