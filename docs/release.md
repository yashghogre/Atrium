# Atrium release pipeline

Atrium ships one version number across every package and the git tag: `vX.Y.Z`.
The first public release is **v0.1.0**. A release is driven by pushing the tag;
nothing is published by hand except the one-time npm package bootstrap described
below.

Files that implement the pipeline:

| File | Purpose |
| --- | --- |
| `scripts/check-version.ts` | Checks every workspace `package.json` shares one version and matches `--tag vX.Y.Z` |
| `scripts/build-release.ts` | Compiles one platform binary, stages `web/` next to it, writes the archive |
| `scripts/smoke-release.ts` | Runs the native smoke test against a staged or installed artifact |
| `scripts/release-metadata.ts` | Writes `SHA256SUMS` and `provenance.json` |
| `scripts/release-notes.ts` | Generates release notes from conventional commits |
| `scripts/prepare-npm-packages.ts` | Stages the six publishable npm package directories from archives |
| `packages/cli/launcher/atrium.js` | JS launcher shipped in `@atrium/cli` |
| `install.sh` | Curl installer for macOS and Linux |
| `scripts/test-installer.sh` | Tests the installer against a local folder of release assets |
| `.github/workflows/release.yml` | Tag-driven release workflow |
| `tests/seam1/release.test.ts` | Seam 1 checks for version, installer, metadata, notes, and npm staging |

## Version and tag rules

- Every `package.json` (root, `packages/core`, `packages/server`, `packages/cli`,
  `apps/web`) carries the same version, currently `0.1.0`.
- Release tags are exactly `vX.Y.Z` (for example `v0.1.0`). `v0.1.0` is the
  first tag; do not create it until every earlier ticket has passed and CI is
  green on `main`.
- `bun run check:version` checks the workspace versions agree.
  `bun run check:version --tag v0.1.0` also checks the tag matches. The release
  gate runs the same script with the pushed tag, so a tag/version mismatch stops
  the release.
- `atrium --version` in the compiled binary is verified against the tag by the
  release smoke test.

## Install layout and npm packages

The unscoped npm name `atrium` is already taken on npmjs.com (a `0.0.0`
placeholder by another publisher, checked 2026-12-25), so Atrium publishes under
the `@atrium` scope:

| Package | Contents |
| --- | --- |
| `@atrium/cli` | JS launcher (`bin/atrium.js`), `optionalDependencies` pinned to the exact version of each platform package |
| `@atrium/cli-darwin-arm64` | `bin/atrium` + `bin/web/` |
| `@atrium/cli-darwin-x64` | `bin/atrium` + `bin/web/` |
| `@atrium/cli-linux-x64` | `bin/atrium` + `bin/web/` |
| `@atrium/cli-linux-arm64` | `bin/atrium` + `bin/web/` |
| `@atrium/cli-windows-x64` | `bin/atrium.exe` + `bin/web/` |

Each platform package declares `os`/`cpu` (`win32`/`x64` for Windows) and
publishes with `publishConfig.access: "public"`. The launcher resolves
`@atrium/cli-<os>-<arch>/package.json`, spawns its binary with inherited stdio
and forwarded arguments/signals, and prints a clear error when the platform is
unsupported or the optional package is missing. Users therefore need Node (not
Bun): `npm i -g @atrium/cli`, `bun add -g @atrium/cli`, `npx @atrium/cli init`,
`bunx @atrium/cli init`.

The binary expects its web assets in `web/` next to the executable
(`resolveWebDist` in `packages/server/src/http.ts`). Every artifact (archive,
curl install, npm platform package) keeps that layout.

Release archives (attached to the GitHub Release) are named:

- `atrium-vX.Y.Z-darwin-arm64.tar.gz`
- `atrium-vX.Y.Z-darwin-x64.tar.gz`
- `atrium-vX.Y.Z-linux-x64.tar.gz`
- `atrium-vX.Y.Z-linux-arm64.tar.gz`
- `atrium-vX.Y.Z-windows-x64.zip`

Each archive contains one top-level folder `atrium-vX.Y.Z-<platform>/` holding
the binary (`atrium`, or `atrium.exe`) and `web/`.

