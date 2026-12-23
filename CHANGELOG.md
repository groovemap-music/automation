# Changelog

Callers pin this repository's reusable workflows and composite actions by full commit SHA. Each
version below names a reviewed revision of `main` and is tagged `vMAJOR.MINOR.PATCH` on that
revision, with this section as the tag's notes. Keep pinning the SHA: the tag only names it.

To move a pin, read every section from the version your current pin contains up to the one you
are moving to, plus `Unreleased` if you pin a newer commit, and do each **Caller action required**
first. An entry whose title ends in `(breaking)` makes a caller that changes nothing else fail.
Before 0.1.0 there are no notes. `git merge-base --is-ancestor <revision> <your pin>` tells you
whether your pin already contains a version.

## Unreleased

### `setup-tools` runs the same mise action as the workflows

`.github/actions/setup-tools` pinned `jdx/mise-action` v4.3.0 while the reusable workflows had moved
to v5.5.0, because Dependabot's `directory: /` never reads `.github/actions/`. The action now pins
v5.5.0, the same revision as the workflows, and Dependabot scans `/.github/actions/*` too, so the
pins move together. `just check` now fails when an action repository is pinned at two revisions, or
when a composite action directory is outside Dependabot's `github-actions` directories.

With v5, mise-action installs the newest mise release that is at least a day old unless the step
sets `version`; tools pinned in `.mise.toml` are unaffected. No caller action.

### The private-library token reaches only `python-libraries`

The GitHub App token is still minted with `permission-contents: read`, and the Git rewrite that
carries it now matches only `https://github.com/groovemap-music/python-libraries`, not every
github.com fetch. The `Remove private Git credentials` cleanup no longer ends in `|| true`, so a
failed removal fails the job. The operator should install the App on `python-libraries` alone with
read-only Contents. No caller action.

### Version tags and this changelog

Reviewed revisions of `main` are tagged `vMAJOR.MINOR.PATCH`, and each tag's message is that
version's section here. `just check` fails when a section's revision is missing from history, when a
tag disagrees with its section, when a breaking entry has no caller action, or when a commit marked
breaking (`!` or a `BREAKING CHANGE:` footer) does not add one. No caller action.

### Publication hygiene catches more home-path leaks (breaking)

The `Reject committed bytecode and local home paths` step now also fails on:

- a home path that ends at the user name, such as `HOME=/home/<name>` or `ENV HOME=/home/<name>`;
- a home path after a compiler or linker flag (`-I`, `-L`), or glued to a word in a log line;
- a path that only contains a `home` or `Users` directory and a name after it, such as
  `docs/home/<page>`;
- JSON with escaped slashes (`\/`);
- UTF-16 and UTF-32 text files, and UTF-16 strings inside binaries.

`http` and `https` URL paths (`https://<host>/home/<page>`) and paths that start with `./`, `../`
or `~/` still pass; other URL schemes, such as `ssh:` or `smb:`, are scanned.

**Caller action required.** A container image that sets its service user's home, such as
`ENV HOME=/home/<service>` in a `Dockerfile`, now fails. Declare the service account in
`.publication-hygiene-allowlist` with one line, before moving the pin:

```text
account: <service>
```

The name is exempt as a whole path segment, with exactly that case, in every file. A person's home
path still fails, in the same file too. Do not list the `Dockerfile` path instead: a path entry
stops checking the whole file. See `docs/interfaces.md`, "Publication hygiene".

### Release checksums, SBOM and notices are checked for content (breaking)

The release `build` job now requires `SHA256SUMS` to list every file `artifact-path` expands to, and
an `artifact-path` pattern that matches nothing fails. The SBOM must be JSON with `bomFormat` set to
`CycloneDX`, and the notice file must be JSON.

**Caller action required.** Before tagging a release, run your `release-command` and check that its
checksum file names every artifact, that the SBOM is CycloneDX JSON and that the notice file is
JSON. Fix the release recipe if not.

### Release jobs that run caller code hold no write scope (breaking)

The tag release is split into `identity`, `build`, `publish`, `publish-image`, `image` and
`image-index` jobs. Caller commands run only in jobs with `contents: read`. The caller still grants
`contents: read`, `attestations: write`, `id-token: write` and `packages: write`. The image is built
without registry credentials.

**Caller action required.** Make `artifact-path`, `checksums-path`, `notices-path` and `sbom-path`
relative to the workspace (no absolute path, leading `~`, backslash or `..` segment). Do not keep a
file named `groovemap-release-handoff.txt` at the workspace root. Every image the `Dockerfile` pulls,
including its base image, must be publicly readable; a private GHCR base image fails the build.

### Releases need a semantic-version tag on the default branch (breaking)

The release workflow refuses a tag that is not `vMAJOR.MINOR.PATCH` with an optional
`-prerelease`, such as `v1` or `v9junk`, and a tag whose commit the default branch does not contain.
It also checks that the checked-out commit is the one that triggered the release.

**Caller action required.** Tag releases only as `vMAJOR.MINOR.PATCH[-prerelease]` on a commit
already merged to the default branch. Keep the tag ruleset that restricts who may create `v*` tags
on your repository: the workflow does not replace it.

### Every declared coverage report must exist (breaking)

The new `Require declared coverage reports` step fails `validate` when any `coverage-files` entry is
missing after a successful `coverage-command`, and when any mapped browser LCOV is missing after
successful E2E commands. Before, only a run that produced no report at all failed.

**Caller action required.** Remove every `coverage-files` entry and browser LCOV mapping that your
commands no longer write, or make the commands write it again.

