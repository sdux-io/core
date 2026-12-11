// Stages every package under packages/ on npm, from the Release workflow.
//
//   node scripts/publish.mjs --tag latest
//   node scripts/publish.mjs --tag latest --dry-run     pack and check, send nothing
//
// Staged, not published: each version waits on npm, invisible to installs,
// until a maintainer approves it there with their second factor. So a
// release needs a person as well as this workflow (see RELEASING.md).
//
// There is no token: npm trusts this repository's Release workflow for each
// package, and the npm CLI proves which workflow it is running in. pnpm
// packs, because it knows how to turn `workspace:` ranges into real ones;
// npm stages the tarballs, because it does the proving.
//
// A version that is already on npm, or already staged, is skipped, so a run
// that failed part-way can simply be run again. Needs npm 11.15 or later.
import { execFileSync, spawnSync } from 'node:child_process';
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

/**
 * Stage one tarball. npm keeps one slot per version, staged or published, and this workflow may not
 * list what is staged; so "that version is taken" on a version that is not published means it is staged.
 */
function stage(tarball) {
  const result = spawnSync('npm', ['stage', 'publish', tarball, '--access', 'public', '--tag', tag, ...(dryRun ? ['--dry-run'] : [])], { encoding: 'utf8' });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.error) throw result.error;
  if (result.status === 0) return 'staged';
  if (/E409|EPUBLISHCONFLICT|already (exists|staged|been staged)|previously (published|staged)/i.test(`${result.stdout}${result.stderr}`)) return 'taken';
  throw new Error(`npm stage publish failed for ${tarball}`);
}

const tarballs = mkdtempSync(join(tmpdir(), 'sdux-publish-'));
const waiting = [];
try {
  for (const { dir, manifest } of ordered) {
    const { name, version } = manifest;
    if (published(name, version)) {
      console.log(`  skip  ${name}@${version} is already on npm`);
      continue;
    }
    execFileSync('pnpm', ['pack', '--pack-destination', tarballs], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
    const outcome = stage(join(tarballs, `${name.slice(1).replace('/', '-')}-${version}.tgz`));
    waiting.push(`${name}@${version}`);
    console.log(outcome === 'taken' ? `  skip  ${name}@${version} is already staged` : `  ${dryRun ? 'would stage' : 'staged'}  ${name}@${version} as ${tag}`);
  }
} finally {
  rmSync(tarballs, { recursive: true, force: true });
}
if (waiting.length > 0 && !dryRun) {
  console.log(`\nNothing is installable yet. Approve these on npmjs.com, in this order:\n${waiting.map((entry) => `  ${entry}`).join('\n')}`);
}
