# Local validation

The authoritative local command is:

```bash
just check
```

It performs five deterministic groups of checks:

1. Node and Python syntax checks for the validators and tests.
2. Standard-library behavior tests for links, exposure rules, action pins, organization Actions
   allowlist matching, dependency policy, specced Neo4j/PostgreSQL pytest fixtures, rendered
   Python/Rust/Node/container job contracts, invariant Dependabot behavior, five distinct Graph
   Explorer browser uploads, the opt-in per-project browser E2E jobs, tag-release identity and
   evidence, and the opt-in multi-platform image path, whose inline digest resolver and index
   publisher run against a stub `docker`.
3. Repository validation covering required files, Markdown/local links, MIT and notice metadata,
   Mermaid diagrams, CI permissions, the repository CI gate, Dependabot ecosystems/labels,
   Dependabot `github-actions` coverage of `/` and every composite action directory, one revision
   per action repository across all workflows and composite actions, immutable action references, organization Actions allowlist membership, reusable interface
   contracts, tag-only publication, and private-material patterns. The interface guide is checked
   against the workflows too: its input and secret tables must list exactly the declared inputs
   and secrets with their types, required flags and defaults; its minimal Python, Rust and Node
   callers must open the guide, pin `@<sha> # vX.Y.Z` to a released version, supply only the
   required inputs and render a valid CI contract; every other complete caller must be accepted by
   the workflow it calls; every automation `uses:` line in the documentation carries the pin
   comment; and every `docs/*.md` page is listed in `docs/README.md`.
4. `just lint`: `actionlint` with `shellcheck`, then `zizmor --offline`, over every workflow,
   composite action, and the Dependabot configuration. All three are pinned in `.mise.toml`; the
   recipe fails when one is missing, because actionlint otherwise skips its shell checks silently.
5. `scripts/changelog.py check`, against the full local history and tags: `CHANGELOG.md` starts with
   `# Changelog`, an optional `## Unreleased` comes first, and every other level-2 heading is
   `## vX.Y.Z (YYYY-MM-DD)` with strictly descending versions, the newest equal to `.cz.toml`'s
   `version`; every `(breaking)` entry, and no other, has a **Caller action required** paragraph;
   and every non-merge commit marked breaking (`!` or a `BREAKING CHANGE:` footer) after the
   revision in `.changelog-start` adds one in the same commit. That revision is the published
   v0.1.0 release commit; commits at or before it are not checked, and the rule is not weakened for
   later ones. Each local `vX.Y.Z` tag in `HEAD`'s history must be annotated with its name as the
   message, have a section, and point at a commit whose `CHANGELOG.md` and `.cz.toml` name that
   version as the newest. The check only reads: a prepared release commit that is not tagged yet
   passes, as does a checkout with no tags, and no recipe creates, moves or pushes a tag. A shallow
   clone exits `2` rather than passing on partial history.

## Gates that cannot be switched off

On 2026-12-14 a ship-readiness review made 18 one-line edits to the reusable workflows, and 14 of
them passed this gate: `continue-on-error` on a gate step or on the `validate` job, `|| true` after
a caller command, the hygiene script or the checksum check, `if: false` on the secret scan or the
release attestation, `fail_ci_if_error: false` on Codecov, a deleted `Validate tagged source` step,
a package step that ran `'true'`, `if: always()` removed from `Required result`, the release tag
guard's `||` changed to `&&`, and the `exit 1` removed after the blank-input and missing-credential
errors. The validator checked for marker text, and every edit kept the markers.

Validation now reads the parsed steps instead. Every caller-configured gate must run exactly
`${{ inputs.<name> }}` under `shell: bash`, with no condition; the guard and evidence steps must run
without a condition; and every job keeps its exact condition and dependencies. `continue-on-error`,
`|| true`, `|| :`, `|| exit 0`, and `set +e` are rejected file-wide, apart from the best-effort
`Remove private Git credentials` cleanup (a guarded `if`, with no `|| true`), whose step name, condition, and command are pinned. Both
Codecov uploads must keep `fail_ci_if_error: true`, or the one exact expression that turns it off for fork pull requests only. Behavior tests run the interface,
private-library, release-identity, and checksum programs from the workflows, under GitHub's own
`bash --noprofile --norc -eo pipefail`, with bad input and require a non-zero exit. A replay test
applies each of the 14 edits to the live workflow and requires the validator to report it, or the
guard it disables to let the bad input through, so the runtime tests fail on it.

