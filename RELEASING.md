# Releasing

The packages under `packages/` are published to npm together, under one
version, by pushing a tag. Nothing is published from a laptop.

## How npm knows it is us

There is no npm token. Each package on npmjs.com names this repository's
Release workflow as its **trusted publisher**, and npm accepts a publish
only from a run of that workflow. Nothing secret is stored, and nothing
expires.

Each package has this under Settings → Trusted Publisher on npmjs.com:

| Field | Value |
| --- | --- |
| Publisher | GitHub Actions |
| Organization or user | `sdux-io` |
| Repository | `core` |
| Workflow filename | `release.yml` |
| Environment | leave empty |
| Allowed actions | **npm publish** ticked |

Without "npm publish" among the allowed actions, npm recognises the
workflow and then refuses it: `403 … OIDC permission denied for this
action`. A new entry may allow only staged publishing unless you tick it.

### Adding a package

npm can only be told about a trusted publisher for a package that already
exists. So a new package under `packages/` needs one publish by hand, from
a clone at the released tag, by someone in the `sduxio` organisation:

```sh
pnpm install && pnpm build
cd packages/<name> && pnpm publish --access public
```

Then give it the trusted publisher above. From the next release on, the
workflow publishes it with the rest.

## Each release

1. Choose the version. Before 1.0: a breaking change raises the middle
   number (`0.1.x` → `0.2.0`), anything else the last. The packages depend
   on each other as `^0.N.x`, so a middle-number release moves them all.
2. On a branch:

   ```sh
   pnpm version:set 0.2.0
   ```

   Add a `## 0.2.0` section at the top of `CHANGELOG.md`: what changed for
   someone using the packages, breaking changes first. Open a pull request
   and merge it.
3. Tag the merge commit on `main` and push the tag:

   ```sh
   git checkout main && git pull
   git tag v0.2.0
   git push origin v0.2.0
   ```

The [Release workflow](.github/workflows/release.yml) then type-checks,
tests and builds, checks that the tag matches the packages' version and
that the packed packages install and import outside this repository,
publishes them all with npm provenance, and creates the GitHub release.
It needs Node 22.14 or later and npm 11.5.1 or later to publish this way,
and installs that npm itself.

A version with a suffix, such as `0.2.0-beta.1`, is published under the
`next` tag: `npm install @sduxio/core` keeps giving the last full release, and
`npm install @sduxio/core@next` gives the preview.

## If it fails

- **Before publishing** (a test, the package check): fix it on `main`,
  delete the tag (`git push origin :v0.2.0`), tag the new commit.
- **Part-way through publishing**: npm does not let a version be published
  twice. Re-run the workflow; packages that are already out are skipped,
  and the rest follow.
- **npm refuses the publish**: a 404 or "access token expired" for a
  package that exists means its trusted publisher is missing or does not
  match the table above exactly. A 403 "OIDC permission denied for this
  action" means it matched but "npm publish" is not among its allowed
  actions. Fix it on npmjs.com and re-run.
- **A bad release is out**: publish a fixed one. `npm deprecate` the bad
  version with a message rather than unpublishing it.

## Checking without releasing

```sh
pnpm build && pnpm check:packages
```

does everything the workflow does short of publishing. CI runs it on every
pull request.
