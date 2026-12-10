# Releasing

The packages under `packages/` are published to npm together, under one
version, by pushing a tag. Nothing is published from a laptop.

## Once, before the first release

1. Own the `@sduxio` scope on npm: it belongs to the organisation `sduxio`
   at npmjs.com.
2. On npmjs.com, create a **granular access token** on your own account
   (Access Tokens → Generate New Token): read and write on the `@sduxio`
   scope, with two-factor authentication bypassed so CI can publish. Save it
   in this repository as the Actions secret `NPM_TOKEN` (Settings → Secrets
   and variables → Actions). Tokens that can write expire, so renew it when
   it does.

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

A version with a suffix, such as `0.2.0-beta.1`, is published under the
`next` tag: `npm install @sduxio/core` keeps giving the last full release, and
`npm install @sduxio/core@next` gives the preview.

## If it fails

- **Before publishing** (a test, the package check): fix it on `main`,
  delete the tag (`git push origin :v0.2.0`), tag the new commit.
- **Part-way through publishing**: npm does not let a version be published
  twice. Re-run the workflow; packages that are already out are skipped,
  and the rest follow.
- **A bad release is out**: publish a fixed one. `npm deprecate` the bad
  version with a message rather than unpublishing it.

## Checking without releasing

```sh
pnpm build && pnpm check:packages
```

does everything the workflow does short of publishing. CI runs it on every
pull request.