## Release workflow (`.github/workflows/release.yml`)

Trigger: pushing a protected tag matching `v*`, or manual `workflow_dispatch`
with an existing `vX.Y.Z` tag. Concurrency group `release` with
`cancel-in-progress: false` allows only one release at a time. Top-level token
permissions are `contents: read`; the workflow never runs on `pull_request`, so
no secrets or write tokens are exposed to PRs. Every third-party action is
pinned to an exact release commit SHA.

1. **Gate** (`contents: read`, `actions: read`)
   - Checks out the tag, runs `scripts/check-version.ts --tag <tag>` (tag format
     and shared version must match).
   - Verifies the tag commit is an ancestor of `RELEASE_BRANCH` (`main` by
     default; change the workflow env if the release branch differs).
   - Verifies the tagged commit has a completed, successful `ci.yml` run from a
     `push` to the release branch (`gh run list` with `GITHUB_TOKEN`). A red,
     missing, or still-running CI run fails the gate.
2. **Build matrix** (native runners, `contents: read`)
   - `darwin-arm64` on `macos-15`, `darwin-x64` on `macos-15-intel`,
     `linux-x64` on `ubuntu-latest`, `linux-arm64` on `ubuntu-24.04-arm`,
     `windows-x64` on `windows-latest`. (`macos-13`/`macos-14` are retired; the
     matrix uses the current native ARM and Intel runner labels.)
   - `bun install --frozen-lockfile` with Bun cache, `bun run build:web`,
     `scripts/build-release.ts` (Bun compile for the target, `web/` copied next
     to the binary, versioned archive), then `scripts/smoke-release.ts` on the
     staged directory.
   - Smoke steps on the native OS in a fresh temporary `HOME` and project:
     `atrium --version`, `atrium init`, `atrium list`, `atrium open
     --no-browser`, authenticated HTTP reads (`/api/health`, `/api/gardens`,
     `/api/gardens/:id/boards`), the packaged web shell and JS asset, and
     `atrium mcp` → `list_boards` through a real MCP stdio client. Any failure
     stops the release.
   - Each archive is uploaded as artifact `release-<platform>`.
3. **Draft and stage job** (`release`, `contents: write`, `actions: read`,
   protected `release` environment). It has no `id-token` and never runs npm
   publishing.
   - If a draft Release for the tag already exists (failed earlier run) it is
     deleted and recreated; if a published Release already exists its assets
     are downloaded and reused so reruns can finish post-publish steps without
     deleting the public release.
   - Downloads all five archives; copies `install.sh` into `dist/release/`.
   - `scripts/release-metadata.ts` writes `SHA256SUMS` (archives + `install.sh`)
     and `provenance.json` (tag, version, commit, repository, run id/url, file
     digests, verification hint).
   - `scripts/release-notes.ts` writes `RELEASE_NOTES.md` from conventional
     commits in `prev-tag..tag` (`--no-merges`; squash-merged PR titles feed the
     same groups). A first release lists every commit.
   - `gh release create "$TAG" --draft --verify-tag ...` creates a **draft**
     GitHub Release with the archives, `install.sh`, `SHA256SUMS`, and
     `provenance.json`.
   - **Installer test before publishing:** `gh release download` fetches the
     draft assets (authenticated), then `scripts/test-installer.sh` serves them
     on `127.0.0.1`, runs the installer through `curl … | bash` with `--version`
     and `--base-url` overrides into a temporary directory, checks the installed
     `atrium --version` and `web/index.html`, and runs `smoke-release.ts` against
     the installed binary. The installer also verifies SHA-256.
   - Stages and validates the six npm package directories
     (`scripts/prepare-npm-packages.ts`, then `npm pack --dry-run` for each)
     before anything is published.
   - Packages `dist/release` and `dist/npm` as tar archives in the
     `staged-packages` artifact. Tars preserve executable bits on binaries and
     `install.sh`, which `upload-artifact` alone does not.
4. **Attest job** (`attest`, `actions: read`, `id-token: write`,
   `attestations: write`, `artifact-metadata: write`, no contents write and no
   application dependency install).
   - Downloads and extracts the staged release assets.
   - `actions/attest-build-provenance` creates GitHub artifact attestations for
     the archives, `install.sh`, and `SHA256SUMS`.
