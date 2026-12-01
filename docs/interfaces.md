# Reusable interfaces

Caller repositories own build semantics. This repository owns orchestration, immutable action
selection, permission boundaries, retained evidence, and failure behavior. Every caller must pin
the selected workflow or action to a reviewed forty-character commit SHA.

## Pull-request CI

`.github/workflows/reusable-ci.yml` exposes one `validate` job, the optional per-browser-project
jobs described below, and one aggregate `result` job. The
graph never branches on the actor or event type, so a Dependabot pull request runs the same format,
lint, type, test, coverage, contract, dependency-audit, license, secret-scan, publication-hygiene,
package, install, integration, and container commands as an ordinary pull request. Optional integration and image
steps are repository capabilities, not actor-specific fallbacks.

The manifest's complete optional input set is `runner` (`ubuntu-24.04`),
`rust-compiler-cache` (`auto`), `sccache-gha-version` (empty), `image-command` (empty),
`integration-command` (empty), all four `e2e-*` commands (empty), `e2e-matrix` (`false`),
`coverage-flags` (`unit`),
`artifact-paths` (empty), `browser-coverage-mapping` (empty), `upload-codecov` (`false`),
`requires-private-library` (`false`), `private-library-client-id` (empty), and
`private-library-revision` (empty). Values in parentheses are defaults. The two optional secrets are
`PRIVATE_LIBRARY_PRIVATE_KEY` and `CODECOV_TOKEN`. The workflow requests only `contents: read` and
has no caller-visible outputs; `browser-mapping-valid` is an internal job output used by the
browser-upload job.

The caller must provide these nonblank inputs:

- `language`: `python`, `rust`, `node`, or `mixed`;
- `setup-command`: install only locked dependencies;
- `check-command`: authoritative format, lint, type, test, and contract checks;
- `coverage-command`: generate the declared XML or LCOV coverage report;
- `audit-command`, `license-command`, and `secret-scan-command`: security gates;
- `package-command` and `install-command`: build and installed-artifact smoke test; and
- `coverage-files`: newline-separated, explicit repository-relative report paths retained as a
  repository-named artifact. Empty entries, duplicates, globs, commas, absolute paths, parent
  traversal, trailing slashes, non-canonical paths, and a leading `!` are rejected before retention
  or upload. A
  leading `!` would be interpreted as an exclusion by artifact upload; `!` remains valid elsewhere
  in an otherwise canonical literal path.

`integration-command` and `image-command` are optional only when that repository has no matching
surface. Browser repositories also provide `e2e-command` and the matching `e2e-post-command`;
dependency setup and JavaScript instrumentation use the optional `e2e-setup-command` and
`e2e-instrument-command`. Post-processing and teardown run with `always()` after failed E2E or
integration execution, and coverage retention and optional Codecov upload do the same. These
evidence steps cannot turn a failed validation green: the aggregate `Required result` job remains
fail-closed.

Callers that build Rust also carry the optional compiler-cache inputs. `rust-compiler-cache` is a
three-value mode defaulting to `auto`: `auto` installs the cache for a `rust` caller only, `on`
additionally installs it for a `mixed` caller that builds Rust, and `off` disables it everywhere.
`python` and `node` callers never render the cache steps at any mode, and a `mixed` caller that
builds no Rust needs no input because `auto` already excludes it. Any other value fails the
interface validation step before the gate is evaluated, so a typo cannot silently disable the cache.

When the mode selects the cache, the workflow installs the pinned `mozilla-actions/sccache-action`
after tool provisioning and before `setup-command`, then exports `RUSTC_WRAPPER=sccache` and
`SCCACHE_GHA_ENABLED=true` through `GITHUB_ENV` so every later caller command compiles through the
cache without changing that repository's own commands. `sccache-gha-version` is empty by default
and, when set, exports `SCCACHE_GHA_VERSION` as the cache-namespace key so one caller can discard its
own entries without affecting another repository. Cache statistics run with `always()` and report
`sccache --show-stats` after validation, so a failed gate still records cache effectiveness and
cannot be turned green by the report.

