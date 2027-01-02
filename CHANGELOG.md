# Changelog

## v0.5.0 (2027-01-02)

### Release notes

#### From v0.1.0 to v0.5.0

One ordered list for a repository that pins v0.1.0. It replaces the list under v0.4.0, and you need no
older section to follow it. Steps 1 to 6 get the repository ready, step 7 moves the pin. Land step 1 in
its own pull request first; steps 2 to 8 fit in one. All of steps 1 to 6 also work while the
pin is still v0.1.0. Each step starts with who it is for; skip the ones that are not for you.

**A caller on v0.4.0 only moves the pin (step 7).** Between v0.4.0 and v0.5.0 the release workflow, the
composite actions and the shared scripts did not change, and `reusable-ci.yml` only gained two optional
inputs. Add step 8 if you publish linux/arm64. A caller on v0.2.0 or v0.3.0 follows the whole list; a
step that already holds needs no change.

1. **If a tracked file names a home directory: declare the service account.**
   - *Change:* find most candidates with `git grep -nE '/(home|Users)/'`. For a container user, such as
     `ENV HOME=/home/<service>` in a `Dockerfile`, add the line `account: <service>` to
     `.publication-hygiene-allowlist` in the repository root. Remove a person's home path. If a file must
     keep one, list its exact path instead.
   - *Why:* v0.1.0 missed a home path with nothing after the name. The scan now fails on it, on paths
     after `-I`, `-L` or a word, on `docs/home/<page>`, and on JSON-escaped, percent-encoded and UTF-16
     paths. It reads the allowlist from the base commit, so a pull request that adds the entry and also
     changes the file it exempts fails.
   - *Check:* the entry is on the default branch. After step 7, `Reject committed bytecode and local home
     paths` passes and its summary line counts your account under `declared accounts`.
2. **If you call `reusable-release.yml`: grant `contents: write`.**
   - *Change:* give every job that calls it these permissions. They belong on the job; the workflow level
     can go back to `contents: read`.

     ```yaml
     permissions:
       attestations: write
       contents: write
       id-token: write
       packages: write
     ```

   - *Why:* v0.1.0 needed only `contents: read`. The workflow now holds an optional `github-release` job
     that asks for `contents: write`. GitHub counts that job even when it is switched off, and refuses the
     whole tagged run with `startup_failure`, without a job or a log. That job runs none of your code, and
     the jobs that do run it hold only `contents: read`.
   - *Check:* after step 7, `Check caller permissions against the pinned workflows` passes in the pull
     request. If not, it names the file, the line and the missing permission.
3. **If you call `reusable-release.yml`: check your release files.**
   - *Change:* run your `release-command` and correct the recipe or the inputs until all of this holds:
     - every `artifact-path` line matches at least one file, and the checksum file lists each of those files;
     - every line of the checksum file is a full SHA-256 and a file name;
     - the SBOM is JSON with `bomFormat` set to `CycloneDX`, and the notice file is JSON;
     - `artifact-path`, `checksums-path`, `notices-path` and `sbom-path` are relative to the workspace,
       without `..`, a backslash or a leading `~`;
     - no file named `groovemap-release-handoff.txt` exists in the repository root.
   - *Why:* v0.1.0 checked only that the files were there and that the listed checksums matched. The
     release now fails on each of these, and it runs only on a tag, so pull-request CI does not warn you.
   - *Check:* with the default paths, `(cd dist && sha256sum --check --strict SHA256SUMS)` and
     `jq -e '.bomFormat == "CycloneDX"' dist/sbom.json` both succeed, and so does
     `jq empty dist/THIRD_PARTY_NOTICES.json`. Compare `SHA256SUMS` with your `artifact-path` by eye.
4. **Every caller: check your declared coverage reports.**
   - *Change:* run your `coverage-command` and look at each `coverage-files` entry, and at each `lcov` in
     `browser-coverage-mapping` after the browser tests. Remove an entry that nothing writes, or make the
     command write it.
   - *Why:* v0.1.0 failed only when no report existed at all. Now every declared report must exist and not
     be empty, `.xml` must parse, and `.info` or `.lcov` needs an `SF:` record closed by `end_of_record`.
   - *Check:* after step 7, `Require declared coverage reports` passes. If not, it names the report.
5. **If a workflow uses `groovemap-music/automation/.github/actions/setup-tools`: replace it.**
   - *Change:* call `jdx/mise-action` at the revision `reusable-ci.yml` pins, with `install: true` and
     `cache: true`.
   - *Why:* the action was removed in v0.4.0, so a moved pin cannot resolve it.
   - *Check:* `git grep -n 'actions/setup-tools' -- .github` prints nothing.
6. **Only if one of these is true of you** (rare):
   - A caller command runs authenticated Git, such as a push or a private submodule: give it its own
     credentials. Checkouts no longer leave the job token in `.git/config`.
   - A release `Dockerfile` pulls a private image: make that image public. The build no longer logs in to
     GHCR.
   - Something other than `pull_request`, `push`, `merge_group`, `workflow_dispatch` or `schedule` starts
     the workflow that calls `reusable-ci.yml`: change the trigger. Any other event now fails at once,
     because it could test the wrong commit.
   - Your checks run the shared `validate-database-fixtures`: it now also sees aliases, helpers, `patch`,
     pytest-mock and fixtures named only `session` or `pool`. Fix new findings with
     `create_autospec(...)` or `autospec=True`.