5. **npm publish job** (`publish-npm`, `actions: read`, `id-token: write`,
   protected `release` environment; no contents write, no checkout and no
   application dependencies).
   - Installs the exact pinned npm CLI (`npm@11.5.1`) on Node 24.
   - Publishes **platform packages first, launcher last** with
     `npm publish --access public --provenance` using npm trusted publishing
     (OIDC) and provenance. There is no `NPM_TOKEN` or other npm secret in the
     repository.
   - Before each publish it checks `npm view <name>@<version>` and skips an
     already-published exact version, so retrying a partial publish resumes
     safely. A failed platform publish stops the job so `@atrium/cli` is not
     published without its platform packages.
6. **GitHub Release publish job** (`publish-release`, `contents: write`,
   protected `release` environment)
   - Runs only after npm publishing and attestations succeed, then flips the
     verified draft to public/latest with `gh release edit "$TAG"
     --draft=false --latest`. If the Release is already public on a rerun it is
     a no-op. Publishing npm first keeps a failed npm publish from leaving a
     permanently public, incomplete GitHub Release.

Release job secrets: none. `GITHUB_TOKEN` is the automatic workflow token.

## One-time repository setup

Do these before pushing `v0.1.0`:

1. **Repository**: the default repo slug used by `install.sh` and
   `prepare-npm-packages.ts` when no `GITHUB_REPOSITORY` is set is
   `yashghogre/atrium` (this checkout has no git remote). If the repository
   lives elsewhere, update `DEFAULT_REPO` in `scripts/lib/release-config.ts` and
   the `DEFAULT_REPO` in `install.sh`, or pass `--repo`/`ATRIUM_REPO`. The
   workflow always uses `${{ github.repository }}`, and `prepare-npm-packages.ts`
   writes `repository.url` from it so it matches the repository (required by
   npm trusted publishing).
2. **Public repository**: GitHub artifact attestations and npm provenance from
   trusted publishing only work for public repositories/packages.
3. **Protect `main`**: require pull requests and the CI checks from `ci.yml`
   (check-run names `Typecheck, lint and format`, `Seam 1 and 2 tests`,
   `Seam 3 UI tests`, and `Build web and CLI binary`; job ids `quality`,
   `seams-api-mcp`, `seam-ui`, `build`) before merging; do not allow direct
   pushes or force pushes.
4. **Protect release tags**: add a tag protection rule or repository ruleset for
   `v*` so only release managers can create, move, or delete release tags. The
   workflow pushes nothing itself; a maintainer tags after CI is green.