Artifact retention consumes `coverage-files` with its newline-separated shape intact. After
validation, the workflow deterministically joins the same ordered paths with commas for Codecov's
`files` input. Callers therefore declare one canonical path list without relying on Codecov to
interpret a multiline scalar or on artifact upload to interpret comma-separated paths. Automatic
Codecov report search is disabled, so the generic upload contains exactly that validated comma
list even when browser reports are also present in the workspace.

`artifact-paths` is an optional newline-separated list of explicit repository-relative files or
directories, such as screenshots or `test-results/` output, that callers want kept for debugging.
It uses the same path rules as `coverage-files`: empty entries, duplicates, globs, commas, absolute
paths, parent traversal, trailing slashes, non-canonical paths, and a leading `!` fail the
`Validate extra test-artifact paths` step before any test runs. The default empty value
changes nothing. When set, the workflow copies each declared path that exists into a staging root
and uploads it as the `<repository>-artifacts-<run_id>` artifact, retained for 14 days. The
upload runs with `always()` after the stage step succeeds, so evidence is kept whether validation
passed or failed. A declared path that a failed run never produced is reported as a workflow
warning and skipped, so it cannot hide the original failure. A symlink inside a declared path
fails the staging step closed. These steps run in the Required validation job; in `e2e-matrix`
mode the per-browser jobs do not retain `artifact-paths`; they keep only their mapped LCOV and
failure-artifact evidence.
Evidence steps never turn a failed validation green.

Browser repositories that upload coverage also provide `browser-coverage-mapping` as a JSON array.
Every entry contains exactly `project`, `lcov`, and `artifacts`:

- `project` is a unique lowercase browser-project slug. Codecov receives exactly one flag derived
  as `e2e-<project>`;
- `lcov` is one unique, explicit repository-relative `.info` or `.lcov` file. Newlines, commas,
  globs, absolute paths, parent traversal, trailing slashes, non-canonical whitespace, and an
  exclusion-prefixed leading `!` are rejected; and
- `artifacts` is a nonempty array of unique, explicit repository-relative directories or files
  containing that project's traces, screenshots, videos, raw coverage, or other failure evidence.
  The same canonical literal-path rules apply, including rejection of a leading `!` while allowing
  `!` in later path segments.

The reusable workflow validates the complete mapping before browser execution and builds one
deterministic retained-path list: generic `coverage-files` first, then each project's LCOV file and
failure-artifact paths in mapping order. A path present in more than one category is retained once;
duplicate projects, duplicate mapped LCOV files, and duplicate mapped failure paths remain invalid.
It copies each existing declaration beneath a single temporary `workspace/` payload while retaining
the complete repository-relative path and records the ordered declarations in a manifest. The
artifact uploader receives that one staging root, so its least-common-ancestor normalization cannot
strip a leading path segment such as `coverage/`. Each browser matrix job downloads the root and
reconstructs the payload beneath its clean workspace before verifying that its exact mapped LCOV
path is a regular file. Although reconstruction restores every retained report for deterministic
evidence, automatic Codecov report search remains disabled and each matrix upload sends only its
one mapped LCOV under its one `e2e-<project>` flag.

Staging and reconstruction reject symlinks, paths that escape the workspace, undeclared payload
entries, duplicate manifest paths, and destination collisions. This keeps sequential browser runs
isolated: callers must write each project's failure evidence only beneath that project's mapped
paths and must not clear an earlier project's paths when starting the next project. An empty JSON
array, malformed project, newline, glob, or former multi-flag shape fails before upload. Omitting the
input remains supported for non-browser callers.

### Per-project browser E2E

By default every browser project runs inside `validate`, on one runner, under its 45-minute
limit. Browser suites that render with software WebGL are CPU-bound, so projects running side by
side on that runner slow each other down: Graph Explorer's five projects took 36.6 of the 42 minutes
of Required validation in run 40080249397. `e2e-matrix: true` gives each project its own runner.

With `e2e-matrix: true`:

