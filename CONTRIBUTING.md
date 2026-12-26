# Contributing

Thank you for helping improve GrooveMap automation. Changes should keep reusable behavior
repository-neutral, explicit, and testable.

## Before opening a change

1. Discuss substantial interface or permission changes before implementation.
2. Work in a full clone (`git fetch --unshallow` if it is shallow) and install the pinned tool versions, including Python 3.14.7, with `mise install`.
3. Add or update contract tests for observable workflow or action behavior.
4. Run `just check` from a clean checkout.
5. Explain compatibility, permission, and caller migration effects in the change description.
6. Add a note under `## Unreleased` / `### Release notes` in [CHANGELOG.md](CHANGELOG.md) for a change
   callers notice. When a caller that changes nothing else would now fail, end the note's title with
   `(breaking)`, give it a paragraph starting **Caller action required.**, and mark the commit
   breaking with `!` before its colon or a `BREAKING CHANGE:` footer. `just check` fails a commit
   marked breaking that does not add that paragraph in the same commit, a breaking entry without
   one, and a malformed or out-of-order version heading (`scripts/changelog.py`).

Pull requests from a fork run with no secrets. The gate that needs the private library fails with a
message for the maintainer, and Codecov receives a tokenless upload under `owner:branch`; see [Fork
pull requests](docs/interfaces.md#fork-pull-requests) for exactly what runs, what is skipped and what
fails.

Every external `uses:` reference must use a full 40-character commit revision. Reusable inputs,
outputs, permissions, required secrets, and failure behavior must be documented alongside their
implementation. Callers pin automation as `@<sha> # vX.Y.Z`; mark an interface-breaking commit with
`!` or a `BREAKING CHANGE:` footer, and see [Versions and caller
pins](docs/interfaces.md#versions-and-caller-pins) for the release procedure. Tagging and pushing a
release need the operator's approval. Do not weaken validation for dependency-update pull requests.

## Public-safe contributions

Use reserved example domains, synthetic identifiers, and fabricated fixtures. Do not contribute
credentials, organization secrets, private network locations, customer or incident data,
deployment instructions, private runbooks, or raw planning material. Follow [SECURITY.md](SECURITY.md)
for vulnerability reports instead of opening a public issue.

Contributions accepted into this repository are licensed under its [MIT License](LICENSE).
