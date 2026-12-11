// Approves the versions the Release workflow staged on npm, so they become
// installable. Run it yourself, signed in to npm (`npm login`) as someone who
// may publish the packages; npm asks for your second factor.
//
//   pnpm release:approve              the version in this checkout
//   pnpm release:approve --yes        without asking first
//
// It approves in dependency order, @sduxio/core first, and stops at the first
// refusal, so the registry never offers a package whose dependency is not out.
// Needs npm 11.15 or later: `npm install --global npm@11`.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const manifests = readdirSync(join(root, 'packages')).map((name) => JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8')));

// What the others depend on goes first.
const ordered = [];
const place = (manifest) => {
  if (ordered.includes(manifest)) return;
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies })) {
    const dependency = manifests.find((other) => other.name === name);
    if (dependency) place(dependency);
  }
  ordered.push(manifest);
};
manifests.forEach(place);

let staged;
try {
  staged = JSON.parse(execFileSync('npm', ['stage', 'list', '--json'], { encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] }));
} catch {
  console.error('\nCould not list what is staged. Check `npm --version` is 11.15 or later and that `npm whoami` names you.');
  process.exit(1);
}

const waiting = ordered.flatMap(({ name, version }) => {
  // An entry npm still lists after it was approved or rejected is not waiting for anything.
  const item = staged.find((entry) => entry.packageName === name && entry.version === version && !/approved|published|rejected/i.test(entry.status ?? ''));
  return item ? [{ name, version, id: item.id, tag: item.tag, by: item.actor }] : [];
});
if (waiting.length === 0) {
  console.log(`Nothing is staged for version ${ordered[0].version}. ${staged.length === 0 ? 'Nothing is staged at all.' : `Staged: ${staged.map((entry) => `${entry.packageName}@${entry.version}`).join(', ')}`}`);
  process.exit(0);
}

console.log('Staged and waiting:\n');
for (const { name, version, tag, by } of waiting) console.log(`  ${name}@${version}  as ${tag}${by ? `  (staged by ${by})` : ''}`);
if (!process.argv.includes('--yes')) {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`\nPublish these ${waiting.length} to npm? This cannot be undone. [y/N] `);
  prompt.close();
  if (!/^y(es)?$/i.test(answer.trim())) {
    console.log('Nothing approved.');
    process.exit(0);
  }
}

for (const [index, { name, version, id }] of waiting.entries()) {
  // npm prompts for the second factor here, so it gets the terminal.
  const { status } = spawnSync('npm', ['stage', 'approve', id], { stdio: 'inherit' });
  if (status !== 0) {
    const left = waiting.slice(index).map((entry) => `${entry.name}@${entry.version}`);
    console.error(`\nnpm did not approve ${name}@${version}. Still waiting: ${left.join(', ')}.\nRun this again to carry on; what is already out is left alone.`);
    process.exit(1);
  }
  console.log(`  published  ${name}@${version}`);
}
console.log(`\n${waiting.length} packages at ${waiting[0].version} are on npm.`);