- `validate` skips its four E2E steps (browser setup, instrumentation, tests and post-processing).
  Every other gate stays in `validate` unchanged, including the publication-hygiene step, the
  integration and container commands, generic coverage retention and the generic Codecov upload.
- A `browser-e2e` matrix job, shown as `Browser E2E (<project>)`, runs once per
  `browser-coverage-mapping` entry, in parallel with `validate` and with `fail-fast: false`. Each
  job first validates its own entry, so an unsafe path fails before any setup runs. It then checks
  out the repository and provisions tools, the private library and the Rust compiler cache under the
  same conditions as `validate`. It runs `setup-command`, `e2e-setup-command`,
  `e2e-instrument-command` and `e2e-command`, then `e2e-post-command` with `always()`.
- Every step in a project job sees `E2E_PROJECT` set to that entry's `project` slug. The caller's
  E2E commands must use it to set up, run and post-process only that project. For example, the
  post-processing command writes only that project's mapped LCOV. No job runs every project, so no
  job can build a report merged across projects.
- Each project job stages its mapped LCOV and failure-artifact paths with the same staging program
  as `validate`. It retains them as the `<repository>-e2e-<project>-<run_id>` artifact for 14 days
  with `if-no-files-found: error`, so a project's traces, screenshots and logs are kept even when
  its tests fail.
- `browser-codecov` waits for `validate` and every project job. It downloads the project's own
  artifact instead of the `validate` artifact, then uploads exactly as in the default mode: one
  LCOV, one `e2e-<project>` flag, automatic search disabled, and the commit metadata that
  `validate` resolved.

Every job keeps an explicit `timeout-minutes`: 45 for `validate` and for each project job, 10 for
each `browser-codecov` job, and 5 for `result`.

`Required result` requires `validate` to succeed in both modes. With `e2e-matrix: true` it also
requires the `browser-e2e` result to be `success`. GitHub reports a matrix job as failed when any
project fails or is cancelled, so one failing project fails Required result. A skipped matrix also
fails it. Without the input, the `browser-e2e` result must be `skipped`. The `browser-codecov` rule
is the same in both modes.

The mode needs `browser-coverage-mapping`. The interface step fails closed when the mapping is
missing, and the mapping already requires `e2e-command` and `e2e-post-command`. In this mode,
`coverage-files` must list only reports that `validate` produces. For example, leave out a merged
all-browser LCOV, which no job produces any more. Each project's coverage reaches Codecov through
its own flag. A caller opts in by adding `e2e-matrix: true` to the inputs of its CI call and
updating its E2E commands to read `E2E_PROJECT`. Callers that omit the input keep the same jobs and
steps: the project jobs are skipped, and Required result requires them to be skipped.

### Publication hygiene

The `Reject committed bytecode and local home paths` step runs in `validate` for every caller,
immediately after the secret scan, with no input, no condition and no network access. It exists
because CPython bytecode embeds the absolute path of the source file it was compiled from, which is
usually a developer's home directory, and neither a secret scanner nor a linter reads compiled
binaries for that. The check fails on:

- `bytecode`: a tracked `.pyc` or `.pyo` file, or any tracked path inside `__pycache__/`;
- `home-path-macos`, `home-path-linux`, `home-path-windows`: any tracked blob, text or binary,
  that contains an absolute user-home path, that is a `Users` or `home` directory at the root of
  the filesystem or of a drive letter, followed by a user name and a separator. Placeholders such as
  `/home/<name>/` or `$HOME`, and relative paths such as `docs/home/guide/`, do not match in text
  files; a binary matches anywhere because compiled formats embed paths after a length byte.
  Generic and placeholder accounts that identify no one are exempt from all three classes in text
  and binary blobs alike: `runner`, `Shared`, `user`, `username`, `you`, `yourname`, `name`, `me`
  and `example`. The list is closed, and a name is exempt only as the whole path segment and only
  with exactly this case, so `username2`, `users`, `Runner` and `example.com` still fail. This is
  a rule about the account name, not about a file, so a real leak added next to a placeholder
  is still caught.