5. **Create the `release` environment**: Settings → Environments → `release`.
   Add required reviewers (release managers), and restrict deployment branches
   and tags to the tag pattern `v*` (if you intend to use `workflow_dispatch`,
   also allow `main`, since a dispatch run's ref is the selected branch). The
   `release`, `publish-npm`, and `publish-release` jobs wait for this approval.
   npm trusted publishing requires the OIDC environment claim to be `release`.
6. **Actions settings**: leave workflow token permissions read-only by default
   (the workflow requests its write permissions per job), and allow GitHub
   Actions to mint OIDC tokens where enabled by your org policy. No npm token
   secret is needed.
7. **npm scope and trusted publishers**: the `@atrium` npm scope must exist and
   be owned by the releasing account/organization (the unscoped `atrium` package
   is already taken by a `0.0.0` placeholder, and npm scope ownership cannot be
   checked from the registry). If the scope is unavailable, choose another
   scope and update `LAUNCHER_PACKAGE`/`platformPackageName` in
   `scripts/lib/release-config.ts`, the package lookup in
   `packages/cli/launcher/atrium.js`, and the names in docs. Then configure a
   trusted publisher for each of `@atrium/cli`, `@atrium/cli-darwin-arm64`,
   `@atrium/cli-darwin-x64`, `@atrium/cli-linux-x64`, `@atrium/cli-linux-arm64`,
   and `@atrium/cli-windows-x64`:
   - npm requires npm CLI ≥ 11.5.1 and Node ≥ 22.14.0 (Node 24 in the workflow).
   - On npmjs.com → package → Settings → Trusted publishing → GitHub Actions:
     owner/user, repository, workflow filename `release.yml`, environment
     `release`, and allow `npm publish`. Or run
     `npm trust github @atrium/cli --file release.yml --repo OWNER/REPO --env release --allow-publish`
     (npm ≥ 11.15, 2FA required) once per package.
   - A new trusted publisher configuration expires if its first successful
     publish does not happen within 2 days, so configure it when you are ready
     to release. Configuration created after September 2026 defaults to staged
     publishing only; explicitly allow `npm publish`.
   - After trusted publishing works, restrict traditional token access for each
     package (npmjs.com → Settings → Publishing access → require 2FA and
     disallow tokens; revoke any old automation tokens).
   - Provenance is generated automatically for trusted publishing from a public
     repository; `--provenance` is passed explicitly in the workflow as well.
8. **First-publish bootstrap for new npm packages**: npm only lets you add a
   trusted publisher to a package that already exists, and the package name is
   not reserved until it is published. Publish a `0.0.0` placeholder for each of
   the six packages once from a maintainer machine (with 2FA):
   - Create six folders with a minimal `package.json` (`name`, `version:
     "0.0.0"`, `description`), then run `npm publish --access public` in each.
     `0.0.0` sorts below `0.1.0`, so the first workflow release still becomes
     `latest`.
   - Then add the trusted publisher for each package and let the `v0.1.0` tag
     publish the real `0.1.0` packages through OIDC. Do not use a long-lived
     `NPM_TOKEN` in the repository.

### GitLab mapping

If the repository lives on GitLab instead of GitHub, the same stages map as
follows:

| GitHub | GitLab |
| --- | --- |
| `.github/workflows/ci.yml` on PR/main | `.gitlab-ci.yml` on merge requests and the default branch |
| Protected `v*` tags + protected `release` environment with required reviewers | Protected tags + protected environment with required approvals |
| `GITHUB_TOKEN` with per-job `contents`/`actions` permissions | `CI_JOB_TOKEN` and protected variables/CI permissions |
| `gh release create --draft` / `edit --draft=false` | GitLab Releases API (`glab release create/update`) |
| `actions/attest-build-provenance` | GitLab SLSA provenance / cosign attestation for release assets |
| `actions/setup-node` + npm trusted publishing (GitHub OIDC) | `id_tokens` with audience `npm:registry.npmjs.org` + npm trusted publisher configured for GitLab CI/CD (or the GitLab package registry) |
| `gh attestation verify` | `glab` release links and GitLab provenance verification |

The scripts (`check-version`, `build-release`, `smoke-release`,
`release-metadata`, `release-notes`, `prepare-npm-packages`, `install.sh`,
`test-installer.sh`) are host-neutral and can be called from GitLab CI jobs on
the same native runners.

## Local dry run

Run these on the matching native OS (the smoke test refuses a mismatched host):

```sh
bun install --frozen-lockfile
bun run build:web
bun run check:version --tag v0.1.0
bun run scripts/build-release.ts --platform darwin-arm64 --version v0.1.0
bun run scripts/smoke-release.ts --platform darwin-arm64 --version v0.1.0 \
  --stage dist/release/atrium-v0.1.0-darwin-arm64
bun test tests/seam1/release.test.ts
```

To exercise checksums, the installer, and the smoke test against locally built
assets:

```sh
cp install.sh dist/release/install.sh
bun run scripts/release-metadata.ts --dir dist/release --tag v0.1.0 \
  --commit "$(git rev-parse HEAD)" --repo OWNER/REPO
bun run scripts/release-notes.ts --tag v0.1.0 --repo OWNER/REPO \
  --out dist/release/RELEASE_NOTES.md
bash scripts/test-installer.sh --assets dist/release --version v0.1.0
```

`prepare-npm-packages.ts --release-dir <dir> --version v0.1.0 --repository
OWNER/REPO` needs all five archives; `tests/seam1/release.test.ts` builds fake
archives for all five platforms and checks the staged manifests and launcher.

## Cutting v0.1.0

This step is done by a maintainer after all earlier work is merged and CI is
green on `main`:

```sh
git switch main && git pull
bun run check:version --tag v0.1.0
git tag -a v0.1.0 -m "Atrium v0.1.0"
git push origin v0.1.0
```

1. The tag push starts `release.yml`; the gate must pass (tag/version match,
   commit on `main`, green `ci.yml`).
2. A reviewer approves the protected `release` environment jobs: draft
   assembly/installer verification, npm publishing, and public GitHub Release
   publication.
3. The build matrix builds and smokes all five platforms, then the release job
   creates the draft and tests the installer against it, the attest job records
   provenance, the npm job publishes platform packages followed by the launcher,
   and finally the public GitHub Release is flipped to latest.
4. Verify afterwards:
   - `curl -fsSL https://github.com/OWNER/REPO/releases/download/v0.1.0/install.sh | sh -s -- --version v0.1.0`
     (or the `/releases/latest/download/install.sh` form for the latest release).
   - `gh attestation verify dist/release/atrium-v0.1.0-linux-x64.tar.gz --repo OWNER/REPO`
     and `sha256sum -c SHA256SUMS` on the downloaded assets.
   - `npm view @atrium/cli@0.1.0 version dependencies optionalDependencies repository`.

## Curl installer

`install.sh` supports macOS (arm64, x64) and Linux (x64, arm64):

```sh
# latest release
curl -fsSL https://github.com/OWNER/REPO/releases/latest/download/install.sh | sh

# pinned version into a custom folder
curl -fsSL https://github.com/OWNER/REPO/releases/download/v0.1.0/install.sh | sh -s -- \
  --version v0.1.0 --dir "$HOME/.local/bin"
```

Options / environment variables: `--version` (`ATRIUM_VERSION`, default
`latest`), `--dir` (`ATRIUM_INSTALL_DIR`, default `$HOME/.local/bin`),
`--base-url` (`ATRIUM_BASE_URL`, overrides the GitHub release download URL,
used for draft/local testing), `--repo` (`ATRIUM_REPO`), `--api-url`
(`ATRIUM_API_URL`, default `https://api.github.com`, used only to resolve
`latest`). The installer downloads the matching archive and `SHA256SUMS`,
verifies SHA-256 with `shasum` or `sha256sum`, and only then swaps the new
binary and `web/` folder into place; a checksum mismatch or missing entry leaves
any existing installation untouched. Windows uses npm or the `.zip` archive.

## Rollback and failure handling

- **Gate or build/smoke failure**: nothing is published. Fix the cause, delete
  the tag if it must be recreated (`git push origin :refs/tags/vX.Y.Z` is a
  shared-history action; release managers only), and tag again once CI is green.
- **Installer test fails**: the GitHub Release is still a draft and npm has not
  published. Fix the problem, delete the draft (`gh release delete vX.Y.Z
  --yes`; the tag is kept) and re-run the workflow for the tag. Re-running
  replaces an existing draft.
- **npm publish fails**: the GitHub Release stays a draft and no public,
  incomplete Release is left behind. Fix the cause and re-run the workflow (or
  failed jobs) for the same tag: nodes that already have that exact package
  version on npm are skipped, remaining platform packages publish first, and
  the launcher publishes last. Then `publish-release` makes the draft public.
- **GitHub Release publication fails after npm succeeded**: re-run the workflow;
  the `release` job reuses the already-published Release assets, `publish-npm`
  skips already-published exact versions, and `publish-release` flips the draft
  public. Do not delete a published Release or publish the launcher while a
  platform package is missing.
- **Bad release published**: npm unpublish is only allowed for a short window
  (72 hours, no dependent packages); otherwise `npm deprecate @atrium/cli@0.1.0
  "…"` and each platform package, and publish a patch (`v0.1.1`) from a new
  commit. Edit or mark the GitHub Release as a pre-release/draft as appropriate
  and tell users which version to install. Do not rewrite `main` history.
- **Rollback of the draft environment**: delete the draft release; the protected
  `release` environment approval simply is not granted for the next attempt if
  something is wrong.

## Scope note

Tauri desktop installers, Homebrew casks, winget, and updaters are out of scope
for v0.1.0.
