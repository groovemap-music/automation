# Contract status

The public `groovemap-music/automation` repository is the sole shared workflow and composite-action
owner for GrooveMap. Each caller owns its workflow adoption, must pin a reviewed automation commit,
declare only supported inputs, and map private-library credentials explicitly when they are
required.

Readiness is proven locally by `just check` without credentials or live service access:

- the actual workflow interfaces are parsed and every referenced input must be declared;
- every caller-configured gate is a parsed step that runs exactly its input under `shell: bash`,
  with no condition; guard and evidence steps run without a condition, including every step of the
  opt-in `github-release` job; every job keeps its exact condition and dependencies, so
  `Required result` still runs after a failure;
- the `github-release` job runs the same handoff and checksum programs as the attesting `publish`
  job, and its binding step is run against a wrong, an empty and a changed file set and must refuse
  each one;
- no workflow or composite action may use `continue-on-error` or swallow a failure with `|| true`,
  `|| :`, `|| exit 0`, or `set +e`, apart from one declared best-effort credential cleanup;
- the interface, private-library, release-identity, release-path, release-handoff, and checksum
  guards are run with bad input and must exit non-zero;
- `actionlint` (with `shellcheck`) and `zizmor` lint every workflow offline, and the only zizmor
  suppressions are the declared ones;
- synthetic Python, Rust, Node, container, and tag-release calls render their job contracts;
- ordinary and Dependabot calls must render identical CI jobs and steps;
- mutable actions, unscoped secret inheritance, and incomplete dependency labels are rejected;
- no job that runs a caller command holds a write scope, the release jobs that attest and publish
  run no caller code, and every checkout keeps the job token off disk;
- release trigger, repository, artifact, image, and revision identities are checked; and
- checksum, legal-notice, SBOM, artifact-provenance, and image-provenance evidence is derived from
  the rendered release steps and required by the release fixture.

### Gate edits that `just check` lets through on purpose

The 2026-12-26 re-judge made one-line gate-weakening edits and ran each through `just check`. Three
still pass, and each is harmless because a later check still fails the same run:

- **Removing the fork-and-private-library exit** in `Validate interface and fail closed`. A fork
  pull request gets no secrets, so the private-library credentials check right after it still exits
  1. Only the clearer message is lost.
- **Removing the exit in `Validate timeout-minutes`.** The job's own `timeout-minutes` expression
  uses the input only when it lies from 1 to 120 and otherwise falls back to 45, so a bad value can
  never raise the limit above 120 minutes or remove it. Only the error message is lost.
- **Removing the `else ... = skipped` branch for browser Codecov in `Required result`.** That branch
  runs only when Codecov upload or the browser mapping is off. The `browser-codecov` job's own
  condition then makes it skip, so there is no result for the check to reject.

The fixtures are contract examples, not runnable service source. They contain synthetic names,
commands, revisions, and artifact paths and never authenticate or publish.

## Completed public-library cutover

The publication and caller-migration gate is complete: this repository is public, and all active
callers consume its interfaces through reviewed forty-character commit revisions. The organization
`.github` repository remains the owner of profile and community-health content; it does not carry a
second reusable workflow or composite-action implementation.

The OpenTofu-managed `dependencies` and `github-actions` labels required by the publication gate
are present. Visibility, caller migration, and label convergence are retained here as completed
cutover evidence rather than outstanding readiness work. Ongoing repository settings and label
taxonomy changes remain owned by `groovemap-music/infra`.

## Optional private-library compatibility

Public automation does not imply that every caller dependency is public. The optional
`requires-private-library`, `private-library-client-id`, and immutable `private-library-revision`
inputs, together with the explicitly mapped `PRIVATE_LIBRARY_PRIVATE_KEY` secret, remain supported
for callers that still need the private Python library. Missing or incomplete credentials fail the
complete gate; they never select a reduced validation path.

`just check` and the repository's workflows do not change visibility, create labels, migrate
callers, publish an unreviewed tag, or modify organization settings.