It scans every tracked file in the checked-out worktree, and every blob that each commit in the
validated range adds or changes (against the commit's first parent; a root commit adds everything).
A file added and later deleted inside the range therefore still fails. Output names the class, the
location (`worktree` or a twelve-character commit) and the repository path, with control characters
escaped. It never prints the matched text, so the log cannot republish what it caught.

The scope follows the event:

| Event | Scope |
| --- | --- |
| `push` | the tracked tree, plus every commit in `github.event.before` to `github.event.after` |
| `pull_request` | the tracked tree, plus every commit in `pull_request.base.sha` to `pull_request.head.sha` |
| `merge_group` | the tracked tree, plus every commit in `merge_group.base_sha` to `merge_group.head_sha` |
| `schedule`, `workflow_dispatch` and any other event | the tracked tree at `HEAD` only |

The purpose is to stop new leaks reaching a repository, not to re-judge published history that no
new commit can change. An event with no commit range has no new commits to judge, so it scans the
tracked tree only: a leak that is still in the tree fails, and a leak that exists only in older
commits passes. Otherwise every scheduled or manual run of a repository with a known historical
leak would stay red until someone rewrote history.

A push range with no usable start is narrowed, never widened to all of history. When `before` is
all zeros (a new branch or the first push) or empty, or the base commit is not in the clone (for
example after a force push), the check scans the tracked tree plus the head commit's own changes
(against its first parent; a root commit adds everything) and says in its summary that earlier
history is not scanned. A range with a usable start, and a pull request, are unchanged. A range
scan on a shallow clone fails with exit status 2 instead of passing on partial evidence; the job
already checks out full history. Only `--history` scans every commit reachable from the head, and
only when passed explicitly, for an audit or a local run:

```bash
python3 scripts/publication-hygiene.py --repo <path> --history
```

Exit status is 0 when clean, 1 for findings and 2 when the check could not run.

A caller may keep a reviewed allowlist at `.publication-hygiene-allowlist` in its repository root:
one exact repository-relative path per line, `#` comment lines allowed, no globs, no absolute or
parent-traversing paths. A listed path is skipped in the worktree and in every scanned commit. The
file is empty by default. Put it under `CODEOWNERS` review, because a pull request that edits it
also changes what its own check accepts.

The script lives in `scripts/publication-hygiene.py` and is embedded verbatim in the workflow step,
because a reusable workflow cannot fetch its own revision and must not reference a mutable ref. A
behavior test fails when the two copies differ; re-embed the script with a ten-space indent after
changing it. The check reads the repository history only and never changes it.

Private Python-library access requires all three explicit inputs: `requires-private-library: true`,
`private-library-client-id`, and an immutable `private-library-revision`, plus the
`PRIVATE_LIBRARY_PRIVATE_KEY` secret. Missing credentials or an invalid revision fails before
setup. The checkout is `${GITHUB_WORKSPACE}/python-libraries`, matching the root path excluded by
consumer `.gitignore` and `.dockerignore` files. There is no source-only or dependency-update
fallback.

A thin caller has this shape; the revision is deliberately synthetic and must be replaced by the
reviewed automation commit:

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

jobs:
  required:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@0123456789abcdef0123456789abcdef01234567
    with:
      language: mixed
      setup-command: just setup
      check-command: just check
      coverage-command: just coverage
      audit-command: just audit
      license-command: just license-check
      secret-scan-command: just secret-scan
      package-command: just build
      install-command: just install-check
      e2e-setup-command: uv run playwright install --with-deps chromium
      e2e-instrument-command: node explore/scripts/instrument-coverage.mjs
      e2e-command: just e2e
      e2e-post-command: node explore/scripts/generate-coverage-report.mjs
      browser-coverage-mapping: >-
        [{"project":"chromium","lcov":"coverage/e2e/chromium/lcov.info","artifacts":["test-results/chromium","coverage/e2e/raw/chromium"]},
        {"project":"firefox","lcov":"coverage/e2e/firefox/lcov.info","artifacts":["test-results/firefox","coverage/e2e/raw/firefox"]}]
      coverage-files: |
        coverage.xml
        explore/coverage/lcov.info
        coverage/e2e/lcov.info
      coverage-flags: python,javascript,e2e,explorer
      upload-codecov: true
    secrets:
      CODECOV_TOKEN: ${{ secrets.CODECOV_TOKEN }}
```

When E2E is enabled, `e2e-post-command` is mandatory and should be safe to invoke after partial
setup or a failed test. It owns Istanbul report generation and any teardown required to flush
browser coverage. The retained artifact step uses `if-no-files-found: error`, so losing both the
ordinary and browser reports is visible even when an earlier command has already failed.
Mapped project LCOV files and failure directories are added to that retained artifact automatically;
they do not need entries in `coverage-files`. If a mapped LCOV is also a generic coverage report,
the retained-path union includes it only once while the generic Codecov upload still receives it.

Repositories that require the private library map the client ID, revision, and secret explicitly.
Infrastructure owns creating those values and making them available to dependency-update runs; if
that rollout is incomplete, those runs fail visibly with the full graph intact.

## Tag release

`.github/workflows/reusable-release.yml` refuses every event except a pushed `v`-prefixed version
tag and rejects a `repository-name` that differs from the caller. The caller's `release-command`
must build from its lock file and produce the declared artifact set, `SHA256SUMS`, locked dependency
notice, and CycloneDX SBOM. The workflow verifies every checksum, retains a repository-and-version
named artifact, and creates a GitHub build-provenance attestation. A caller that invokes the
workflow once keeps the stable `<repository-name>-<version>` artifact name. A caller with multiple
release jobs for the same tag must give each job a distinct `artifact-variant`; the resulting name
is `<repository-name>-<version>-<artifact-variant>`. Variants are lowercase hyphen-separated slugs,
so unsafe or path-like values fail before release work begins.

Its required inputs are `repository-name`, `setup-command`, `check-command`, `release-command`, and
`artifact-path`. Optional inputs and defaults are `runner` (`ubuntu-24.04`), `artifact-variant`
(empty), `checksums-path` (`dist/SHA256SUMS`), `notices-path`
(`dist/THIRD_PARTY_NOTICES.json`), `sbom-path` (`dist/sbom.json`), `publish-image` (`false`),
`image-variant` (empty), `build-context` (`.`), `dockerfile` (`Dockerfile`),
`buildkit-cache-mounts` (empty), `prepare-image-command` (empty),
`requires-private-library` (`false`), `private-library-client-id` (empty), and
`private-library-revision` (empty). `PRIVATE_LIBRARY_PRIVATE_KEY` is the only declared secret. The
workflow has no caller-visible outputs and requests `contents: read`, plus `attestations: write`,
`id-token: write`, and `packages: write` for its release evidence and optional image path.

When `publish-image` is true, the image is
`ghcr.io/<owner>/<repository-name>` or `ghcr.io/<owner>/<repository-name>-<image-variant>`. Only the
version tag is emitted. The build receives the commit-derived build date, revision, and version,
and emits BuildKit SBOM/provenance plus a registry provenance attestation. The reusable release has
no branch, schedule, floating tag, or unversioned publication path.

`buildkit-cache-mounts` is an optional JSON object mapping a BuildKit cache-mount id to its absolute
container path. A cache mount is builder-local and a hosted runner's builder starts empty, so each
mapped directory is restored from the Actions cache into `.buildkit-cache/<id>`, injected into the
named mount before the build, and extracted back afterwards. The cache key is
`buildkit-mounts-<ids>-<image-name>-<runner>-<dockerfile-hash>`, combining the sorted mount ids, the
resolved image name (including any `image-variant` suffix), the slugged `runner`, and the hash of
`dockerfile`; it falls back to the same key without the Dockerfile hash as its restore-keys prefix,
so callers that differ only in `image-variant` or `runner` never share an entry. Extraction is
skipped on an exact key hit because the stored cache already reflects that Dockerfile. Each value
must equal the `--mount=type=cache,target=` path in the caller's Dockerfile, and callers should
exclude `.buildkit-cache/` from their Docker build context. The input is empty by default, in which
case the release performs no cache or injection step and keeps the `type=gha` layer cache it already
used.

The caller is intentionally small:

```yaml
name: Release

on:
  push:
    tags: ["v*"]

jobs:
  release:
    uses: groovemap-music/automation/.github/workflows/reusable-release.yml@0123456789abcdef0123456789abcdef01234567
    with:
      repository-name: catalog-api
      setup-command: just setup
      check-command: just check
      release-command: just release-dry-run
      artifact-path: |
        dist/*.whl
        dist/SHA256SUMS
        dist/THIRD_PARTY_NOTICES.json
        dist/sbom.json
      publish-image: true
    permissions:
      attestations: write
      contents: read
      id-token: write
      packages: write
```

For example, parallel `primary` and `performance` jobs supply `artifact-variant: primary` and
`artifact-variant: performance`. They retain distinct artifacts while a repository with one release
job omits the input and preserves its existing artifact name.

Repository workflows must not add scheduled publication or an unversioned image tag around this
interface.

## Fleet uv version

Developers, CI, container builds, and Dependabot use **uv 0.13.7**. Its lock format is
`revision = 5`.

uv keeps a lock's existing revision when a relock changes nothing, but stamps its own revision
when it rewrites the lock. uv 0.12.21 writes `revision = 3`; uv 0.12.22 introduced
`revision = 5`. With callers on 0.12.5 and Dependabot on 0.13.7, developer relocks and Dependabot
updates therefore flipped that line. Replaying Dependabot lock updates with 0.13.7 reproduced its
`uv.lock` byte for byte; 0.12.5 differed in the revision line.

GitHub chooses Dependabot's uv, which ships inside its updater image, and `dependabot.yml` has no
setting for it. The fleet version therefore follows Dependabot rather than the newest uv release.
Do not try to align them with `[tool.uv] required-version`: it only makes a different uv refuse to
run and cannot change which uv Dependabot ships. Do not ignore or hand-edit lockfile differences.

A caller uses the fleet version in every place that selects uv:

```toml
# .mise.toml, used by developers and reusable CI
[tools]
uv = "0.13.7"
```

```dockerfile
# Dockerfile, when the image build installs uv
RUN pip install --no-cache-dir uv==0.13.7
```

For a caller that tracks any `uv.lock`, the `Require the fleet uv version` step of reusable CI's
`validate` job runs after tool setup and before locked installation or any other caller command
that installs or checks. It fails unless `uv --version` reports exactly the fleet version and every
tracked `uv.lock` has the fleet revision. It has no inputs or opt-out. Callers without a tracked
`uv.lock` are unaffected. The step does not inspect Dockerfiles.

### Adopting or moving the version

Callers receive the requirement when they move their reusable CI pin to a revision that contains
it. In that same change:

1. set the `.mise.toml` pin and any Dockerfile uv install to the fleet version, and run
   `mise install`;
2. if a lock has an older revision, run `uv lock --refresh`, because a plain `uv lock` keeps the
   old revision. Review the diff: with no pending dependency change, moving from revision 3 to 5
   alters only the revision line;
3. run `uv lock --check`, then `just check`.

Dependabot moves to newer uv releases on GitHub's schedule. The version it runs appears in the log
of a `uv` job among a repository's `Dependabot Updates` workflow runs:

```sh
gh run view <run-id> --repo <owner>/<repository> --log | grep 'Package manager uv'
```

A newer Dependabot uv that writes the same revision does not fail this step. A Dependabot pull
request that carries a new revision does fail it. In that case, read the version from the job log,
change `FLEET_UV_VERSION` and `FLEET_UV_LOCK_REVISION` in `.github/workflows/reusable-ci.yml` and
this section together, and have each caller repeat the adoption steps. Do not merge the Dependabot
lock by relaxing the check.

## Composite actions

`.github/actions/setup-tools` has no inputs or outputs; it installs the caller's `.mise.toml`
toolchain using the pinned mise action and its cache. `.github/actions/validate-python-policy` also
has no inputs or outputs and applies GrooveMap's shared Python configuration policy with Python
standard-library code.

The action enforces the Python 3.14 contract from the organization's Python support policy:
`project.requires-python` equivalent to `>=3.14,<3.15`, Ruff `target-version = "py314"` and Mypy
`python_version = "3.14"`. It also checks the Python pin in each `.mise.toml`: a patch pin must be
`3.14.7`, a minor-only pin must be `3.14`, and a repository that does not pin Python is unaffected.

Required build and development tools are compared by version: each must be present with a floor at
or above the policy minimum, so a Dependabot-raised floor passes while a missing tool or a lower
floor fails. A repository may add Ruff ignores beyond the shared set but must keep the shared ones.

The policy requires `[tool.uv] exclude-newer = "7 days"`. A repository may add
`[tool.uv.exclude-newer-package]` to admit one fixed release of a package that the window would
otherwise hold back. Every value must be an RFC 3339 UTC timestamp string in the form
`YYYY-MM-DDTHH:MM:SSZ`:

```toml
[tool.uv.exclude-newer-package]
example-package = "2026-10-20T00:00:00Z"
```

The validator fails `false`, durations such as `"3 days"`, local dates such as `"2026-10-20"`, and
any other value, because an exception names a release and does not opt a package out of the
window. Each key must be a valid PEP 508 package name (PEP 503 normalization only folds case and
runs of `.`, `_`, and `-`); a key with a newline, `::`, a comma, whitespace, or a leading or
trailing separator fails, and messages quote package names with `repr()`.

A timestamp later than the time of the run fails, because an exception admits a release that has
already been published; a timestamp equal to the time of the run passes. An exception more than 7
days old is stale: the global window now covers it and keeping it freezes the package. It produces a
`::warning file=pyproject.toml::` annotation rather than a failure, so unrelated CI does not break
on a date. Remove the entry when the annotation appears.

Every annotation is built by one helper that escapes the text before it reaches the runner's
workflow-command parser. In the message, `%` becomes `%25`, carriage return `%0D`, and line feed
`%0A`. In a property such as `file=`, `:` becomes `%3A` and `,` becomes `%2C` as well. Error lines
on standard error pass through the same message escaping, so no package name, path, or value can
start a new workflow-command line.

`.github/actions/validate-database-fixtures` scans the caller's `tests` directory by default and
rejects unspecced `Mock`, `MagicMock`, and `AsyncMock` construction inside pytest fixtures whose
source identifies a Neo4j, psycopg, or PostgreSQL boundary. The optional `paths` input is a
newline-separated list of repository-relative Python files or directories. The checker reports
repository-local paths and lines and runs without importing the caller's application or database
drivers. A boundary with no importable runtime interface may exempt one constructor call with a
nonempty reason on that call's source line:

```python
adapter = AsyncMock()  # groovemap-db-fixture: allow-unspecced(plugin protocol has no runtime type)
```

Do not exempt a file or fixture. Prefer `create_autospec(Interface, instance=True, spec_set=True)`,
`Mock(spec=Interface)`, or `Mock(spec_set=Interface)`. A caller can place the action immediately
before its authoritative `just check` step:

```yaml
- uses: groovemap-music/automation/.github/actions/validate-database-fixtures@<full-commit-sha>
  with:
    paths: tests
- run: just check
```

For repository-local integration, vendor the reviewed `validate.py` at an immutable revision and
invoke `python3 scripts/validate-database-fixtures.py .` from the caller's `just check` recipe. The
script defaults to `tests`; additional repository-relative paths can follow the root argument.

Composite actions declare no permissions or secrets of their own and run within the caller job's
explicit boundary. Callers reference actions through the same full-SHA
`groovemap-music/automation` path; reusable workflows inline their small setup step so they do not
contain a mutable self-reference.