### Checkouts no longer keep the job token (breaking)

No checkout in either reusable workflow persists its token in `.git/config`
(`persist-credentials: false`), and the private-library GitHub App token is minted with
`contents: read` only. The release installs its `.mise.toml` tools without a tool cache.

**Caller action required.** A caller command that runs authenticated Git against its own repository
(push, or fetch of a private submodule) must supply its own credentials. A private library must
need only read access.

## v0.5.0 (2026-12-06)

Revision: `38df61b02a2982009b84a5acdb05fb4374c1d0ea`

### The multi-platform image index needs a description label (breaking)

The `image-index` job annotates the index with OCI description, source and licenses, read from the
platform images' `org.opencontainers.image.description`, `.source` and `.licenses` labels. It fails
before publishing when a platform image has no description label, or when the platform images
disagree on description, source or licenses. Single-platform releases are unchanged.

**Caller action required.** A caller with `platforms: linux/amd64,linux/arm64` sets
`LABEL org.opencontainers.image.description="..."` in its `Dockerfile`, identically for both
platforms, before moving the pin.

### Run publication hygiene locally from the pinned script

Reusable CI fetches `scripts/publication-hygiene.py` at the revision the caller pinned instead of
embedding a copy. A caller can run the same check with the `hygiene` recipe in
`docs/interfaces.md`, "Run publication hygiene locally", which caches the fetched script once per
clone. No caller action; a caller with a vendored copy of the script can delete it.

## v0.4.0 (2026-12-01)

Revision: `d55ef787d397054b781473162aa6d475a9f376d9`

### Reusable CI requires the fleet uv version (breaking)

The `Require the fleet uv version` step fails `validate` for a caller that tracks a `uv.lock` unless
`uv --version` reports uv 0.13.7 and every tracked `uv.lock` has `revision = 5`. It has no input or
opt-out; callers without a tracked `uv.lock` are unaffected.

**Caller action required.** In the change that moves the pin, set `uv = "0.13.7"` in `.mise.toml`
and in any `Dockerfile` that installs uv, run `uv lock --refresh` for a lock with an older revision,
then `uv lock --check` and `just check`. See `docs/interfaces.md`, "Fleet uv version".

### Opt-in linux/arm64 images, artifact retention and release-notes bump

- `reusable-release.yml` gains `platforms` and `arm64-runner`. The default, `linux/amd64`, is
  unchanged; `linux/amd64,linux/arm64` publishes one multi-platform index built on native runners.
- `reusable-ci.yml` gains `artifact-paths`, an optional list of extra test outputs to keep for 14
  days.
- `scripts/bump_keeping_release_notes.py` keeps hand-written `Unreleased` notes across a
  Commitizen bump; see `docs/justfile-contract.md`.
- The multi-platform index digest is read from buildx descriptor metadata.

No caller action.

## v0.3.0 (2026-10-26)

Revision: `b7d60d8b31ddf00fa1c7203fcad861cbc4103341`

### The Python policy enforces Python 3.14 (breaking)

`validate-python-policy` requires `project.requires-python` equivalent to `>=3.14,<3.15`, Ruff
`target-version = "py314"` and Mypy `python_version = "3.14"`. A Python pin in `.mise.toml` must be
`3.14.7`, or `3.14` when it pins the minor version only. Raised build, dev-tool and hatchling floors
and extra Ruff ignores now pass.

**Caller action required.** Move `pyproject.toml` and `.mise.toml` to Python 3.14 as above before
moving the pin of `validate-python-policy`.

## v0.2.0 (2026-10-24)

Revision: `b80cccb7c514b0e394cbdfc90b386ac0877370fc`

### Reusable CI rejects committed bytecode and home paths (breaking)

The `Reject committed bytecode and local home paths` step runs in `validate` for every caller, after
the secret scan. It fails on tracked `.pyc`, `.pyo` and `__pycache__` entries, and on a macOS,
Linux or Windows user-home path in any tracked file and in every file the validated commits add or
change. Generic names such as `runner`, `user` and `example` are exempt.

**Caller action required.** Remove committed bytecode and real home paths from the tracked tree
before moving the pin. A file that must keep such a path is listed, reviewed, by exact path in
`.publication-hygiene-allowlist`.

### The Python policy requires a 7-day exclude-newer window (breaking)

`validate-python-policy` requires `[tool.uv] exclude-newer = "7 days"`. Each
`[tool.uv.exclude-newer-package]` value must be an RFC 3339 UTC timestamp no later than the run,
and each key a valid PEP 508 name; an exception older than 7 days is a warning.

**Caller action required.** Add `exclude-newer = "7 days"` under `[tool.uv]`, and rewrite any
`exclude-newer-package` value that is `false`, a duration or a date as a
`YYYY-MM-DDTHH:MM:SSZ` timestamp.

### Browser E2E per project and verified Codecov uploads

- `reusable-ci.yml` gains `e2e-matrix` (default `false`), which runs each browser project in its
  own job.
- Coverage uploads install the Codecov CLI only after verifying its signed release, using the
  runner's `/usr/bin/python3.12`.

No caller action.

## v0.1.0 (2026-09-15)

Revision: `76f224f9fb3d0e9672d044bea324b3c3c9192967`

### First reviewed revision

The first revision these notes cover: `reusable-ci.yml`, `reusable-release.yml`, and the
`validate-database-fixtures` and `validate-python-policy` composite actions, with the Rust compiler
cache, BuildKit cache mounts and the Actions allowlist gate. No caller action.