The zizmor findings this repository accepts by design are suppressed by a comment line directly
above the line they cover, and validation rejects any other suppression. They are
`template-injection` on the `run: ${{ inputs.*-command }}` lines, because the interface runs the
caller's own commands, and `cache-poisoning` on the opt-in BuildKit cache-mount restore in the
tag-only release. The remaining findings were fixed: checkouts do not persist credentials, the
private-library App token is limited to `contents: read`, the release installs its tools without
a cache, and Dependabot waits seven days before it proposes a new action release.

Validation also enforces the release's job privileges. Every release job declares its own
permissions under a top-level `permissions: {}`. A job in either reusable workflow that runs a
caller command must hold no write scope, and a job that holds one must not check out source, install
caller tools, restore a cache, build an image, or read an output from a job that ran caller code.
The release's build and publish jobs must verify the handed-off files with the same checksum
program, and every image layout check must run the same program. Every `actions/checkout` step in
every workflow must set `persist-credentials: false`. Behavior tests run the release-path,
handoff-marker, layout-check, image-publisher, and index programs with bad input, and a test
rebuilds the release as it stood before the split (one inherited grant of `attestations`,
`id-token`, and `packages` write) and requires validation to reject it.

This repository's own `ci.yml` installs the `.mise.toml` toolchain with the pinned
`jdx/mise-action`, then runs `just check` and `just hygiene --history`. Validation rejects a
`ci.yml` that skips the toolchain, installs it after `just check`, makes the check conditional or
skippable, or runs anything other than a Justfile recipe, and it rejects a Justfile whose `test`
recipe leaves out any `scripts/*.test.*` file. CI therefore runs exactly the gate contributors run;
before 2026-12-14 it ran a hand-copied subset that skipped both shared-validator tests. A behavior
test proves that each shared validator, made a no-op, fails its own test and so fails `just check`.

A second `ci.yml` job, `image-load`, runs `just image-load-test` on `ubuntu-24.04`. Its Docker 28
uses the classic image store, as callers' release runners do. `scripts/image-load.daemon-test.mjs`
replays `reusable-release.yml`'s own layout check, image-test load and image-test steps against
that daemon. It builds a `FROM scratch` image the way the release does (`type=oci`, `tar=false`,
provenance `mode=max`; SBOM is left out because BuildKit would pull its scanner image) and prints
the Docker version and storage driver. The test is not part of `just check`, which must not need
a daemon. Locally it reports a skip when no daemon is reachable; with `CI` set, a missing daemon
fails it. Validation rejects a `ci.yml` that drops this step, makes it conditional, or moves it
off `ubuntu-24.04`.

Synthetic fixtures live in `fixtures/contracts`. Validation parses the real reusable workflow
declarations, applies fixture inputs and defaults, renders active jobs and steps, and derives
release evidence from those steps. Negative tests mutate the contracts in memory, so failure paths
are proven without editing the checkout, running a service, authenticating, or publishing.
Browser mapping cases specifically reject empty arrays, invalid JSON, duplicate projects and paths,
newline-delimited files, globbed files, artifact-exclusion paths prefixed by `!`, and the retired
multi-flag shape. Adversarial model and extracted-runtime cases cover generic coverage files plus
every browser LCOV and failure-artifact path surface, including surrounding-whitespace variants;
trailing-slash directory-like forms are rejected while canonical nearby file and directory paths
remain valid, and canonical literal paths with `!` in a later segment remain valid.
Runtime and contract-model regressions also prove that the five Graph Explorer LCOV files are in
the deterministic retained artifact downloaded by every per-browser Codecov matrix job, while
automatic Codecov search is disabled for both generic and browser uploads. Even after every report
is restored, the generic upload is limited to its validated comma list and each browser upload is
limited to one LCOV and one matching flag. A
nested-only roundtrip fixture simulates the artifact action stripping its single staging directory:
`coverage/unit.xml`, `coverage/e2e/chromium/lcov.info`, and nested failure results must be restored
at those same workspace-relative paths. Separate negative cases prove that symlink traversal and a
pre-existing destination collision fail closed.

