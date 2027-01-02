# Reusable interfaces

Caller repositories own build semantics. This repository owns orchestration, immutable action
selection, permission boundaries, retained evidence, and failure behavior. Every caller must pin
the selected workflow or action to a reviewed forty-character commit SHA, followed by a
`# vX.Y.Z` comment naming the release that SHA is.

## Quick start

Save one of these as `.github/workflows/ci.yml`. Its `Required result` job is the one status check
for branch protection to require. GitHub reports it as `<caller job id> / Required result`: `ci / Required result`
for the examples below, `required / Required result` for a caller whose job is called `required`. Require
that exact name, because a required check that nothing reports blocks every pull request. Each caller passes only the required inputs and runs the recipes of the
[Justfile capability contract](justfile-contract.md), so the repository must define them. The SHA is
the commit that `v0.5.0`, the newest release, points to; validation fails when it falls behind the newest tag. Dependabot moves the SHA and the comment together (see
[Versions and caller pins](#versions-and-caller-pins)). Validation checks each caller against the
current workflow.

Python, with a Cobertura `coverage.xml`:

<!-- minimal-caller: python -->
```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions: {contents: read}
jobs:
  ci:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@c463d67870c977c4a35717f29c891af6244a6c83 # v0.5.0
    with:
      language: python
      setup-command: just setup
      check-command: just check
      coverage-command: just coverage
      audit-command: just audit
      license-command: just license-check
      secret-scan-command: just secret-scan
      package-command: just build
      install-command: just install-check
      coverage-files: coverage.xml
```

Rust, with an LCOV report (`language: rust` also turns on the `sccache` compiler cache):

<!-- minimal-caller: rust -->
```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions: {contents: read}
jobs:
  ci:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@c463d67870c977c4a35717f29c891af6244a6c83 # v0.5.0
    with:
      language: rust
      setup-command: just setup
      check-command: just check
      coverage-command: just coverage
      audit-command: just audit
      license-command: just license-check
      secret-scan-command: just secret-scan
      package-command: just build
      install-command: just install-check
      coverage-files: target/lcov.info
```

Node, with an LCOV report:

<!-- minimal-caller: node -->
```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions: {contents: read}
jobs:
  ci:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@c463d67870c977c4a35717f29c891af6244a6c83 # v0.5.0
    with:
      language: node
      setup-command: just setup
      check-command: just check
      coverage-command: just coverage
      audit-command: just audit
      license-command: just license-check
      secret-scan-command: just secret-scan
      package-command: just build
      install-command: just install-check
      coverage-files: coverage/lcov.info
```

### Stop a pull request from switching the gate off

On `pull_request` the caller's workflow file comes from the pull request. A change to `ci.yml` can
set `check-command: "true"`, delete the job, or pin a look-alike commit from a fork, and the
`Required result` check still comes back green. The gate means something only when two repository
settings hold, and this repository cannot apply either for you:

1. **A caller-owned `Automation pin` job in `ci.yml`, required by a repository ruleset.** The job is
   a plain `runs-on` job next to the `uses:` job, not inside it, so the pinned workflow never decides
   whether it runs. Add it under `jobs:` of the caller's `ci.yml`, then require the status check
   `Automation pin` next to `<caller job id> / Required result`.
2. **Required review of changes to `.github/workflows/`**, through `CODEOWNERS` and the ruleset's
   pull-request rule.

The job reads every line of `.github/workflows/*.yml` and `*.yaml`. A line that names this
repository as `<owner>/<repo>` in any letter case, or any owner's `<repo>/.github/workflows/` path (the
call to a fork), must be exactly
`uses: <owner>/<repo>/.github/workflows/<file>@<40 hex> # vX.Y.Z` (the owner and repository written
out in full, as in the examples above), and the commit must be the one that `vX.Y.Z` names in this repository's own tag
list. Anything else naming it fails: a quoted or re-cased call, a call
to a fork or look-alike repository (a fork's workflow would run code nobody here reviewed), a branch
name instead of a SHA, a missing or malformed comment. A harmless mention such as a script or document called `automation-pin`, or an image
under the organization's registry path, does not name the repository and passes. A workflow file with a carriage return also fails, because it can hide a call from line matching. A caller with no pin fails. The script builds the names from parts, so the
job's own text is not a call that it would have to reject.

<!-- automation-pin -->
```yaml
  automation-pin:
    name: Automation pin
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Every pin is the release its comment names
        run: |
          shopt -s nullglob
          o=groovemap; o+=-music; r=automa; r+=tion
          url=https://github.com/$o/$r.git
          files=(.github/workflows/*.yml .github/workflows/*.yaml)
          exact="^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]+$o/$r/\.github/workflows/[A-Za-z0-9._-]+\.ya?ml@([0-9a-f]{40}) # (v[0-9]+\.[0-9]+\.[0-9]+)[[:space:]]*$"
          pins=0 bad=0 cr=$'\r'
          for f in "${files[@]}"; do
            if [[ $(<"$f") == *"$cr"* ]]; then echo "::error::$f: carriage return; use LF"; bad=1; fi
          done
          while IFS= read -r hit; do
            rest=${hit#*:}; where="${hit%%:*}:${rest%%:*}"; text=${rest#*:}
            if [[ ! $text =~ $exact ]]; then
              echo "::error::$where: a line naming this repository must be exactly uses: <owner>/<repo>/.github/workflows/<file>@<40 hex> # vX.Y.Z"
              bad=1; continue
            fi
            sha=${BASH_REMATCH[2]} tag=${BASH_REMATCH[3]}; pins=$((pins + 1))
            if ! listed=$(git ls-remote --exit-code "$url" "refs/tags/$tag" "refs/tags/$tag^{}"); then
              echo "::error::$where: $tag is not a release tag"
              bad=1; continue
            fi
            commit=$(awk -v t="refs/tags/$tag" '$2 == t "^{}" {p = $1} $2 == t {l = $1} END {print p ? p : l}' <<<"$listed")
            if [[ $commit != "$sha" ]]; then
              echo "::error::$where: $sha is not the commit of $tag ($commit)"
              bad=1
            fi
          done < <(grep -HniE "$o/$r|$r/\.github/workflows/" "${files[@]}" || true)
          if (( pins == 0 )); then echo "::error::no pinned call found in .github/workflows"; bad=1; fi
          exit "$bad"
```

`scripts/automation-pin.test.py` cuts this job out of the guide, puts it in a synthetic `ci.yml` and runs
it against a local stand-in for this repository's tags. A correct pin (annotated or lightweight
tag) and the job's own file pass. A pin to another commit, an older release under a newer label, an
unknown tag, a missing or wrong comment, a branch, a quoted call, a re-cased call, a flow-mapping call, and a call to a fork, each placed next to a good pin, fail.
A script or document named `automation-pin`, a comment about one, and an image under the
organization's registry path pass.

*What it stops:* a pull request that re-pins the gate to an impostor, fork or older commit under a
plausible label.
*What it leaves open:* a call written with YAML escapes inside a double-quoted string (`\x67`), which line matching cannot read, and a call whose owner and repository sit on different lines; an edited `check-command` (for example `"true"`) or a deleted `Required
result` job on a correctly pinned caller, and an edit that removes the `Automation pin` job or its
requirement. Review of `.github/workflows/` is what closes those, which is why it is part of the
control and not optional. Neither the job nor the review can read what a repository's `just check`
does. The check needs the network, so it cannot run inside `just check`.

**Recommendation for GrooveMap.** Use the `Automation pin` job required by a repository ruleset,
plus required review of `.github/workflows/`. Both are available for **public repositories on the
GitHub Free plan**: rulesets (`https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets`)
(required status checks and required pull-request review) and
code owners (`https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners`)
(`CODEOWNERS` entries for `/.github/workflows/`, with the ruleset's code-owner review required).
Private repositories need a paid plan for the same settings. The owner changes, per caller
repository: add the job to `ci.yml`, add the `CODEOWNERS` entry, and in the repository ruleset require
the status checks `<caller job id> / Required result` (for example `required / Required result`) and `Automation pin` and pull-request review with code-owner
approval. Nothing in this repository applies them.

**Why not an organization ruleset.** *Require workflows to pass before merging* exists only on
GitHub Enterprise Cloud (and Enterprise Server 3.12 and later), and the required workflow must be
triggered by `pull_request`, `pull_request_target` or `merge_group`. `reusable-ci.yml` is
`workflow_call` only and has required inputs, so it can never be the required workflow itself: it
would need a separate wrapper workflow on `pull_request` that calls it with fixed inputs. That is
not offered on the organization's plan, so this guide gives no settings for it.

Add optional inputs from the tables below as the repository grows: `image-command` for a
container, `integration-command` for service-backed tests, the `e2e-*` commands and
`browser-coverage-mapping` for browser tests, and `upload-codecov: true` with the `CODECOV_TOKEN`
secret for Codecov. [Pull-request CI](#pull-request-ci) ends with a caller that uses most of them,
and [Tag release](#tag-release) shows the release caller.

### Reusable CI inputs

`.github/workflows/reusable-ci.yml`. Validation fails when this table and the workflow's declared
inputs disagree.

<!-- inputs: reusable-ci.yml -->
| input | type | required | default | purpose |
| --- | --- | --- | --- | --- |
| `language` | string | yes | — | `python`, `rust`, `node`, or `mixed` |
| `setup-command` | string | yes | — | install locked dependencies only |
| `check-command` | string | yes | — | format, lint, type, test, and contract checks |
| `coverage-command` | string | yes | — | write the reports named in `coverage-files` |
| `audit-command` | string | yes | — | audit locked dependencies for known vulnerabilities |
| `license-command` | string | yes | — | check locked dependency licenses |
| `secret-scan-command` | string | yes | — | scan source and history for secrets |
| `package-command` | string | yes | — | build the distributable package or application |
| `install-command` | string | yes | — | install and smoke-test the built artifact |
| `coverage-files` | string | yes | — | newline-separated explicit report paths; each must exist after `coverage-command` |
| `runner` | string | no | `ubuntu-24.04` | runner label for every job but `image-arm64` |
| `timeout-minutes` | number | no | `45` | whole minutes, 1 to 120, for `validate`, each browser project job and the arm64 image job; see [Per-project browser E2E](#per-project-browser-e2e) |
| `rust-compiler-cache` | string | no | `auto` | `auto`, `on`, or `off`; see [Pull-request CI](#pull-request-ci) |
| `sccache-gha-version` | string | no | empty | `SCCACHE_GHA_VERSION` cache namespace |
| `image-command` | string | no | empty | build and inspect a local container image |
| `platforms` | string | no | `linux/amd64` | `linux/amd64` or `linux/amd64,linux/arm64`; see [Native arm64 image build](#native-arm64-image-build) |
| `arm64-runner` | string | no | `ubuntu-24.04-arm` | native arm64 runner label for the arm64 image build |
| `integration-command` | string | no | empty | service-backed integration tests |
| `e2e-setup-command` | string | no | empty | install browser dependencies |
| `e2e-instrument-command` | string | no | empty | instrument JavaScript for browser coverage |
| `e2e-command` | string | no | empty | run browser end-to-end tests |
| `e2e-post-command` | string | no | empty | always-run report generation and teardown; required with `e2e-command` |
| `e2e-matrix` | boolean | no | `false` | run each browser project in its own job |
| `artifact-paths` | string | no | empty | extra files or directories to retain for 14 days |
| `coverage-flags` | string | no | `unit` | Codecov flags for the generic upload |
| `browser-coverage-mapping` | string | no | empty | JSON array of browser projects, their LCOV, and failure evidence |
| `upload-codecov` | boolean | no | `false` | also upload coverage to Codecov |
| `requires-private-library` | boolean | no | `false` | check out the private `python-libraries` repository |
| `private-library-client-id` | string | no | empty | GitHub App client ID for the private library |
| `private-library-revision` | string | no | empty | full commit SHA of the private library |

The `runner` label has image requirements: see [Supported runner images](#supported-runner-images).

<!-- secrets: reusable-ci.yml -->
| secret | required | purpose |
| --- | --- | --- |
| `PRIVATE_LIBRARY_PRIVATE_KEY` | no | GitHub App private key, with `requires-private-library` |
| `CODECOV_TOKEN` | no | Codecov upload token, with `upload-codecov` |

### Supported runner images

`runner` is a free label, and the workflow does not validate it, but only the `ubuntu-24.04` image
is tested. What each step needs from the image:

- Every job needs a Linux runner with `bash`, `git`, `curl` and `sha256sum`.
- The always-run cleanup `Remove isolated Codecov preparation` runs only when the preparation
  step started (`steps.signed-codecov.outputs.cleanup-root` is not empty), so a run with
  `upload-codecov: false` needs nothing from it.
- With `upload-codecov: true`, the publisher-verified Codecov preparation and its cleanup call
  `/usr/bin/python3.12` by absolute path. That is deliberate: the verifier runs in isolation and
  never resolves an interpreter through `PATH` or `setup-python`. An image without it fails the
  preparation step early, with an error that names the runner, before anything is created.
  `ubuntu-24.04` provides it. For another image, install Python 3.12 at that path or set
  `upload-codecov: false`.

### Tag release inputs

`.github/workflows/reusable-release.yml`. Validation fails when this table and the workflow's
declared inputs disagree.

<!-- inputs: reusable-release.yml -->
| input | type | required | default | purpose |
| --- | --- | --- | --- | --- |
| `repository-name` | string | yes | — | the caller's exact repository name, used for artifacts and images |
| `setup-command` | string | yes | — | install locked dependencies only |
| `check-command` | string | yes | — | complete source validation |
| `release-command` | string | yes | — | build artifacts, `SHA256SUMS`, notices, and SBOM without publishing |
| `artifact-path` | string | yes | — | newline-separated release files covered by checksums and provenance |
| `runner` | string | no | `ubuntu-24.04` | runner label for the build jobs |
| `artifact-variant` | string | no | empty | slug that tells apart several release jobs for one tag |
| `checksums-path` | string | no | `dist/SHA256SUMS` | checksum manifest |
| `notices-path` | string | no | `dist/THIRD_PARTY_NOTICES.json` | locked dependency notice |
| `sbom-path` | string | no | `dist/sbom.json` | CycloneDX SBOM |
| `publish-image` | boolean | no | `false` | publish a GHCR image under the version tag |
| `publish-github-release` | boolean | no | `false` | attach the verified release files to a GitHub Release for the version tag |
| `platforms` | string | no | `linux/amd64` | `linux/amd64` or `linux/amd64,linux/arm64` |
| `arm64-runner` | string | no | `ubuntu-24.04-arm` | native arm64 runner label |
| `image-variant` | string | no | empty | image name suffix |
| `build-context` | string | no | `.` | Docker build context |
| `dockerfile` | string | no | `Dockerfile` | Dockerfile path relative to the build context |
| `buildkit-cache-mounts` | string | no | empty | JSON object of BuildKit cache-mount ids and container paths |
| `prepare-image-command` | string | no | empty | stage locked build inputs in the Docker context |
| `image-test-command` | string | no | empty | test each built platform image before it is published; needs `publish-image` |
| `requires-private-library` | boolean | no | `false` | check out the private `python-libraries` repository |
| `private-library-client-id` | string | no | empty | GitHub App client ID for the private library |
| `private-library-revision` | string | no | empty | full commit SHA of the private library |

<!-- secrets: reusable-release.yml -->
| secret | required | purpose |
| --- | --- | --- |
| `PRIVATE_LIBRARY_PRIVATE_KEY` | no | GitHub App private key, with `requires-private-library` |

## Versions and caller pins

This repository publishes annotated `vX.Y.Z` tags (tag message `vX.Y.Z`), prepared by Commitizen from
conventional commits, with the generated entries in `CHANGELOG.md`. A tag is a version label for a
reviewed commit; callers still pin the commit, so the tag name is never resolved at run time:

```yaml
uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@<40-character-sha> # vX.Y.Z
```

`<40-character-sha>` is the commit that `vX.Y.Z` points to (`git rev-parse vX.Y.Z^{commit}`). Keep
the comment on every automation `uses:` line, and pin every automation workflow and action in one
caller to the same release. Dependabot `github-actions` updates read the comment, find the newer
tag, and open a pull request that moves both the SHA and the comment. The review of that pull request
is the review that the SHA rule asks for: read the `CHANGELOG.md` entries between the two versions.
Callers must pin a tag's commit and keep the comment, so that Dependabot moves them release by
release.

What a bump means for callers, while the version is below 1.0 (`major_version_zero`):

| bump | meaning | what a reviewer of the pin pull request does |
|---|---|---|
| patch (`0.1.0` to `0.1.1`) | fixes only; inputs, outputs, secrets, permissions and failure behavior are as documented | confirm CI passes |
| minor (`0.1.x` to `0.2.0`) | new optional inputs or behavior, **or a breaking interface change**: a removed or renamed input, output or secret, a new required input, wider permissions, or a changed failure mode | read the changelog, the `BREAKING CHANGE` entries and this document, and adapt the caller in the same pull request |
| major | not used before 1.0 | |

From 1.0, a breaking change is a major bump, a minor bump is backward compatible, and a patch bump
is fixes only. A commit that breaks an interface carries a `!` or a `BREAKING CHANGE:` footer, so
the changelog lists it first.

### Release procedure

Cutting a release is an operator-approved action. A developer or agent prepares it; none of them
tags or pushes without the operator's approval.

1. On a clean, up-to-date `main`, run `just bump-preview` to see the next version and its changelog.
2. Add hand-written notes under `## Unreleased` / `### Release notes` in `CHANGELOG.md` if callers
   need them (see [the Justfile contract](justfile-contract.md)).
3. Run `just bump` to write the new version into `.cz.toml` and the entry into `CHANGELOG.md`. It
   does not commit, tag, or push. Commit the result as `chore(release): prepare vX.Y.Z` in a pull
   request, and run `just check`.
4. After the pull request merges and CI is green on the merge commit, the dispatcher or the operator
   creates the annotated tag on that commit (`git tag -a vX.Y.Z -m vX.Y.Z <commit>`), and the
   operator approves pushing it. The tag is never moved or reused, and no recipe creates it.
   `just check` (`scripts/changelog.py`) accepts the release commit before it is tagged and, once the
   tag exists locally, requires it to be annotated, named as the message, and on a commit whose
   changelog and `.cz.toml` name that version.
5. Move the quick-start pins in this guide to the new tag in a follow-up pull request: every
   `@<sha> # vX.Y.Z` line of the Quick start becomes `@$(git rev-parse vX.Y.Z^{commit}) # vX.Y.Z`
   (a tag cannot be named inside the commit it labels). `just check` (`scripts/guide-callers.py`)
   fails while the Quick start pins anything but the newest local tag, and it runs
   `scripts/caller-permissions.py` over every caller example in this guide, so an example cannot grant
   less than the workflow it calls needs.
6. Open the caller pin pull requests, or let Dependabot open them.

`just setup` installs Commitizen through mise (`pipx:commitizen`, run by uv); this repository has no
Python project. `just bump-preview` and `just bump` call Commitizen through `mise exec --`, so both
run from a plain shell after `just setup`, without mise activated.

### Verifying that a pin is the release it names

Nothing in GitHub ties the `# vX.Y.Z` comment to the SHA in front of it. A pull request can pin a
commit that no tag names and still give it a plausible version label. It can also pin an impostor
commit, because GitHub resolves a `uses:` SHA across the whole fork network: a commit pushed to any
fork of this repository runs as `groovemap-music/automation/...@<sha>`. The check compares the pin
with the tag, using only this repository's own refs:

```bash
git ls-remote https://github.com/groovemap-music/automation.git \
  'refs/tags/vX.Y.Z' 'refs/tags/vX.Y.Z^{}'
```

For an annotated tag, which is what this repository publishes, the `refs/tags/vX.Y.Z^{}` line is the
commit, and the other line is the tag object. For a lightweight tag the only line is the commit. The
pin is valid only when its SHA equals that commit. No output means the tag does not exist, and the
pin fails; `git ls-remote` still exits 0 in that case unless it is given `--exit-code`. Never resolve the pinned SHA itself, with `git fetch <sha>`, `git cat-file`, or
`GET /repos/groovemap-music/automation/commits/<sha>`: those succeed for fork commits too, so they
prove nothing.

**Why `reusable-ci.yml` and `reusable-release.yml` do not run this check.** They could run it:
`job.workflow_sha` is the commit that is running, the caller's workflow file is in the checkout,
and `git ls-remote` needs no credential. The flaw is that the check would run from the pinned
commit, which is the code being checked. An impostor commit, or a commit that no release names, is
a different `reusable-ci.yml`. It need not contain the check, it can report success, and it can
publish the same `Required result` check name that the caller's ruleset requires. A pin to an older
release's commit runs that release's code too: v0.1.0's commit labeled `# v0.2.0` runs v0.1.0,
which has no such check. A check in these workflows would therefore catch only an honest mislabel
of a commit that already carries it. That would look like a control without being one, so neither
reusable workflow verifies its caller's pin, and no input, step or output claims to.

**Where the control belongs.** The check has to run from code that a pull request cannot swap by
changing the pin:

1. **A job the caller owns.** This is a plain `runs-on` job in the caller's workflow file, next to
   the `uses:` job and not inside it. It reads the caller's workflow files and runs the
   `ls-remote` comparison above for every `groovemap-music/automation` pin. The caller's ruleset
   requires it as a status check, under its own name. Running the comparison through
   `check-command` (for example from `just check`) does not count, because the pinned reusable
   workflow decides whether that command runs at all. A pull request that weakens a caller-owned
   job changes reviewed caller code, and that change shows in the diff, unlike a swapped SHA. Keep
   the workflow file and the check under `CODEOWNERS` review. The comparison needs network access,
   so it runs as a CI step, outside any `just check` that has to stay offline.
2. **Centrally, through an organization ruleset.** Where the organization's plan offers it, a
   ruleset can require a workflow from this repository, pinned to a commit the organization admins
   choose. That takes the choice of code out of the pull request. It is a change to organization
   settings, for the operator to make, and nothing in this repository makes it.

### Caller permissions

A reusable workflow can hold no more than its caller grants. When a job of the called workflow asks
for a permission the calling job lacks, GitHub refuses to start the run: it ends in
`startup_failure`, with no job and no log. It judges every job of the called workflow, including
jobs an `if:` would skip, so a caller that never publishes an image still has to grant
`packages: write` for `reusable-release.yml`. The release workflow runs only on a tag, so nothing in
the caller's pull-request CI showed the gap until the tag was pushed: `operations-toolkit` v0.1.0
produced no artifacts for that reason.

The `Check caller permissions against the pinned workflows` step runs in `validate` for every
caller, with no input and no condition, so the gap fails an ordinary pull request. It runs
`scripts/caller-permissions.py`, fetched like the publication-hygiene script from this public
repository at `job.workflow_sha`, with `python3 -I`. For each job in the caller's
`.github/workflows/*.yml` that calls `groovemap-music/automation/.github/workflows/<file>@<sha>`, it:

1. fetches `<file>` at the commit **that job pins**, so `ci.yml` and `release.yml` may pin different
   commits and each is compared with its own;
2. takes, per scope, the highest level that any job of the called workflow requests, from the job's
   own `permissions` or else the workflow's;
3. compares it with what the calling job grants: the job's own `permissions` replace the
   workflow-level block, a scope that block does not list is `none`, and `none < read < write`
   (`write` covers `read`; `read-all` and `write-all` cover every scope; `{}` grants nothing).

A calling job with no `permissions` anywhere is refused, because it would get the repository's
default token settings, which this check cannot see. A shortfall fails with the file and line of the
`uses:`, the called workflow, the calling job, the missing permission, what the job grants, and the
called job that asks. An example:

```text
ERROR .github/workflows/release.yml:14: job 'release' calls reusable-release.yml@8e00573c94ea: missing packages: write. The calling job 'release' grants attestations: write, contents: read, id-token: write; the shared workflow's job 'release' needs packages: write, and packages is none here
```

The workflow files are read with a small parser for the YAML subset they use. A flow mapping other
than a one-line `permissions` value, a quoted key, an anchor or alias, a tab indent, or a permission
level GitHub does not accept fails the check with the file and line, and is never passed over. When
the pinned workflow cannot be fetched (a network failure, or a pin that no commit of this repository
has), the step fails with a message that says so, and does not report a permission problem.

Decision: the image jobs stay in `reusable-release.yml`. A repository that publishes no image
therefore still grants `packages: write`, and `attestations: write` and `id-token: write`, which the
check now reports instead of leaving to a tag. Splitting them into an image-only workflow would give
non-image callers a smaller grant, but it moves the `publish` ordering, the shared artifact names and
`image-index` across two workflows, adds a second `uses:` job and pin to every image caller, and is a
breaking interface change for them. Those costs are larger than the grant it removes, because
`packages: write` is exercised only by jobs that run no caller code and the check removes the surprise.
Revisit it if the grant list grows or a non-image caller's reviewers object to it.

## Pull-request CI

`.github/workflows/reusable-ci.yml` exposes one `validate` job, the optional per-browser-project
jobs and the optional native arm64 image job described below, and one aggregate `result` job. The
graph never branches on the actor or event type, so a Dependabot pull request runs the same format,
lint, type, test, coverage, contract, dependency-audit, license, secret-scan, publication-hygiene,
package, install, integration, and container commands as an ordinary pull request. Optional integration and image
steps are repository capabilities, not actor-specific fallbacks.

Every input, its type and its default are in the [reusable CI inputs](#reusable-ci-inputs) table.
The two optional secrets are `PRIVATE_LIBRARY_PRIVATE_KEY` and `CODECOV_TOKEN`. The workflow requests
only `contents: read` and has no caller-visible outputs; `browser-mapping-valid` is an internal job output used by the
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

Every `coverage-files` entry must be a non-empty file once a successful `coverage-command` has run. An `.xml` report must also parse, and an `.info` or `.lcov` report must be UTF-8 text holding at least one `SF:` record closed by `end_of_record`. For any other extension only the non-empty check applies. A file that fails is reported as empty or unparseable. The
`Require declared coverage reports` step in `validate` fails the job and names each missing entry,
so one report that stops being written cannot hide behind the others. It runs after the evidence is
retained, and after the browser steps, so an entry may also be a report that `e2e-post-command`
writes. When `e2e-command` and `e2e-post-command` both succeed, every mapped LCOV must exist too.
With `e2e-matrix: true` each project job applies that rule to its own LCOV. Only the mapped
failure-artifact paths are skipped when missing. When `coverage-command` does not succeed the job
has already failed, and whatever evidence exists is retained without this check.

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

The 45-minute limit is the `timeout-minutes` input's default. Raise it (up to 120) only when a
caller's measured Required validation time stays near the limit after `e2e-matrix: true` has split
the browser projects; prefer the matrix first, because a longer limit hides a slow suite instead of
speeding it up. Callers that do not set it keep 45. The first step of `validate` fails the run for a
value that is not a whole number from 1 to 120, and the job limit itself falls back to 45 for such a
value so it never reaches GitHub as an invalid timeout.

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

Every job keeps an explicit `timeout-minutes`: the `timeout-minutes` input (default 45) for
`validate`, for each project job and for the [arm64 image job](#native-arm64-image-build), 10 for each
`browser-codecov` job, and 5 for `result`.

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

### Native arm64 image build

`validate` runs `image-command` on `runner`, which is amd64. A caller whose release sets
`platforms: linux/amd64,linux/arm64` therefore needs the same value in its CI call. Without it, an
image that does not build on arm64 passes every pull request and fails only at the tag, which then
has no image. Add one line next to `image-command`:

```yaml
name: CI
on:
  pull_request:
  push:
    branches: [main]
permissions: {contents: read}
jobs:
  required:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@<40-character-sha> # vX.Y.Z
    with:
      language: python
      setup-command: just setup
      check-command: just check
      coverage-command: just coverage
      audit-command: just audit
      license-command: just license-check
      secret-scan-command: just secret-scan
      package-command: just build
      install-command: just install-check
      image-command: just image
      platforms: linux/amd64,linux/arm64
      coverage-files: coverage.xml
```

`platforms` takes the same two values as the release input. The default, `linux/amd64`, adds no job
work. Any other value fails the interface step of `validate`, and so does the arm64 value without an
`image-command`. The pin must be a release that has the input; GitHub refuses a call that passes an
input the pinned workflow does not declare.

With the arm64 value, the `image-arm64` job, shown as `Native linux/arm64 image build`:

- runs on `arm64-runner`, in parallel with `validate`. Its first step fails unless the runner is
  native Linux ARM64, so nothing builds under emulation;
- repeats `validate`'s checkout, pinned tools, private library, Rust compiler cache and
  `setup-command`, then runs the same `image-command`, including whatever smoke test that command
  holds. Validation requires the shared steps to stay identical to `validate`'s;
- has the same `contents: read` permission and `timeout-minutes` limit as `validate`, logs in to no
  registry, and publishes and retains nothing.

`Required result` then requires the job to succeed: a failed, cancelled or skipped build fails it.
Without the arm64 value it requires the job to be skipped. Its name, and so the required check, does
not change.

What the caller must provide:

- An `image-command` that stands alone after `setup-command`. The job does not run
  `package-command` or `install-command`, so a recipe that reads their output must build it itself.
- Linux arm64 builds of every tool in `.mise.toml` and of every locked dependency that
  `setup-command` installs, and base images pinned by multi-platform index digest. The release has
  the same needs; see [Python](#python-service-repositories) and [Rust](#rust-service-repositories).

Each run costs one more runner for the time of `setup-command` plus `image-command`. It adds to the
wall-clock time only when that is longer than `validate`.

### Publication hygiene

The `Reject committed bytecode and local home paths` step runs in `validate` for every caller,
immediately after the secret scan, with no input and no condition. Its one network access is an
unauthenticated fetch of the scanning script from this public repository, at the commit of the
workflow the caller pinned (see the end of this section); the scan itself reads only the
checked-out repository. It exists
because CPython bytecode embeds the absolute path of the source file it was compiled from, which is
usually a developer's home directory, and neither a secret scanner nor a linter reads compiled
binaries for that. The check fails on:

- `bytecode`: a tracked `.pyc` or `.pyo` file, or any tracked path inside `__pycache__/`;
- `home-path-macos`, `home-path-linux`, `home-path-windows`: any tracked blob, text or binary,
  that contains an absolute user-home path, that is a `Users` or `home` directory at the root of
  the filesystem or of a drive letter, followed by a user name. The name may end at a separator or
  at the end of the token, so `HOME=/home/<name>` with nothing after the name fails like
  `/home/<name>/project` does. JSON's escaped slash (`\/`) counts as a separator.
  In a text file a POSIX home path matches wherever it starts: after a space, quote or `=`, after a
  compiler or linker flag such as `-I` or `-L`, or glued to a word in a log line. A path that
  merely contains a `home` or `Users` directory and a name after it, such as
  `docs/home/<page>` with a real page name, therefore fails too; allowlist such a file after review.
  These do not match in text: placeholders such as `/home/<name>/` or `$HOME`,
  explicitly relative paths that start with `./`, `../` or `~/`, and the path of an `http` or
  `https` URL on another host, such as `https://<host>/home/<page>`. A URL on this machine still
  fails: `localhost` or a `*.localhost` name, `127.x.x.x`, `0.0.0.0`, `[::1]` or `[::]`, with any
  port, because a dev server such as `http://localhost:<port>/@fs/home/<name>/...` serves the
  developer's own files under their real path. Every other scheme, such as `file:`, `ssh:`,
  `sftp:`, `smb:` or an editor link, names a file on some machine and still fails, and so does a
  home path in a URL's query string. Text with percent escapes is also scanned decoded, up to
  three layers deep, so `%2Fhome%2F<name>` and `C%3A%5CUsers%5C<name>` fail too. Every escape is
  decoded, so a fully encoded URL cannot pass its query string as a web page's path. As a result, a
  web URL with an encoded space or `?` before a home-shaped segment fails as well; allowlist such a
  file after review. A drive letter must not end a longer word, so the `e:` of a
  `file:` URL does not start a Windows path, but the `C:` of a `-IC:` compiler flag does.
  A text file that starts with a UTF-16 or UTF-32 byte order mark is also scanned decoded; the mark
  never stops the raw bytes from being scanned.
  A binary matches anywhere, because compiled formats embed paths after a length byte, and it is
  also scanned as UTF-16 in both byte orders at both alignments, because BOM-less UTF-16 text and
  Windows binaries store paths as two-byte characters.
  Generic and placeholder accounts that identify no one are exempt from all three classes in text
  and binary blobs alike: `runner`, `Shared`, `user`, `username`, `you`, `yourname`, `name`, `me`
  and `example`. The list is closed, and a name is exempt only as the whole path segment and only
  with exactly this case, so `username2`, `users`, `Runner` and `example.com` still fail. A
  caller adds its own service accounts, such as the user a container image runs as, by declaring
  them in its allowlist (below). This is a rule about the account name, not about a file, so a
  real leak added next to a placeholder or a declared account is still caught.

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

A caller may keep a reviewed allowlist at `.publication-hygiene-allowlist` in its repository root.
Blank lines and `#` comment lines are ignored, and every other line is one of three kinds:

- `<commit> <path>`: a full 40-character lower-case commit hash, a space, and one exact path. It
  suppresses findings for that path in that commit only. The worktree and every other commit are
  still scanned for the path, so a leak added later to a file that is still in use still fails. A
  short or upper-case hash, a path with a glob or a trailing space, and a line that is not this shape
  are refused with exit status 2. In a full `--history` scan, an entry that suppressed nothing (a
  mistyped hash or path, or a finding that no longer exists) fails the run and is named, so a stale
  entry is noticed and removed; a `--base` range scan never reports one.
- one exact repository-relative path: no globs, no absolute or parent-traversing paths. A listed
  path is skipped in the worktree and in every scanned commit, for every class.
- `account: <name>`: a service account that is not a person, such as the user a container image
  runs as (`ENV HOME=/home/<service>`). The name is exempt from the three home-path classes
  exactly like the generic accounts: as the whole path segment, with exactly the declared case,
  in every file. In a Windows path the declared name must end where a profile name ends, so
  `<name> Smith` still fails. A person's home path in the same file still fails. The name may not contain
  whitespace, a separator or a placeholder character, and may not be only dots.

Prefer `account:` to a path entry when the finding is a service account, because a path entry
stops checking the whole file. Prefer `<commit> <path>` to a path entry when the finding sits in
published history that cannot be rewritten and the file is still in use. Use a bare path only for a
file that is never scanned meaningfully, such as a fixture that must contain a home path. The file is
empty by default.

A pull request cannot exempt its own findings. On `pull_request` events the step passes
`--allowlist-base <base sha>` (the base commit comes from `github.event.pull_request.base.sha`
through the step's environment), and the script reads `.publication-hygiene-allowlist` from that
commit with `git show`, not from the pull request's tree. A base commit without the file has an
empty allowlist. So entries a pull request adds do not apply to that pull request:

- Each added entry, path or `account:`, prints a `::warning` annotation that names it.
- A finding the added entries would exempt fails the check when the pull request adds or changes
  that file, with the note "exempted only by an allowlist entry this pull request adds". The hint
  then says to land the allowlist entry in its own reviewed pull request first and rebase onto it,
  not to add the entry the pull request already adds.
- A finding in a file the pull request does not change, which the added entry exempts, only
  warns, so a reviewer can accept an existing reviewed leak.

On `push` (the default branch, tags) and `merge_group` events the script reads the tree's own
allowlist, because the pull request that wrote it has been reviewed. A base that is named but
missing locally fails the check (exit status 2) instead of falling back to the tree's file.
`CODEOWNERS` review of the file stays advisable, but the check no longer depends on it.

The only copy of the logic is `scripts/publication-hygiene.py`. The step fetches that file from
this public repository at `job.workflow_sha`, the commit of the reusable workflow the caller pinned,
into a new directory under `RUNNER_TEMP`, and runs it with `python3 -I`. A revision that is not a
full commit SHA, or a failed fetch, fails the step. The fetch needs no credential. The check reads
the repository history only and never changes it.

### Run publication hygiene locally

The one supported local route is a pinned-SHA fetch recipe. Add it to the caller's `Justfile`
unchanged and declare `hygiene` as a
[repository extension](justfile-contract.md#repository-specific-extensions):

<!-- publication-hygiene-recipe -->
```just
# CI's required publication-hygiene step, at the revision this repository pins reusable-ci.yml to.
hygiene *args:
    #!/usr/bin/env bash
    set -euo pipefail
    set -- {{args}}
    pin="$(cat .github/workflows/*.yml | sed -nE 's#^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]*groovemap-music/automation/\.github/workflows/reusable-ci\.yml@([^[:space:]]+).*#\2#p' | sort -u)"
    if [[ ! "$pin" =~ ^[0-9a-f]{40}$ ]]; then
      echo "ERROR .github/workflows/*.yml must pin reusable-ci.yml to exactly one full commit SHA" >&2
      exit 2
    fi
    cache="$(git rev-parse --git-common-dir)/publication-hygiene"
    script="$cache/$pin.py"
    if [[ "${1:-}" == --fetch ]]; then
      if [[ ! -s "$script" ]]; then
        mkdir -p "$cache"
        work="$(mktemp -d "$cache/fetch.XXXXXX")"
        trap 'rm -rf "$work"' EXIT
        git init --quiet --bare "$work/source"
        git --git-dir="$work/source" fetch --quiet --depth=1 --no-tags https://github.com/groovemap-music/automation.git "$pin"
        git --git-dir="$work/source" show "$pin:scripts/publication-hygiene.py" > "$work/script.py"
        mv "$work/script.py" "$script"
      fi
      exit 0
    fi
    if [[ ! -s "$script" ]]; then
      echo "ERROR publication hygiene for $pin is not fetched; run: just hygiene --fetch" >&2
      exit 2
    fi
    exec python3 -I -B "$script" "$@"
```

Wire it in two places, so that `setup` does the only network access and `check` stays offline:

```just
setup:
    just hygiene --fetch
    # ...the repository's other setup commands

check: && (hygiene "--base" "origin/main")
    # ...the repository's other checks
```

- **Same script and allowlist.** The recipe runs the file CI runs, from the repository root, so it
  reads the same `.publication-hygiene-allowlist` and takes the same `--base`, `--head`,
  `--history`, `--repo` and `--allowlist` arguments, and `--allowlist-base` to reproduce a pull request run.
- **Range.** `--base origin/main` scans the tracked tree plus every commit not yet on `origin/main`,
  so a leak that a later commit removed still fails. Without a local `origin/main` it narrows to the
  head commit, as CI does for an unavailable base. To reproduce one CI run, pass that event's
  `--base` and `--head`.
- **Pins move together.** The recipe reads the SHA from the workflow's `uses:` line; there is no
  second pin to update. After a pin change, run `just setup`. Until then the recipe exits `2`
  instead of running an older revision. Workflows that pin different `reusable-ci.yml` revisions
  also exit `2`.
- **One cache per clone.** The script is cached in the clone's common Git directory
  (`git rev-parse --git-common-dir`), under `publication-hygiene/<pin>.py`, so the main checkout
  and every linked worktree of that clone share it. A worktree created later, such as the
  throwaway checkout a validation tool adds with `git worktree add`, finds the script that any
  worktree's `setup` fetched for the same pin, and runs offline without running `setup` itself.
  Each fetch works in its own temporary directory and renames the finished file into place, so
  concurrent fetches from several worktrees do not collide, and a failed fetch leaves nothing
  behind. Caches from earlier revisions of this recipe, under a worktree's own Git directory, are
  no longer read; run `just setup` once after adopting this revision.
- **Clean-checkout validators.** A tool that validates in a fresh worktree of a clone that has
  never fetched the current pin (for example, right after a change to the pin) can run
  `just hygiene --fetch` as a provisioning step before the check. Once that pin is cached, the
  fetch makes no network request. The check itself never fetches.
- **Vendored copies are deprecated.** A caller with a vendored `scripts/publication-hygiene.py` and
  its pin file keeps working, but replaces both with this recipe; see
  [Shared scripts](#shared-scripts-one-way-to-consume-them).

A fetch recipe was chosen over the alternatives. A vendored copy (deprecated) needs a second pin and a manual
file update on every move. A shared pre-commit hook has its own `rev` that can drift from the
workflow pin, runs only where it is installed, and adds a tool most callers do not use. A `just`
import cannot fetch a remote file. The recipe's own text is the only thing a caller copies, and it
holds no scanning logic. `scripts/publication-hygiene.test.py` runs this documented recipe and the
workflow step against the same repositories and fails when their results differ.

Private Python-library access requires all three explicit inputs: `requires-private-library: true`,
`private-library-client-id`, and an immutable `private-library-revision`, plus the
`PRIVATE_LIBRARY_PRIVATE_KEY` secret. Missing credentials or an invalid revision fails before
setup. The checkout is `${GITHUB_WORKSPACE}/python-libraries`, matching the root path excluded by
consumer `.gitignore` and `.dockerignore` files. There is no source-only or dependency-update
fallback. The GitHub App token is minted with `permission-contents: read` only, for the `python-libraries` repository only. Its Git rewrite
covers `https://github.com/groovemap-music/python-libraries` and no other github.com URL, and the
rewrite is removed from the global Git configuration when the job ends; a cleanup failure fails the
job. The operator must install the GitHub App on `python-libraries` alone with read-only Contents.

No checkout in either reusable workflow persists its token in `.git/config`
(`persist-credentials: false`). A caller command that needs authenticated Git against its own
repository must supply its own credentials; the private library is reached through the App token
above.

Each caller command runs verbatim as its own step, with `shell: bash` (`-eo pipefail`), no
condition, and no `continue-on-error`, so a failing command always fails Required validation.

A thin caller has this shape; the revision is deliberately synthetic and must be replaced by the
reviewed automation commit:

```yaml
name: CI

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  required:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@0123456789abcdef0123456789abcdef01234567 # vX.Y.Z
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
browser coverage. The staging step fails when no declared path exists at all, even after an earlier
command has already failed; after successful producers, `Require declared coverage reports` also
fails on any single missing report.
Mapped project LCOV files and failure directories are added to that retained artifact automatically;
they do not need entries in `coverage-files`. If a mapped LCOV is also a generic coverage report,
the retained-path union includes it only once while the generic Codecov upload still receives it.

Repositories that require the private library map the client ID, revision, and secret explicitly.
Infrastructure owns creating those values and making them available to dependency-update runs; if
that rollout is incomplete, those runs fail visibly with the full graph intact.

### Shared scripts: one way to consume them

Three scripts in this repository are meant to run in a caller: `scripts/publication-hygiene.py`,
`.github/actions/validate-database-fixtures/validate.py` (the fixture checker) and
`scripts/bump_keeping_release_notes.py` (the bump wrapper). There is one supported way to consume
each: **fetch it at the pinned revision**. Do not copy the file into the caller.

- **Same pin as CI.** The revision is the one the caller's workflows already pin `reusable-ci.yml`
  to, so there is no second pin to maintain. A pin that is not one full commit SHA, or workflows that
  pin two revisions, exit `2`.
- **Integrity.** The fetch asks for that exact commit, so the bytes are the ones the pin names. The
  recipe records the SHA-256 of the fetched file next to it and refuses to run a cached file whose
  digest no longer matches. The `uses:` form of the fixture checker below is the same mechanism run
  by GitHub: the action is resolved at a full commit SHA.
- **Offline `check`.** Only `--fetch` uses the network. It works in a temporary directory and renames
  the finished file into place, so a failed fetch leaves nothing behind. The cache is under the
  clone's common Git directory (`git rev-parse --git-common-dir`), in `automation-scripts/<pin>/`,
  shared by every worktree of the clone. After a pin change run `just setup`; until then the recipe
  exits `2` instead of running an older revision.

<!-- automation-script-recipe -->
```just
# A shared automation script, fetched at the revision this repository pins reusable-ci.yml to.
# Names: publication-hygiene, validate-database-fixtures, bump-keeping-release-notes.
#   just automation-script --fetch            fetch all three (network)
#   just automation-script <name> [args...]   run one with python3 (offline)
#   just automation-script --path <name>      print the cached file's path (offline)
automation-script *args:
    #!/usr/bin/env bash
    set -euo pipefail
    set -- {{args}}
    names=(publication-hygiene validate-database-fixtures bump-keeping-release-notes)
    source_path() {
      case "$1" in
        publication-hygiene) echo scripts/publication-hygiene.py ;;
        validate-database-fixtures) echo .github/actions/validate-database-fixtures/validate.py ;;
        bump-keeping-release-notes) echo scripts/bump_keeping_release_notes.py ;;
        *) echo "ERROR unknown shared script: $1" >&2; exit 2 ;;
      esac
    }
    digest() { python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1"; }
    shopt -s nullglob
    workflows=(.github/workflows/*.yml)
    pin="$(cat /dev/null ${workflows[@]+"${workflows[@]}"} | sed -nE 's#^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]*groovemap-music/automation/\.github/workflows/reusable-ci\.yml@([^[:space:]]+).*#\2#p' | sort -u)"
    if [[ ! "$pin" =~ ^[0-9a-f]{40}$ ]]; then
      echo "ERROR .github/workflows/*.yml must pin reusable-ci.yml to exactly one full commit SHA" >&2
      exit 2
    fi
    cache="$(cd "$(git rev-parse --git-common-dir)" && pwd)/automation-scripts/$pin"
    if [[ "${1:-}" == --fetch ]]; then
      mkdir -p "$cache"
      work="$(mktemp -d "$cache/fetch.XXXXXX")"
      trap 'rm -rf "$work"' EXIT
      git init --quiet --bare "$work/source"
      git --git-dir="$work/source" fetch --quiet --depth=1 --no-tags https://github.com/groovemap-music/automation.git "$pin"
      for name in "${names[@]}"; do
        if [[ ! -s "$cache/$name.py" || ! -s "$cache/$name.py.sha256" ]]; then
          git --git-dir="$work/source" show "$pin:$(source_path "$name")" > "$work/$name.py"
          digest "$work/$name.py" > "$work/$name.py.sha256"
          mv "$work/$name.py.sha256" "$cache/$name.py.sha256"
          mv "$work/$name.py" "$cache/$name.py"
        fi
      done
      exit 0
    fi
    mode=run
    if [[ "${1:-}" == --path ]]; then mode=path; shift; fi
    name="${1:-}"
    [[ -n "$name" ]] || { echo "ERROR a shared script name is required" >&2; exit 2; }
    shift
    source_path "$name" >/dev/null
    script="$cache/$name.py"
    if [[ ! -s "$script" || ! -s "$script.sha256" ]]; then
      echo "ERROR $name for $pin is not fetched; run: just automation-script --fetch" >&2
      exit 2
    fi
    if [[ "$(digest "$script")" != "$(cat "$script.sha256")" ]]; then
      echo "ERROR cached $name does not match its recorded SHA-256; delete $cache and run: just automation-script --fetch" >&2
      exit 2
    fi
    if [[ "$mode" == path ]]; then echo "$script"; exit 0; fi
    exec python3 -I -B "$script" "$@"
```

Declare `automation-script` as a
[repository extension](justfile-contract.md#repository-specific-extensions), add
`just automation-script --fetch` to `setup`, and call the scripts from recipes:

```just
setup:
    just automation-script --fetch

check:
    just automation-script validate-database-fixtures . tests

bump:
    uv run python "$(just automation-script --path bump-keeping-release-notes)"
    uv lock
```

`publication-hygiene` also has its own [`hygiene` recipe](#run-publication-hygiene-locally), which
adds the range handling for `just check`; both fetch that script at the same pin.

**Vendored copies are deprecated.** A caller that copied `scripts/publication-hygiene.py`,
`scripts/bump_keeping_release_notes.py` or the fixture checker keeps working, because nothing here
changes those files' behavior, but each copy needs a manual update on every pin move and nothing
checks that it is unmodified. To migrate in one step: add the recipe above, add the `--fetch` line to
`setup`, replace the recipe's call to the copy with the call shown, and delete the copy and any pin
file for it.

### Fork pull requests

A pull request whose head repository differs from the repository it targets is a fork pull
request. GitHub withholds every secret from it and gives it a read-only token, so
`PRIVATE_LIBRARY_PRIVATE_KEY` and `CODECOV_TOKEN` are both empty. The workflow runs on the
`pull_request` event only: it never uses `pull_request_target`, and it exposes no secret to the code
of a fork. The `validate` job detects a fork from `github.event.pull_request.head.repo.full_name`
(passed through an environment variable) and prints a "Fork pull request" note in the job summary.

| Part of the gate | On a fork pull request |
| --- | --- |
| Format, lint, type, test, coverage, audit, license, secret-scan, hygiene, package, install and container commands | Run as usual |
| Retained coverage and test artifacts | Retained as usual |
| `requires-private-library: true` | **Fails** at the interface step with `::error::this fork pull request cannot run the full gate`. No reduced gate is substituted, so the check is never green for work that did not run. A maintainer reviews the change, then pushes it to a branch of the target repository so the full gate runs with secrets |
| `upload-codecov: true` | Uploads without a token. Codecov accepts a tokenless upload for a public repository's fork pull request when the branch is `owner:branch`, so the branch sent is the fork owner and the branch name, for example `contributor:feature/x`. A failed upload does not fail the check, because the missing token is expected; for every other run the upload still fails the check |
| Browser E2E and browser Codecov uploads | Run as usual; the browser uploads follow the same tokenless rule |

The commit, pull request number, repository and run reported to Codecov are the same as for any pull
request. The `owner:branch` name keeps a fork's branch from being reported as a branch of the target
repository that happens to share its name. Reusable workflow callers need no input to get this
behavior.

## Tag release

`.github/workflows/reusable-release.yml` refuses every event except a pushed semantic-version tag
(`vMAJOR.MINOR.PATCH` with an optional `-prerelease`; `v1`, `v9junk` and `v0-do-not-ship` are
refused), refuses a tag whose commit is not reachable from the repository's default branch, and
rejects a `repository-name` that differs from the caller. The caller's `release-command`
must build from its lock file and produce the declared artifact set, `SHA256SUMS`, locked dependency
notice, and CycloneDX SBOM. The workflow verifies every checksum (`sha256sum --check --strict`, so a line that is not a full 64-hex SHA-256 and a file name fails), requires `SHA256SUMS` to list every
file `artifact-path` expands to (a pattern that matches nothing fails), requires the SBOM to be JSON with
`bomFormat` of `CycloneDX` and the notice file to be JSON, retains a repository-and-version
named artifact, and creates a GitHub build-provenance attestation. A caller that invokes the
workflow once keeps the stable `<repository-name>-<version>` artifact name. A caller with multiple
release jobs for the same tag must give each job a distinct `artifact-variant`; the resulting name
is `<repository-name>-<version>-<artifact-variant>`. Variants are lowercase hyphen-separated slugs,
so unsafe or path-like values fail before release work begins.

Required control: the workflow's ancestry check stops a tag on an unmerged commit, but anyone who
can push a tag can still trigger it, so infrastructure must also keep a tag ruleset on every
caller repository that restricts who may create `v*` tags. The workflow treats that ruleset as a
second, required layer and does not replace it.

Every input, its type and its default are in the [tag release inputs](#tag-release-inputs) table.
`PRIVATE_LIBRARY_PRIVATE_KEY` is the only declared secret. The
workflow has no caller-visible outputs (its `identity` job outputs only feed its own jobs). The
caller grants `attestations: write`, `contents: write`, `id-token: write`, and `packages: write`, as
in the example below, because GitHub judges every job of the called workflow, including `github-release` when it is not opted in. No job that runs caller code receives any of the four write scopes. Its
checkouts do not persist the job token, and it installs the `.mise.toml` tools fresh (`cache:
false`) instead of restoring a tool cache that another ref wrote.

### Job graph and permissions

`setup-command`, `check-command`, `release-command`, `prepare-image-command`, and
`image-test-command` run the caller's
code and every dependency it installs. The workflow therefore splits each release into jobs that
build and jobs that publish, and declares `permissions: {}` at the top so each job states its own:

| Job | Permissions | Runs caller code | Does |
| --- | --- | --- | --- |
| `identity` | none | no | Validates the tag, repository name, variants, platforms, and release paths, and computes the artifact and image names every later job uses. |
| `build` | `contents: read` | yes | Checks out the tag, refuses a commit off the default branch, runs the three commands, verifies checksums, notices, and SBOM, and hands the release files to `publish` as a one-day artifact. With the default `platforms`, it also builds the image as a local OCI layout, without pushing it, and hands that off too. |
| `publish` | `attestations: write`, `contents: read`, `id-token: write` | no | Downloads the handed-off files into the workspace, checks that they came from this release's `build` job, verifies them again with the same checksum program, attests them, and retains the repository-named artifact. |
| `github-release` | `contents: write` only | no | Only with `publish-github-release: true` on a tag ref. Downloads the same handed-off files `publish` attested, re-checks the handoff marker and every checksum, then creates the release for the tag if it is missing and uploads exactly those files with `--clobber`. See [GitHub Release](#github-release). |
| `publish-image` | `attestations`, `id-token`, and `packages` write, `contents: read` | no | Default `platforms` with `publish-image` only. Verifies the handed-off OCI layout, pushes it with `docker buildx imagetools create` first under a `staging-<digest prefix>` tag, compares the digest the registry reports with the one it verified, and only then writes the version tag from that digest and attests it. On a mismatch the job fails before any version tag exists; only the staging tag remains. The workflow never deletes the staging tag. After a success it shares one package version (one digest) with the version tag, so never delete a GHCR package version that carries a version tag; only a version whose tags are all `staging-...` is safe to delete. Limit any cleanup rule to such versions, and do not delete untagged versions either, because a tagged image index may point to them. |
| `image`, `image-index` | as `build` and `publish-image` | as `build` and `publish-image` | Multi-platform only; see below. |

A job with a write scope checks out no source, installs no caller tools, restores no cache, builds
nothing, and reads names only from `identity`, never from an output of a job that ran caller code. A
compromised dependency can still change the bytes its own build produces, as with any build, but it
can no longer push to GHCR, tag an image, or obtain an attestation for bytes or names of its
choosing. Validation enforces this split and fails on a workflow in which a job runs a caller
command while holding a write scope.

The handoff keeps each release file at its workspace-relative path, so `artifact-path`,
`checksums-path`, `notices-path`, and `sbom-path` must be relative to the workspace: an absolute
path, a leading `~`, a backslash, or a `..` segment fails in the `identity` job. The workspace root
must not already contain `groovemap-release-handoff.txt`, the marker that anchors the handoff. The
retained `<repository-name>-<version>` artifact keeps the layout it had before the split.

The image build runs without registry credentials. Base images and any other image the Dockerfile
pulls must be publicly readable; a private GHCR base image fails the build.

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

### Testing the image before it is published

`image-test-command` is an optional command that tests each built platform image before anything is
pushed. It needs `publish-image: true` and is empty by default, in which case the release is
unchanged. When set, it runs in the job that builds the image (`build` for `linux/amd64`, and one
`image` run per platform for the multi-platform value, so each platform is tested on its native
runner) after the layout check and before the layout is handed off. The job does not rebuild the
image and does not change the layout it hands off. Docker 28 on `ubuntu-24.04` and
`ubuntu-24.04-arm` keeps the classic image store, which cannot load an OCI layout, so the job writes
a separate `docker save`-style archive from the verified layout. The archive holds the config and
layer blobs of the platform manifest that `IMAGE_DIGEST` names, in order, and a `manifest.json` that
tags them with `IMAGE_REFERENCE`. It leaves out `index.json`, `oci-layout`, the image index and the
attestation manifests, so the classic and the containerd image stores read it the same way. Every
blob's sha256 and size are checked against its descriptor while the archive is written. After
`docker load`, the job compares the loaded image's rootfs diff ids and platform with the config's,
not its image id, which differs between the two stores. A mismatch at any point fails the job.
It then runs the command with:

| Variable | Value |
| --- | --- |
| `IMAGE_REFERENCE` | A local tag for the loaded image, usable with `docker run`. |
| `IMAGE_DIGEST` | The `sha256:` manifest digest of that platform image, the one that will be published. |
| `IMAGE_PLATFORM` | `linux/amd64` or `linux/arm64`. |

The command runs under `bash -eo pipefail` with `contents: read` like the other caller commands, and
nothing is pushed in that job. A nonzero exit fails the job, so no layout is handed off and neither
`publish-image` nor `image-index` runs: the version tag's image or index is never pushed. With the
default `platforms`, the test runs in `build`, which `publish` and the opt-in `github-release` also
wait for, so a failing test holds back the release files and the GitHub Release too. With the
multi-platform value, the tests run in the `image` jobs, which only `image-index` waits for: a
failing test stops the index, but the release files are still attested and, when opted in, attached
to the GitHub Release, as they are when an `image` build fails. The tested layout is the artifact
the publishing job pushes, so a passing test publishes the same digests it tested.

### GitHub Release

By default the workflow publishes no release. The wheels, `SHA256SUMS`, SBOM, and notices exist only
as the repository-named workflow artifact, which is kept for **30 days**. After that the build
provenance attestation points at files nobody can download, unless an image was also published.
**Without `publish-github-release`, the caller must publish those files itself within 30 days**
(download the artifact and attach it to a release, or push it to a package index).

Set `publish-github-release: true` to have the workflow do it. The `github-release` job runs only for a
pushed version tag, after `publish` has attested the files. It downloads the same handed-off files,
checks the handoff marker, re-runs the checksum, notice, SBOM, and artifact-set verification, compares a digest of every file with the one `publish` recorded for the files it attested
(a mismatch fails the job before any upload), and uploads exactly the files `artifact-path` expands to plus the checksum manifest, notice file, and SBOM.
Those are the files the attestation covers. It holds `contents: write` and nothing else, checks out no
source, runs no caller command, and uses the job's own `github.token`, so no token is passed in. A
re-run is idempotent: it reuses the existing release and re-uploads the same verified bytes over the
same assets with `--clobber`. A tag with a prerelease suffix creates a prerelease.

Every caller of `reusable-release.yml` grants `contents: write`, opted in or not: a called workflow
cannot hold more than its caller grants, and GitHub judges the `github-release` job even when its `if:`
skips it. Opting in needs one more thing, that the runner has the `gh` CLI, which GitHub-hosted
runners do. Asset names are file basenames, so two release files with the same
basename, or a name containing `#` or `,`, fail the job. A caller with several `artifact-variant` jobs
for one tag should set the input on only one of them, or give every variant distinct file names.

### Multi-platform images

`platforms` accepts exactly two values. The default, `linux/amd64`, keeps the single-platform image
that the `build` job builds and the `publish-image` job publishes, with the steps, tags, cache, and
attestations described above. `linux/amd64,linux/arm64` publishes one multi-platform index for the same version
tag instead. Any other value, including a different order, added spaces, or `linux/arm64` alone,
fails in the identity step before release work begins, and so does the multi-platform value
without `publish-image: true`.

With the multi-platform value the `build` and `publish` jobs still validate the tag, run
`check-command`, and produce, verify, attest, and retain the release artifacts, but build no image.
Two jobs then run:

1. `image` (`contents: read`) runs once per platform after `build`, on `runner` for `linux/amd64`
   and on `arm64-runner` for `linux/arm64`. Its first step fails unless the runner is native Linux
   of the platform's architecture, so no platform is ever built under QEMU emulation. Each run
   checks out the tag, repeats the private-library steps, `setup-command`, and
   `prepare-image-command`, restores its own BuildKit cache mounts, and builds its platform image
   as a local OCI layout with BuildKit SBOM and `mode=max` provenance. It requires exactly one image
   manifest of its platform with a BuildKit provenance attestation, and hands the layout to the
   next job as a one-day artifact. It pushes nothing.
2. `image-index` (`attestations`, `id-token`, and `packages` write) runs after `publish` and both
   `image` runs. It downloads both layouts and checks each with the same program, plans the index
   from them with `docker buildx imagetools create --dry-run`, and refuses to publish unless the
   plan contains exactly the requested platforms, each once, each with its BuildKit provenance
   attestation. It then pushes the index, with the platform manifests and their provenance, under
   the version tag only, with OCI description, source, revision, and version annotations (plus
   licenses where the images label them). It checks the published index again from the registry,
   requires it to reference the same platform manifests as the plan, attests each platform manifest
   digest and the index digest to the registry, and runs no caller code.

   The index description, and its source and licenses when labelled, are read from the platform
   images' own config labels (`org.opencontainers.image.description`, `.source`, `.licenses`, set by
   the caller's Dockerfile), never from the repository About text, so GHCR shows the image's own
   description. The job fails before publishing if any platform image lacks the description label
   or the platform images disagree on the description, source, or licenses. This requirement
   arrived after v0.1.0; its caller action is in the [changelog](../CHANGELOG.md).

The version tag is therefore written once, after every platform has built: if any platform fails,
nothing is pushed at all. Each platform keeps its own
provenance in three places: the BuildKit attestation manifest in the index, a registry attestation
on its platform manifest digest, and the registry attestation on the index that references it.
`gh attestation verify oci://ghcr.io/<owner>/<image>@<digest> --owner groovemap-music` accepts
either the index digest or a platform digest. Deployments should pin the index digest, so each
host pulls its native platform.

The `type=gha` layer cache uses one scope per image name and platform. BuildKit cache-mount keys
already include the slugged runner label, so the amd64 and arm64 builds never share an entry, and
the amd64 build reuses the entries of earlier single-platform releases on the same `runner`.

`ubuntu-24.04-arm` is GitHub's hosted arm64 Linux runner label, available to public repositories. A caller that
cannot use it sets `arm64-runner` to a native arm64 Linux runner label it can use. A label that
resolves to another architecture fails the runner check instead of falling back to emulation.

A caller opts in with two lines:

```yaml
    with:
      repository-name: graph-explorer
      # ...unchanged inputs...
      publish-image: true
      platforms: linux/amd64,linux/arm64
```

#### Build-time expectations

Each platform builds natively and in parallel, so the arm64 image takes about as long as the amd64
build of the same Dockerfile on a comparable runner, not the several-fold slowdown of an emulated
build. Wall-clock time becomes the `build` job (now without its image build), then the slower of
the two platform jobs, then the index job, which uploads both images to the registry and finishes in
a few minutes. Each platform job repeats `setup-command` and `prepare-image-command`, so callers with a
slow setup pay that cost once per platform. The first arm64 release starts with empty layer and
cache-mount caches and builds everything from scratch; later releases reuse them. Each platform job
has the same 45-minute timeout as the build job, and the index job 15 minutes.

#### Python service repositories

- Pin every `FROM` image by the digest of its multi-platform index, not of its amd64 manifest. An
  amd64-only digest fails the arm64 build.
- The private runtime wheel that `prepare-image-command` stages is pure Python and serves both
  platforms unchanged.
- The image installs from `uv.lock`, so the lock must list hashes for the `manylinux` `aarch64`
  wheels of every compiled dependency. `uv lock` records them unless `[tool.uv] environments`
  narrows resolution to x86-64; widen it before opting in. A dependency without an `aarch64`
  wheel builds from source in the image, which needs a compiler in the builder stage and adds that
  build to the arm64 job.
- Every tool in `.mise.toml` that the platform job installs must publish a Linux arm64 build.

#### Rust service repositories

- Each platform compiles natively on its own runner, so the Dockerfile needs no cross-compilation
  toolchain or `--target` triple. Remove any hardcoded `x86_64-unknown-linux-gnu` target or
  x86-64 download.
- Choose downloaded build tools by `TARGETARCH` and verify each one against a per-architecture
  checksum, as the ingestion services already do for `sccache`.
- Keep the existing `buildkit-cache-mounts` ids. The arm64 runner label gives the arm64 build its
  own cache key, so its first release compiles without cache hits.
- Pin the Rust builder and runtime base images by their multi-platform index digests.

The caller is intentionally small:

```yaml
name: Release

on:
  push:
    tags: ["v*"]

jobs:
  release:
    uses: groovemap-music/automation/.github/workflows/reusable-release.yml@0123456789abcdef0123456789abcdef01234567 # vX.Y.Z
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
      contents: write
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
it: the revision named in the [changelog](../CHANGELOG.md) release notes. In that same
change:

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

`.github/actions/validate-python-policy` has no inputs or outputs and applies GrooveMap's shared
Python configuration policy with Python standard-library code.

There is no `setup-tools` action any more: no workflow here or in a caller used it. The reusable
workflows install the caller's `.mise.toml` toolchain with `jdx/mise-action` at the pinned revision,
and a caller that wants the same in its own workflow calls that action directly.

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
drivers. The guard is a heuristic source scan, not a proof: it follows module-level aliases such as
`Fake = MagicMock`, same-file helper functions a database fixture calls, and fixtures whose source
names `db` or `database` as well as Neo4j, psycopg, or PostgreSQL. It sees pytest-mock too: a
`mocker` (or `class_mocker`, `module_mocker`, `package_mocker`, `session_mocker`, or any parameter
typed `MockerFixture`) counts as `unittest.mock`, so `mocker.MagicMock()` and `mocker.patch(...)`
are judged like `MagicMock()` and `patch(...)`. A fixture whose own name is a bare connection word
(`session`, `driver`, `pool`, `connection`, `conn`, `cursor`, `transaction`, or `tx`, with or
without a `mock_`, `fake_`, `stub_`, `dummy_`, or `async_` affix) counts as a database boundary
unless its source names another transport such as RabbitMQ, Redis, or HTTP. It also rejects
`patch(...)` or `patch.object(...)` of a database target that sets none of `autospec`, `spec`,
`spec_set`, or a replacement. It cannot see helpers in other files, dynamically built mocks, or
other fixtures that never name a database, so review those by hand. A boundary with no importable runtime interface may exempt one constructor call with a
nonempty reason on that call's source line:

```python
adapter = AsyncMock()  # groovemap-db-fixture: allow-unspecced(plugin protocol has no runtime type)
```

Do not exempt a file or fixture. Prefer `create_autospec(Interface, instance=True, spec_set=True)`,
`Mock(spec=Interface)`, or `Mock(spec_set=Interface)`. A caller can place the action immediately
before its authoritative `just check` step:

```yaml
- uses: groovemap-music/automation/.github/actions/validate-database-fixtures@<40-character-sha> # vX.Y.Z
  with:
    paths: tests
- run: just check
```

For repository-local integration, fetch the checker at the pinned revision with the
[`automation-script` recipe](#shared-scripts-one-way-to-consume-them) and invoke
`just automation-script validate-database-fixtures .` from the caller's `just check` recipe. The
script defaults to `tests`; additional repository-relative paths can follow the root argument. Do
not vendor `validate.py`: a vendored copy is deprecated.

Composite actions declare no permissions or secrets of their own and run within the caller job's
explicit boundary. Callers reference actions through the same full-SHA
`groovemap-music/automation` path; reusable workflows inline their small setup step so they do not
contain a mutable self-reference.
