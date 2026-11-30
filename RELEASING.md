# Releasing Kanbun

Kanbun follows [Semantic Versioning](https://semver.org/) (MAJOR.MINOR.PATCH) and [Conventional Commits](https://www.conventionalcommits.org/).

## TL;DR

```bash
# 1. Make sure main is green and you're on it
git checkout main && git pull

# 2. Bump version
npm version <patch|minor|major> --no-git-tag-version

# 3. Update CHANGELOG.md (move Unreleased -> a "## [X.Y.Z] - YYYY-MM-DD" section)
$EDITOR CHANGELOG.md
node scripts/release-notes.mjs vX.Y.Z   # prints the notes the release will get

# 4. Update src/lib/changelog.ts with the same entry (so /whats-new shows it in-app)
$EDITOR src/lib/changelog.ts

# 5. Commit + tag + push
git add package.json package-lock.json CHANGELOG.md src/lib/changelog.ts
git commit -m "chore(release): vX.Y.Z"
git tag -a vX.Y.Z -m "vX.Y.Z"
git push origin main vX.Y.Z
```

The `Release` workflow takes over once the tag is pushed. It builds a multi-arch Docker image (amd64 + arm64), pushes it to `ghcr.io/kanbun-team/kanbun:vX.Y.Z` (also `:X.Y`, `:X`, and `:latest`), and creates a GitHub release whose notes are the `## [X.Y.Z]` section of `CHANGELOG.md`. A tag without that section fails the workflow before any image is pushed.

The image path is always lowercase (`ghcr.io/kanbun-team/kanbun`): Docker rejects uppercase repository names, so the workflows lowercase `github.repository` (`Kanbun-team/Kanbun`) before printing pull commands. The GitHub URL itself stays `https://github.com/Kanbun-team/Kanbun`.

## Versioning rules

- **PATCH** (`v0.1.0` -> `v0.1.1`): bug fixes, security patches, doc-only changes that affect users.
- **MINOR** (`v0.1.0` -> `v0.2.0`): backwards-compatible features. New columns/cards/UI capabilities, new optional config.
- **MAJOR** (`v0.x.y` -> `v1.0.0`): breaking schema migrations that need manual intervention, removed config flags, changed cookie names, changed AGPL terms.

While we are pre-1.0, treat MINOR as potentially breaking and call it out in `CHANGELOG.md` under a `### Breaking` heading.

## Database migrations

Migrations are part of the release. The Docker `CMD` runs `prisma migrate deploy` on every start, so users get the new schema automatically. **Never** include irreversible destructive migrations in a PATCH release. If a column drop is needed, MINOR at minimum, with a clear note in the changelog telling users to back up `kanbun.db` first.

## Nightly builds

A scheduled workflow ([.github/workflows/nightly.yml](.github/workflows/nightly.yml)) runs at 03:00 UTC every day. It is also triggerable manually from the Actions tab via `workflow_dispatch`.

What it does, only when there are new commits on `main` since the previous nightly:

1. Builds a multi-arch Docker image (amd64 + arm64) and pushes three tags:
   - `ghcr.io/kanbun-team/kanbun:nightly` (rolling, rewritten on every nightly)
   - `ghcr.io/kanbun-team/kanbun:nightly-YYYYMMDD` (immutable, pinnable)
   - `ghcr.io/kanbun-team/kanbun:sha-<short>` (immutable, traceable to a commit)
2. Force-moves the `nightly` git tag to the new commit.
3. Creates or updates the `nightly` GitHub release (always marked as prerelease) with pull commands and the build digest.

If `main` has not moved since the last nightly, the workflow exits early without pushing a new image. CI minutes are not wasted.

The `nightly` Docker tag is intentionally mutable. Self-hosters who want a stable target should pin to a `nightly-YYYYMMDD` or, better, a real `vX.Y.Z` release.

## Pre-releases

For RC builds, tag with a hyphen suffix:

```bash
git tag -a v0.2.0-rc.1 -m "v0.2.0-rc.1"
git push origin v0.2.0-rc.1
```

The release workflow detects the suffix and:

- Marks the GitHub release as `prerelease`.
- Skips the `:latest` Docker tag (only `:0.2.0-rc.1` is published).

An RC tag needs its own `## [0.2.0-rc.1] - YYYY-MM-DD` section in `CHANGELOG.md`, like any release.

## Hotfix process

```bash
git checkout -b hotfix/v0.1.1 v0.1.0
# fix
git commit -am "fix: <thing>"
git push origin hotfix/v0.1.1
# open PR, merge, then from main:
git checkout main && git pull
npm version patch --no-git-tag-version
# update changelogs, commit, tag, push as TL;DR above
```

## What CI does on every PR

- `npm ci`
- `prisma generate`
- `tsc --noEmit`
- `next build` against a throwaway SQLite database

Failing PRs are blocked from merging once you turn on branch protection in repo settings.

## What the release workflow does on every `v*.*.*` tag

1. Builds Docker image for `linux/amd64` + `linux/arm64`.
2. Pushes to `ghcr.io/kanbun-team/kanbun` with tags: `vX.Y.Z`, `X.Y`, `X`, and `latest` (only stable, not pre-releases).
3. Attaches build provenance and SBOM to the image.
4. Creates a GitHub release. The notes are the Docker pull command and digest, the self-host pointer, and under **Changes** the tag's section of `CHANGELOG.md` (`v1.4.0` takes `## [1.4.0]`, up to the next `## [` heading), extracted by `scripts/release-notes.mjs`. If that section is missing or empty the job fails; there is no release without changes listed. The changelog is the source of truth: GitHub's list of merged PRs since the last tag (categorized via `.github/release.yml`) is only appended under **Pull requests**, and is often just the compare link because most work lands on `main` without a PR.

`npm test` checks the extractor and that every version in the changelog's compare-link footer has a section, so a broken extractor shows up in CI, not on tag day.

## Changelog discipline

Every user-visible change should land in `CHANGELOG.md` (machine-readable history) **and** `src/lib/changelog.ts` (in-app `/whats-new` page). The two files share the same entries. In the in-app version each title and item needs English (`en`); every other UI language is optional and falls back to English, so adding a language never means translating old release notes.

For PR titles, use Conventional Commits prefixes (`feat:`, `fix:`, `docs:`, etc.) so the **Pull requests** appendix is categorized by `.github/release.yml` without label churn. Add labels (`feat`, `fix`, `breaking-change`) where the prefix alone is ambiguous.
