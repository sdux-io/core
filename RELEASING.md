# Releasing

The packages under `packages/` are released together, under one version.
Pushing a tag makes the Release workflow **stage** them on npm; a maintainer
then **approves** each one on npmjs.com. Nothing is published from a laptop,
and nothing goes live without a person and their second factor.

## How npm knows it is us

There is no npm token. Each package on npmjs.com names this repository's
Release workflow as its **trusted publisher**, and npm accepts an upload
only from a run of that workflow. Nothing secret is stored, and nothing
expires.

The workflow is trusted to stage, not to publish. A staged version sits on
npm where no install can see it until someone with publish access approves
it, which asks for two-factor authentication. So taking over this
repository is not enough to ship a release.

Each package has this under Settings → Trusted Publisher on npmjs.com:

| Field | Value |
| --- | --- |
| Publisher | GitHub Actions |
| Organization or user | `sdux-io` |
| Repository | `core` |
| Workflow filename | `release.yml` |
| Environment | leave empty |
| Allowed actions | **npm stage publish** only; leave "npm publish" off |

### Adding a package

npm can only be told about a trusted publisher for a package that already
exists. So a new package under `packages/` needs one publish by hand, from
a clone at the released tag, by someone in the `sduxio` organisation:

```sh
pnpm install && pnpm build
cd packages/<name> && pnpm publish --access public
```

Then give it the trusted publisher above. From the next release on, the
workflow stages it with the rest.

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
stages them all on npm with provenance, and creates the GitHub release.

4. Approve the staged versions, from a checkout of the released commit,
   signed in to npm (`npm login`) with npm 11.15 or later:

   ```sh
   pnpm release:approve
   ```

   It lists what is staged for this version, asks once, then approves each
   package in dependency order, `@sduxio/core` first; npm asks for your
   second factor. If it stops part-way, run it again. Until the last one is
   approved the release is only partly installable, so let it finish.

   The same can be done by hand: on npmjs.com each package shows the staged
   version with an Approve action, and `npm stage list`,
   `npm stage approve <stage-id>` and `npm stage reject <stage-id>` work
   from a terminal.

A version with a suffix, such as `0.2.0-beta.1`, is published under the
`next` tag: `npm install @sduxio/core` keeps giving the last full release, and
`npm install @sduxio/core@next` gives the preview.

## If it fails

- **Before staging** (a test, the package check): fix it on `main`,
  delete the tag (`git push origin :v0.2.0`), tag the new commit.
- **Part-way through staging**: re-run the workflow. Versions that are
  already published or already staged are skipped, and the rest follow.
- **npm refuses the upload**: a 404 or "access token expired" for a
  package that exists means its trusted publisher is missing or does not
  match the table above exactly. A 403 "OIDC permission denied for this
  action" means it matched but "npm stage publish" is not among its allowed
  actions. Fix it on npmjs.com and re-run.
- **A staged version is wrong**: reject it, fix `main`, and release the
  next version. A version number can be staged only once.
- **A bad release is out**: publish a fixed one. `npm deprecate` the bad
  version with a message rather than unpublishing it.

## Checking without releasing

```sh
pnpm build && pnpm check:packages
```

does everything the workflow does short of publishing. CI runs it on every
pull request.