7. **Every caller: move the pin.**
   - *Change:* read the release commit from the tag, on the line that ends in `^{}`:

     ```bash
     git ls-remote https://github.com/groovemap-music/automation.git 'refs/tags/v0.5.0' 'refs/tags/v0.5.0^{}'
     ```

     Put it in every `groovemap-music/automation/...@<sha> # v0.5.0` line, workflows and actions together.
     Update your own tests, scripts and docs that name the old SHA, `# v0.1.0` or the old release
     permissions. Then run `just setup`, which fetches the shared scripts at the new pin, and `just check`.
   - *Why:* callers pin a commit, and your own pin check refuses a commit without a release tag, so a
     commit from this repository's `main` does not pass. Dependabot moves only the pin lines; add the other
     steps to its pull request.
   - *Check:* `git grep -n 8e00573c94ea` prints nothing you meant to move, and your pin check and
     `Required result` are green on the pull request.
8. **If your release sets `platforms: linux/amd64,linux/arm64` and your CI has an `image-command`: build
   arm64 in CI too.** Optional, but without it an arm64 failure shows only at the tag.
   - *Change:* add `platforms: linux/amd64,linux/arm64` next to `image-command` in the CI call, together
     with step 7 or after it. GitHub refuses the input on an older pin. A caller without an `image-command`
     leaves it out, because the combination fails.
   - *Why:* see [Reusable CI can build the image on native arm64](#reusable-ci-can-build-the-image-on-native-arm64).
   - *Check:* the pull request shows `Native linux/arm64 image build`, green and not skipped.

After the merge, tag your next release as `vMAJOR.MINOR.PATCH`, with an optional `-prerelease`, on a
commit of the default branch; any other tag or commit is refused. That first tagged run is the only full
test of steps 2 and 3, so watch it to the end.

Good to do, not required: replace a copied `publication-hygiene.py` or `bump_keeping_release_notes.py`
with the [`automation-script` recipe](docs/interfaces.md#shared-scripts-one-way-to-consume-them). A copied
bump script from v0.1.0 can repeat the previous release in your changelog when a heading under
`Unreleased` holds a version number.

Five entries that v0.2.0 marks as breaking need no work here, because v0.1.0 already enforced them: the
fleet uv version, Python 3.14, the 7-day `exclude-newer` window, the ban on committed bytecode, and the
description label on a multi-platform image.

#### Reusable CI can build the image on native arm64

CI ran `image-command` on amd64 only, while the release also builds linux/arm64, so an image that did
not compile on arm64 passed CI and left a tag without an image. `reusable-ci.yml` gains `platforms`
and `arm64-runner`, named as in `reusable-release.yml`. With `platforms: linux/amd64,linux/arm64` a
parallel `image-arm64` job runs `setup-command` and the same `image-command` on a native
`ubuntu-24.04-arm` runner, publishes nothing, and `Required result` fails unless it succeeds.

The default, `linux/amd64`, runs no new job, and no check is renamed. To turn it on, a caller that
publishes linux/arm64 moves its pin to this release and adds one line next to `image-command`:

```yaml
      image-command: just image
      platforms: linux/amd64,linux/arm64
```

In trial runs on GitHub, all nine images that were tried built and passed on `ubuntu-24.04-arm`. In the
six runs that were timed, the job took 32 to 79 seconds, next to a validation job of similar length.

`image-command` must work right after `setup-command`, because the job does not run
`package-command` or `install-command`. See
[Native arm64 image build](docs/interfaces.md#native-arm64-image-build).

### Feat

- **ci**: build the image on a native arm64 runner when a caller publishes linux/arm64

## v0.4.0 (2026-12-27)

### Release notes

#### Moving the pin to this release

Do these steps in order, in one caller repository. A caller on v0.3.0 starts at step 2, and skips steps
1 and 3 when nothing applies to it. A caller on v0.1.0 does all of them.

1. **Publication hygiene, only if a service home path is found.** If the scan finds a container home
   such as `ENV HOME=/home/<service>` in a `Dockerfile`, land `.publication-hygiene-allowlist` with
   the line `account: <service>` first, in its own pull request. On a `pull_request` event the list
   is read from the base commit, and a pull request that adds an entry together with the file it
   would exempt fails, so the entry must be on the base branch before the pin moves.
2. **Grant the release caller its permissions.** Every job that calls `reusable-release.yml` grants
   `attestations: write`, `contents: write`, `id-token: write` and `packages: write`. `contents:
   write` is needed even with `publish-github-release` off, because the called `github-release` job
   declares it, GitHub judges that job even when its `if:` skips it, and a called workflow cannot hold
   more than its caller grants; without it GitHub refuses the call with `startup_failure`. Only the
   `github-release` job holds `contents: write`; it runs no caller code. `scripts/caller-permissions.py`
   in `validate` fails a caller that grants less.
3. **Check declared coverage and checksum files.** A declared coverage report must exist, be
   non-empty, and be well-formed (a `.info` or `.lcov` report needs a closed `SF:` record), and a
   checksum file must contain only well-formed lines. See *Caller checks are stricter about coverage
   and checksums* below.
4. **Replace `setup-tools` if you use it** with `jdx/mise-action` (see below).
5. **Move the pin.** Move every `groovemap-music/automation/...@<sha> # vX.Y.Z` line in the repository
   to the v0.4.0 commit, workflows and actions together. The shared scripts (`just
   automation-script --fetch`) are fetched at the revision `reusable-ci.yml` is pinned to, so they
   move with it: run `just setup` after the change. A vendored copy of a shared script does not move;
   replace it with the recipe. A caller that fetches the bump wrapper needs this pin for the fix in
   *The release-notes bump no longer repeats the previous release*.
6. **Read the breaking entries of every release you skip**, and do what each says in the same change.
   A caller on v0.1.0 skips these:

- v0.2.0: [Publication hygiene catches more home-path leaks (breaking)](#publication-hygiene-catches-more-home-path-leaks-breaking)
- v0.2.0: [Release checksums, SBOM and notices are checked for content (breaking)](#release-checksums-sbom-and-notices-are-checked-for-content-breaking)
- v0.2.0: [Release jobs that run caller code hold no write scope (breaking)](#release-jobs-that-run-caller-code-hold-no-write-scope-breaking)
- v0.2.0: [Releases need a semantic-version tag on the default branch (breaking)](#releases-need-a-semantic-version-tag-on-the-default-branch-breaking)
- v0.2.0: [Every declared coverage report must exist (breaking)](#every-declared-coverage-report-must-exist-breaking)
- v0.2.0: [Checkouts no longer keep the job token (breaking)](#checkouts-no-longer-keep-the-job-token-breaking)
- v0.2.0: [The multi-platform image index needs a description label (breaking)](#the-multi-platform-image-index-needs-a-description-label-breaking)
- v0.2.0: [Reusable CI requires the fleet uv version (breaking)](#reusable-ci-requires-the-fleet-uv-version-breaking)
- v0.2.0: [The Python policy enforces Python 3.14 (breaking)](#the-python-policy-enforces-python-314-breaking)
- v0.2.0: [Reusable CI rejects committed bytecode and home paths (breaking)](#reusable-ci-rejects-committed-bytecode-and-home-paths-breaking)
- v0.2.0: [The Python policy requires a 7-day exclude-newer window (breaking)](#the-python-policy-requires-a-7-day-exclude-newer-window-breaking)
- v0.3.0: [A caller that grants too few permissions fails pull-request CI (breaking)](#a-caller-that-grants-too-few-permissions-fails-pull-request-ci-breaking)

   A caller on v0.3.0 skips none. Both also read this release's breaking entry, `setup-tools` is
   removed.

#### `setup-tools` is removed (breaking)

`.github/actions/setup-tools` is gone. No workflow in this repository used it: the reusable
workflows and `ci.yml` call `jdx/mise-action` directly. No GrooveMap repository referenced it either.

**Caller action required.** A workflow that uses
`groovemap-music/automation/.github/actions/setup-tools@<sha>` replaces that step with
`jdx/mise-action` at the revision `reusable-ci.yml` pins, with `install: true` and `cache: true`,
before moving the pin.

#### Optional pre-publish image test

`reusable-release.yml` accepts an optional `image-test-command` input (empty by default). When set
with `publish-image: true`, it runs once per platform image, on that platform's native runner,
after the image is built and checked and before it is handed off for publication, with
`IMAGE_REFERENCE`, `IMAGE_DIGEST`, and `IMAGE_PLATFORM` set. The image is loaded from an archive
made from the verified layout, with every blob's digest checked and the loaded layers compared with
the config, so it loads on the Docker 28 classic image store of `ubuntu-24.04` and
`ubuntu-24.04-arm`. A failing command stops the release before the image or index is pushed, and a
passing one publishes the same digests it tested. No caller action: a release without the input is
unchanged.

#### The GitHub Release job's guards cannot be switched off

`just check` now fails when a step of the opt-in `github-release` job, or the `publish` step that
records the attested file-set digest, gets a condition. It also fails when `github-release` stops
running `publish`'s handoff and checksum programs. A behaviour test runs the digest binding against
a wrong, an empty and a changed file set. No caller action.

#### The database-fixture guard sees pytest-mock and bare connection names

`validate-database-fixtures` accepted `mocker.MagicMock()` in a `neo4j_driver` fixture,
`mocker.patch('psycopg.connect')`, an unspecced fixture named `session`, and
`patch.object(neo4j.GraphDatabase, 'driver')`. A `mocker` fixture now resolves like `unittest.mock`.
A fixture named only `session`, `driver`, `pool`, `connection`, `conn`, `cursor`, `transaction` or
`tx` (mock-style affixes aside) is a database boundary unless its source names another transport,
such as RabbitMQ. `patch.object` needs a third argument to count as a replacement. Callers may see
new findings; no GrooveMap repository's `tests` directory gains one. Fix them with
`mocker.create_autospec(...)` or `mocker.patch(..., autospec=True)`.

#### Publication hygiene scans loopback URLs and percent-encoded paths

A home path in an `http` or `https` URL on this machine (`localhost`, `*.localhost`, `127.x.x.x`,
`0.0.0.0`, `[::1]`, `[::]`) now fails, as dev servers serve files under their real path. Web pages on
other hosts still pass. Text with percent escapes is also scanned decoded, so `%2Fhome%2F<name>`
fails. When a pull request adds both a finding and the allowlist entry that would exempt it, the
hint now says to land the entry in its own reviewed pull request first. A scan of the tracked trees
and full histories of all 21 GrooveMap repositories found no new finding. No caller action.

#### The release-notes bump no longer repeats the previous release

`bump_keeping_release_notes.py` let Commitizen read the hand-written `Unreleased` notes. Commitizen
takes any heading that holds a version number, such as `#### Scanned for v0.1.0 callers`, for the
latest release, so it spliced the new section into the middle of the notes and the previous release
block appeared twice. The wrapper now sets the notes aside before the bump and merges them back once
under the new version; earlier release blocks stay byte-identical. **Caller action required**: a
repository that fetches the wrapper moves its pin to the revision that carries this fix. Until then,
keep a version number out of every heading under `Unreleased`.

#### Caller checks are stricter about coverage and checksums

`sha256sum --check` in the release now runs with `--strict`, so a malformed line in a checksum file
fails, and the coverage check counts only lines that hold a full SHA-256 and a file name. A declared
coverage report must be non-empty, and well-formed when it is XML. A declared `.info` or `.lcov`
report must be UTF-8 and hold at least one `SF:` record closed by `end_of_record`. Other extensions
keep the size check. **Caller action required**: a caller whose release or CI declares a report or
checksum file that fails these checks must fix the file before moving the pin.

#### The caller-permission check reads fewer files and more spellings

`scripts/caller-permissions.py` no longer parses a workflow file that cannot name an automation
reusable workflow, so valid YAML it could not read no longer fails an unrelated caller. A file that
can still gets checked, including quoted, escaped, mixed-case and line-continued references, quoted
keys with escapes, anchors, aliases, merge keys and multi-line lists. An unreadable calling file
fails with its real reason. No caller action.

#### Browser coverage names the validate job when its commit metadata is missing

`browser-codecov` takes its commit, branch and build from `validate`'s outputs. When `validate`
stopped before recording them, the upload failed with Codecov's `Missing option --sha`, which hid the
real failure. A guard step now fails first and names the `validate` job and the empty fields. No
caller action.

#### Pinned helper downloads retry transient failures

The download of pinned helper files retried twice within seconds, so a short `raw.githubusercontent.com`
503 burst failed a release run. It now retries 429, 5xx, timeouts and refused connections with doubling
waits for about two minutes. A 404 or a checksum mismatch still fails at once. No caller action.

#### The single-platform image publisher writes a staging tag first

With `publish-image` and the default `platforms`, the publish job now pushes the verified image to
`<image>:staging-<12 hex digits>` (the first 12 hex digits of the image digest, for example
`staging-0123456789ab`) before it writes the version tag, compares the digest the registry reports with
the verified one, and writes the version tag only on a match. A mismatch fails the job before any
version tag exists. The staging tag is a second tag, not a second package version. Nothing should pull
it: use the version tag or the digest. The workflow never deletes it. After a successful release the
staging tag and the version tag are on the same digest, so GHCR lists them as one package version, and
**deleting that version deletes the released image**. Never delete a package version that also carries
a version tag. Only a version whose tags are all `staging-...`, left by a failed release, is safe to
delete. A registry cleanup rule that matches `staging-` tags and deletes package versions would delete
released images. Limit any such rule to versions whose tags are all `staging-...`, and do not delete
untagged versions either, because a tagged image index may point to them. No caller action.

#### The guide ships a tested `Automation pin` job, and its examples pass the current release

The [interface guide](docs/interfaces.md) gives a copyable, caller-owned `Automation pin` job that
fails any line naming the shared repository unless it is exactly the accepted pinned form, with
behaviour tests in `scripts/automation-pin.test.py`, and says the status check is reported as
`<caller job id> / Required result`. Every YAML caller example in the guide now declares the
permissions `caller-permissions.py` requires, and `scripts/guide-callers.py` in `just check` fails
when one does not or when the quick start does not pin the newest local tag. No caller action.

### BREAKING CHANGE

- .github/actions/setup-tools is gone; call jdx/mise-action at
the pinned revision instead.

### Feat

- **release**: test each platform image before publication

### Fix

- **release**: restore the changelog on every failed or interrupted bump
- **release**: keep version-numbered notes headings from repeating the previous release
- **ci**: name the validate job when browser coverage has no commit metadata
- **hygiene**: scan loopback URLs and percent-encoded paths, and fix the self-exempt hint
- **fixtures**: see pytest-mock and bare connection-named database fixtures
- **release**: guard every github-release step and test the digest binding
- **docs**: narrow the Automation pin match and name the required check
- **ci**: require a closed SF record in declared LCOV coverage reports
- **ci**: refuse malformed checksum lines and empty coverage reports
- **ci**: decode escapes in quoted workflow keys before reading them
- **ci**: skip workflow files that never call automation in the caller permission check
- **docs**: name release step 5 in the quick-start pin error
- **docs**: make every caller example pass the current release
- **ci**: retry transient failures when downloading pinned helper files

### Refactor

- **actions**: remove the unused setup-tools composite action

## v0.3.0 (2026-12-26)

### Release notes

Moving a caller's pin to v0.3.0: do each **Caller action required** paragraph below in the same change.
A caller that still pins v0.1.0 also needs the home-directory paragraph at the end, which is the v0.2.0
change, repeated here because it is the one that catches a container image.

#### A caller that grants too few permissions fails pull-request CI (breaking)

`validate` now runs `scripts/caller-permissions.py` for every caller. For each job in
`.github/workflows/*.yml` that calls `groovemap-music/automation/.github/workflows/<file>@<sha>`, it
fetches `<file>` at the commit that job pins and fails when the calling job grants less than the highest
level that any job of that file requests for a scope. GitHub would otherwise end the tagged run in `startup_failure`,
with no job and no log, which is how operations-toolkit v0.1.0 found out. The check names the file and
line, the missing permission and the job that asks for it.

**Caller action required.** Declare `permissions` on each calling job, in the job itself, to cover what
the pinned workflow asks for. `reusable-release.yml` asks for `attestations: write`, `contents: write`, `id-token: write` and
`packages: write` in its jobs, whether or not you publish an image or a GitHub Release, so grant them. The check refuses, rather than
guesses, in three cases, each reported with its file and line:

- a calling job with no `permissions` in the job or the workflow, because that depends on the
  repository's default token settings;
- an inline job (a job written as one line, such as `build: {uses: ...}`) or an empty job;
- a folded or literal `uses:` or `permissions:` value, such as `uses: >-`. Write the value on one line.

#### Commit-and-path allowlist entries

`.publication-hygiene-allowlist` takes a third kind of line: a full 40-character lower-case commit hash,
one space, and one exact repository-relative path, as in `<commit> docs/example.md`. It hides findings
for that path in that commit only. The worktree and every other commit are still scanned, so a leak that
a later commit adds to the same file still fails.

Prefer it to a path entry when the finding sits in published history that cannot be rewritten and the
file is still in use. A path entry stops checking the whole file in every commit and in the worktree, so
keep path entries for files that are never scanned meaningfully. A short or upper-case hash, a glob, a
trailing space or a `..` path is refused with exit status 2. A full `--history` scan fails on an entry
that matched nothing, such as a mistyped hash or a finding that has since been removed, so delete the
entry once the history is clean; a `--base` range scan never reports one. Existing entries parse
unchanged, except a path that starts with seven or more hex digits and a space, which is now read as a
commit exception.

#### Container home directories are scanned for v0.1.0 callers

Since v0.2.0 the publication-hygiene scan fails on a container home directory, such as
`ENV HOME=/home/<service>` in a `Dockerfile`. A caller that moves from v0.1.0 to v0.3.0 without reading
v0.2.0 must do the **Caller action required** from that release: declare each service account in
`.publication-hygiene-allowlist` with one line, `account: <service>`, before moving the pin. The name is
exempt as a whole path segment, with exactly that case, in every file. A person's home path still fails,
in the same file too. Do not list the `Dockerfile` path instead, because a path entry stops checking the
whole file.

### Feat

- **ci**: fail a caller that grants a shared workflow fewer permissions than it requests
- **publication-hygiene**: allow a commit-and-path exception for published findings

### Fix

- **ci**: read every spelling of a caller job, or fail naming the line

## v0.2.0 (2026-12-25)

### Release notes

Moving a caller's pin from v0.1.0 to v0.2.0: do each **Caller action required** paragraph below in
the same change, and read the `BREAKING CHANGE` entry in the commit list. Entries without one need no
caller change.

#### One way to consume a shared script: fetch it at the pinned revision

The publication-hygiene script, the database fixture checker and the release-notes bump wrapper are
now consumed one way: fetched at the revision a caller already pins `reusable-ci.yml` to. The new
`automation-script` recipe in the [interface guide](docs/interfaces.md#shared-scripts-one-way-to-consume-them)
fetches all three (`just automation-script --fetch`), records each file's SHA-256, runs it offline and
refuses a cache that no longer matches. The guide and the Justfile contract no longer tell callers to
vendor these files. A vendored copy keeps working but is deprecated; migrate by adding the recipe,
calling it instead of the copy, and deleting the copy.

#### Fork pull requests are handled on purpose

A fork pull request has no secrets, so `requires-private-library: true` already stopped it with a
generic credentials error, and `upload-codecov: true` uploaded with an empty token, the bare branch
name and `fail_ci_if_error: true`. `reusable-ci.yml` now detects a fork from the pull request's head
repository. The private-library step fails with a message telling the maintainer to push the change to
a branch of the target repository (no reduced gate is substituted). Codecov receives the
fork-qualified `owner:branch` and a missing token no longer fails the upload on forks only. The job
summary names a fork pull request. No caller change is needed; see
[Fork pull requests](docs/interfaces.md#fork-pull-requests).

#### Publication hygiene no longer lets a pull request exempt its own leak

On `pull_request` events the check read `.publication-hygiene-allowlist` from the pull request's own
tree, so a pull request that added a leak and its path to that file passed. It now reads the file
from the base commit (`--allowlist-base`, fed from `github.event.pull_request.base.sha`), warns on
every added entry, and fails when an added entry would exempt a file the same pull request adds or
changes. `push` and tag runs still read the tree's reviewed file. No caller change is needed; a
caller that adds an entry and the file it exempts in one pull request must now land the entry first.

#### Tag release can attach its files to a GitHub Release

`reusable-release.yml` kept the wheels, checksums, SBOM, and notices only as a workflow artifact for
30 days and published no release, so afterwards the attestation pointed at files nobody could
download. The new `publish-github-release` input (boolean, default `false`, so no caller changes)
adds a `github-release` job that, only for a version tag, re-verifies the attested files and attaches
exactly them to the tag's GitHub Release, idempotently. The job holds `contents: write` and nothing
else, and the calling job must grant it. Without the input the caller must publish the files within
30 days; see [docs/interfaces.md](docs/interfaces.md#github-release).

#### Reusable CI takes a `timeout-minutes` input

`reusable-ci.yml` fixed Required validation and each browser project job at 45 minutes, and a
caller was already at 42. The new `timeout-minutes` input (number, default 45, so no caller
changes) sets both limits. A value other than a whole number from 1 to 120 fails the first step of
`validate`. See [docs/interfaces.md](docs/interfaces.md#per-project-browser-e2e) for when to raise it.

#### Codecov is told the pull request's head commit

In a `pull_request` run the checkout is a temporary merge commit that the pull request never shows,
and `reusable-ci.yml` passed it to Codecov as `override_commit`, so coverage status could attach to
a commit the PR does not list. On `pull_request` events the signed-codecov metadata step now reports
`github.event.pull_request.head.sha`, passed through an env var, after checking it is a parent of the
checked-out merge commit; it fails with an `::error::` if not. Other events still report the
checked-out `HEAD`. No caller action.

#### Reusable CI refuses events it cannot test safely

`reusable-ci.yml` ran on any trigger. Under `pull_request_target`, `actions/checkout` takes the
base commit, so the pull request's code was never tested while secrets were present, and the run
reported green. The interface step now fails with an `::error::` naming the event unless it is
`pull_request`, `push`, `merge_group`, `workflow_dispatch`, or `schedule`. Every current GrooveMap
caller already uses only those triggers, so none breaks.

#### The database-fixture guard follows aliases, helpers, and `patch`

`validate-database-fixtures` accepted `Fake = MagicMock` then `Fake()`, a same-file helper that
returns `MagicMock()`, a fixture named `db_session`, and `patch('neo4j.GraphDatabase.driver')`
with no spec. It now follows module-level aliases and same-file helpers a database fixture calls,
treats `db` and `database` as database markers, and rejects a database `patch(...)` with no
`autospec`, `spec`, `spec_set`, or `new`. The docs call the guard a heuristic. Callers may see new
findings; fix them with `create_autospec(...)` or `patch(..., autospec=True)`.

#### `setup-tools` runs the same mise action as the workflows

`.github/actions/setup-tools` pinned `jdx/mise-action` v4.3.0 while the reusable workflows had moved
to v5.6.2, because Dependabot's `directory: /` never reads `.github/actions/`. The action now pins
v5.6.2, the same revision as the workflows, and Dependabot scans `/.github/actions/*` too, so the
pins move together. `just check` now fails when an action repository is pinned at two revisions, or
when a composite action directory is outside Dependabot's `github-actions` directories.

With v5, mise-action installs the newest mise release that is at least a day old unless the step
sets `version`; tools pinned in `.mise.toml` are unaffected. No caller action.

#### The private-library token reaches only `python-libraries`

The GitHub App token is still minted with `permission-contents: read`, and the Git rewrite that
carries it now matches only `https://github.com/groovemap-music/python-libraries`, not every
github.com fetch. The `Remove private Git credentials` cleanup no longer ends in `|| true`, so a
failed removal fails the job. The operator should install the App on `python-libraries` alone with
read-only Contents. No caller action.

#### Publication hygiene catches more home-path leaks (breaking)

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

#### Release checksums, SBOM and notices are checked for content (breaking)

The release `build` job now requires `SHA256SUMS` to list every file `artifact-path` expands to, and
an `artifact-path` pattern that matches nothing fails. The SBOM must be JSON with `bomFormat` set to
`CycloneDX`, and the notice file must be JSON.

**Caller action required.** Before tagging a release, run your `release-command` and check that its
checksum file names every artifact, that the SBOM is CycloneDX JSON and that the notice file is
JSON. Fix the release recipe if not.

#### Release jobs that run caller code hold no write scope (breaking)

The tag release is split into `identity`, `build`, `publish`, `publish-image`, `image` and
`image-index` jobs. Caller commands run only in jobs with `contents: read`. The caller still grants
`contents: read`, `attestations: write`, `id-token: write` and `packages: write`. The image is built
without registry credentials.

**Caller action required.** Make `artifact-path`, `checksums-path`, `notices-path` and `sbom-path`
relative to the workspace (no absolute path, leading `~`, backslash or `..` segment). Do not keep a
file named `groovemap-release-handoff.txt` at the workspace root. Every image the `Dockerfile` pulls,
including its base image, must be publicly readable; a private GHCR base image fails the build.

#### Releases need a semantic-version tag on the default branch (breaking)

The release workflow refuses a tag that is not `vMAJOR.MINOR.PATCH` with an optional
`-prerelease`, such as `v1` or `v9junk`, and a tag whose commit the default branch does not contain.
It also checks that the checked-out commit is the one that triggered the release.

**Caller action required.** Tag releases only as `vMAJOR.MINOR.PATCH[-prerelease]` on a commit
already merged to the default branch. Keep the tag ruleset that restricts who may create `v*` tags
on your repository: the workflow does not replace it.

#### Every declared coverage report must exist (breaking)

The new `Require declared coverage reports` step fails `validate` when any `coverage-files` entry is
missing after a successful `coverage-command`, and when any mapped browser LCOV is missing after
successful E2E commands. Before, only a run that produced no report at all failed.

**Caller action required.** Remove every `coverage-files` entry and browser LCOV mapping that your
commands no longer write, or make the commands write it again.

#### Checkouts no longer keep the job token (breaking)

No checkout in either reusable workflow persists its token in `.git/config`
(`persist-credentials: false`), and the private-library GitHub App token is minted with
`contents: read` only. The release installs its `.mise.toml` tools without a tool cache.

**Caller action required.** A caller command that runs authenticated Git against its own repository
(push, or fetch of a private submodule) must supply its own credentials. A private library must
need only read access.

#### The multi-platform image index needs a description label (breaking)

The `image-index` job annotates the index with OCI description, source and licenses, read from the
platform images' `org.opencontainers.image.description`, `.source` and `.licenses` labels. It fails
before publishing when a platform image has no description label, or when the platform images
disagree on description, source or licenses. Single-platform releases are unchanged.

**Caller action required.** A caller with `platforms: linux/amd64,linux/arm64` sets
`LABEL org.opencontainers.image.description="..."` in its `Dockerfile`, identically for both
platforms, before moving the pin.

#### Run publication hygiene locally from the pinned script

Reusable CI fetches `scripts/publication-hygiene.py` at the revision the caller pinned instead of
embedding a copy. A caller can run the same check with the `hygiene` recipe in
`docs/interfaces.md`, "Run publication hygiene locally", which caches the fetched script once per
clone. No caller action; a caller with a vendored copy of the script can delete it.

#### Reusable CI requires the fleet uv version (breaking)

The `Require the fleet uv version` step fails `validate` for a caller that tracks a `uv.lock` unless
`uv --version` reports uv 0.13.7 and every tracked `uv.lock` has `revision = 5`. It has no input or
opt-out; callers without a tracked `uv.lock` are unaffected.

**Caller action required.** In the change that moves the pin, set `uv = "0.13.7"` in `.mise.toml`
and in any `Dockerfile` that installs uv, run `uv lock --refresh` for a lock with an older revision,
then `uv lock --check` and `just check`. See `docs/interfaces.md`, "Fleet uv version".

#### Opt-in linux/arm64 images, artifact retention and release-notes bump

- `reusable-release.yml` gains `platforms` and `arm64-runner`. The default, `linux/amd64`, is
  unchanged; `linux/amd64,linux/arm64` publishes one multi-platform index built on native runners.
- `reusable-ci.yml` gains `artifact-paths`, an optional list of extra test outputs to keep for 14
  days.
- `scripts/bump_keeping_release_notes.py` keeps hand-written `Unreleased` notes across a
  Commitizen bump; see `docs/justfile-contract.md`.
- The multi-platform index digest is read from buildx descriptor metadata.

No caller action.

#### The Python policy enforces Python 3.14 (breaking)

`validate-python-policy` requires `project.requires-python` equivalent to `>=3.14,<3.15`, Ruff
`target-version = "py314"` and Mypy `python_version = "3.14"`. A Python pin in `.mise.toml` must be
`3.14.7`, or `3.14` when it pins the minor version only. Raised build, dev-tool and hatchling floors
and extra Ruff ignores now pass.

**Caller action required.** Move `pyproject.toml` and `.mise.toml` to Python 3.14 as above before
moving the pin of `validate-python-policy`.

#### Reusable CI rejects committed bytecode and home paths (breaking)

The `Reject committed bytecode and local home paths` step runs in `validate` for every caller, after
the secret scan. It fails on tracked `.pyc`, `.pyo` and `__pycache__` entries, and on a macOS,
Linux or Windows user-home path in any tracked file and in every file the validated commits add or
change. Generic names such as `runner`, `user` and `example` are exempt.

**Caller action required.** Remove committed bytecode and real home paths from the tracked tree
before moving the pin. A file that must keep such a path is listed, reviewed, by exact path in
`.publication-hygiene-allowlist`.

#### The Python policy requires a 7-day exclude-newer window (breaking)

`validate-python-policy` requires `[tool.uv] exclude-newer = "7 days"`. Each
`[tool.uv.exclude-newer-package]` value must be an RFC 3339 UTC timestamp no later than the run,
and each key a valid PEP 508 name; an exception older than 7 days is a warning.

**Caller action required.** Add `exclude-newer = "7 days"` under `[tool.uv]`, and rewrite any
`exclude-newer-package` value that is `false`, a duration or a date as a
`YYYY-MM-DDTHH:MM:SSZ` timestamp.

#### Browser E2E per project and verified Codecov uploads

- `reusable-ci.yml` gains `e2e-matrix` (default `false`), which runs each browser project in its
  own job.
- Coverage uploads install the Codecov CLI only after verifying its signed release, using the
  runner's `/usr/bin/python3.12`.

No caller action.

### BREAKING CHANGE

- a caller whose Dockerfile sets `ENV HOME=/home/<service>`
now fails publication hygiene. Add one line `account: <service>` to
.publication-hygiene-allowlist before moving the pin; see CHANGELOG.md.

### Feat

- **release**: add opt-in publish-github-release job
- **ci**: add a timeout-minutes input to reusable CI

### Fix

- **changelog**: restore the changelog checker that merge 48bace8 dropped
- **hygiene**: declare docs example account guide as reviewed
- **docs**: consume every shared script by fetching it at the pinned revision
- **ci**: run Codecov cleanup only when preparation started and name the interpreter requirement
- **ci**: handle fork pull requests explicitly and document them
- **ci**: send fork pull request branches to Codecov as owner:branch
- **hygiene**: read a pull request's allowlist from its base commit
- **release**: bind the GitHub Release upload to the attested file set
- **dev**: pin Python and require full history for local checks
- **ci**: pin the head-SHA metadata asset and test its selection
- **ci**: report the pull request head commit to Codecov
- **ci**: reject reusable CI runs on unsupported events
- **guard**: follow aliases and helpers in the database-fixture check
- **release**: run commitizen through mise exec in bump recipes
- **workflows**: limit the private-library Git rewrite to python-libraries and fail on cleanup errors
- **actions**: keep setup-tools on the workflows' mise-action pin
- **hygiene**: catch home paths in flags, assignments, JSON, log lines and UTF-16
- **release**: run the verification interpreter isolated from the workspace
- **release**: verify checksum coverage and SBOM/notice content, not just existence
- **release**: build without publishing rights, publish without caller code
- **release**: assert the checkout is the commit that triggered the release
- **release**: require a semver tag on a default-branch commit
- **ci**: fail when a declared coverage report was not produced
- **validate**: reject edits that switch the shipped gates off

## v0.1.0 (2026-12-16)

### Release notes

**Superseded.** Do not pin v0.1.0. It is the one release without the December gate fixes (declared coverage
reports, the release ancestry check, the pull-request allowlist base, the event allow-list and the split
release evidence job). Pin the newest release; the changelog entries above say what each move needs.

### Feat

- **release**: version automation with annotated vX.Y.Z tags
- **ci**: run publication hygiene from the pinned script, in CI and locally
- **release**: annotate the image index with the platform images' description labels
- **release**: keep hand-written release notes across the bump
- **ci**: add optional artifact-paths retention to reusable CI
- **release**: add an opt-in linux/arm64 multi-platform image path
- **ci**: run each browser E2E project in its own job behind e2e-matrix
- **ci**: reject committed bytecode and local home paths in reusable CI
- **python-policy**: require exclude-newer 7 days and validate exclude-newer-package exceptions
- **validate**: gate reusable workflows on the organization Actions allowlist
- **guard**: reject unspecced database fixtures
- **contract**: define Justfile capability vocabulary
- **release**: persist BuildKit cache mounts across image builds
- **ci**: wrap rust callers' cargo builds with the sccache compiler cache
- **ci**: upload browser coverage per project
- add reusable CI and release workflows

### Fix

- **hygiene**: cache the pinned script per clone so new worktrees find it
- **release**: read the index digest from buildx descriptor metadata
- **release**: fail the bump when a Release notes line repeats a generated entry
- **release**: keep only hand-written Unreleased notes across the bump
- **ci**: require the fleet uv version and lock revision
- **validate-python-policy**: compare tool floors by version
- **validate-python-policy**: enforce the Python 3.14 contract
- **ci**: scan only the tracked tree when the CI event has no commit range
- **ci**: exempt generic and placeholder account names from home-path patterns
- **python-policy**: reject future exclude-newer-package timestamps and escape annotations
- **ci**: fetch immutable Codecov asset history for tests
- **ci**: require verified Codecov CLI for coverage uploads
- **ci**: add isolated signed Codecov preparation assets
- **contract**: allow declared provider extensions
- **validate**: enumerate files via git so local ignores aren't scanned
- **release**: scope the BuildKit cache-mount key by image name and runner
- **release**: prevent artifact name collisions

### Refactor

- **validate**: streamline local policy checks
- **ci**: make the Rust compiler cache a tri-state auto/on/off mode