Both browser E2E modes are rendered from fixtures. Without `e2e-matrix`, every caller keeps the
E2E steps inside Required validation and renders no project jobs. With it, Required validation
keeps every other gate, including publication hygiene, and each mapped project gets its own job.
Runtime cases extract the inline programs from the workflow and run them. A project job retains
only its own LCOV and failure paths and rejects unsafe entries. Its artifact restores that project's
LCOV for the Codecov upload. Required result fails when the project jobs fail, are cancelled or are
skipped in matrix mode, and when they run without it. Mutation cases reject wiring that runs E2E in
both places, skips a project's post-processing or evidence, waits on `validate`, stops on the first
failing project, or drops an explicit timeout.

The opt-in arm64 image job is rendered from `container-ci-arm64.json`; every other CI fixture must
render no such job. Runtime cases run the interface step for each accepted and refused `platforms`
value, the runner check for native and foreign runners, and Required result for a successful, failed,
cancelled and skipped build, both asked for and not. Mutation cases reject a job that emulates,
waits on `validate`, widens its permissions, or sets itself up differently from `validate`. None of
this starts an arm64 runner: that the image builds there is proved only by a run on GitHub.

The database-fixture action has separate positive and negative examples under
`fixtures/database-fixtures`. Its behavior test proves that autospecced and explicitly specced
database doubles pass, an unrelated HTTP double is ignored, a line-scoped exemption requires a
reason, and permissive Neo4j/PostgreSQL fixtures fail with repository-local paths. Probe cases cover module-level aliases, same-file helpers, `db`-named fixtures,
and unspecced versus autospecced `patch(...)` of a driver; the guard is a heuristic. The checker
parses Python source only; it does not import database drivers or open a connection.

The changelog check has its own behavior test, `scripts/changelog.test.py`, which builds throwaway
repositories: the structure rules, breaking commits against the start revision, a release commit as
`just bump` leaves it, and tags before and after tagging.

The release-note-preserving bump has its own behavior test,
`scripts/bump-keeping-release-notes.test.py`. It runs the wrapper against a stand-in that rewrites a
synthetic changelog the way Commitizen does, so it needs no Commitizen install, Git repository, or
network access.

The publication-hygiene check has its own behavior test, `scripts/publication-hygiene.test.py`. It
builds throwaway repositories and a real compiled `.pyc` at test time from a synthetic source path
assembled from parts, so no fixture contains a real user name or path. It proves that tracked
bytecode and each home-path class fail in the worktree and in history (including a file added and
then deleted inside the range), that output never contains the matched name, that the allowlist is
exact, that an event with no commit range scans the tracked tree only and a push with no usable
base scans the tree plus the head commit (full history needs an explicit `--history`), that the
workflow step sets that scope for each event, and that the step and the caller recipe documented in
the interface guide run the same pinned script with the same results. A synthetic local repository
stands in for this one, so the fetches need no network. `just hygiene --history` runs the check on this repository, and `ci.yml`
does the same.

The shared-script consumption path has its own behavior test, `scripts/shared-scripts.test.py`. It
runs the `automation-script` recipe documented in the interface guide against a local stand-in for
this repository and proves that the hygiene script, the fixture checker and the bump wrapper are
fetched at the pinned commit, run offline afterwards, refuse a cache whose SHA-256 no longer matches,
never run an older pin, and leave nothing behind after a failed fetch. It also fails when any
document recommends vendoring a shared script instead of calling the practice deprecated.

The command reads only the checkout and creates no tracked files. Apart from the `.mise.toml`
tools that `just setup` installs, it does not require a package install, network connection, GitHub token, organization secret, container runtime, or live service.
It validates Dependabot against the declared OpenTofu label taxonomy; confirming and applying the
corresponding live labels is a separate infrastructure gate.

## Extending validation

When a new dependency manifest or action ecosystem is introduced, add its Dependabot entry and a
regression fixture in the same change. A new composite action under `.github/actions/` is covered by
the `/.github/actions/*` Dependabot directory; one placed anywhere else needs its own entry under
`directories`, or the check fails. When a new action is adopted, widen the organization
selected-actions policy first, then record the same pattern in `policy/actions-allowlist.json` in
the adopting change; the allowlist check reads only that snapshot and never calls GitHub. When a
reusable interface is introduced, add its required files, documentation links, and behavior checks
to the validator. Keep external network checks in separately named hosted validation; `just check`
remains offline and deterministic.
