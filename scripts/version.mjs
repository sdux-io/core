// Set the version of every package at once: `pnpm version:set 0.2.0`.
// The packages are released together, under one version, until 1.0.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('Usage: pnpm version:set <version>, e.g. 0.2.0 or 0.2.0-beta.1');
  process.exit(1);
}
for (const name of readdirSync(join(root, 'packages'))) {
  const file = join(root, 'packages', name, 'package.json');
  const text = readFileSync(file, 'utf8');
  const before = JSON.parse(text).version;
  // Only the version line changes, so the file keeps its formatting.
  writeFileSync(file, text.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`));
  console.log(`${JSON.parse(text).name}: ${before} -> ${version}`);
}
// The starter template asks for the packages by version, so it moves with them.
const template = join(root, 'templates/extension/package.json');
writeFileSync(template, readFileSync(template, 'utf8').replace(/("@sduxio\/[a-z]+":\s*")[^"]+(")/g, `$1^${version}$2`));
console.log(`templates/extension: @sduxio/* -> ^${version}`);
console.log(`\nNow add a "${version}" section to CHANGELOG.md, commit, and tag the commit v${version} once it is on main.`);
