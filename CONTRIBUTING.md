# Contributing

Thank you for helping improve GrooveMap automation. Changes should keep reusable behavior
repository-neutral, explicit, and testable.

## Before opening a change

1. Discuss substantial interface or permission changes before implementation.
2. Install the pinned tool versions with `mise install`.
3. Add or update contract tests for observable workflow or action behavior.
4. Run `just check` from a clean checkout.
5. Explain compatibility, permission, and caller migration effects in the change description.
6. Add an entry under `## Unreleased` in [CHANGELOG.md](CHANGELOG.md) for a change callers notice.
   When a caller that changes nothing else would now fail, end the entry's title with
   `(breaking)`, give it a paragraph starting **Caller action required.**, and mark the commit
   breaking with `!` before its colon or a `BREAKING CHANGE:` footer. `just check` fails a commit
   marked breaking that does not add that paragraph, and a breaking entry without one.

## Versions and tags

A version names a reviewed revision of `main`. To cut one, after the revision is merged and
reviewed:

1. In a change of its own, rename `## Unreleased` to `## vMAJOR.MINOR.PATCH (YYYY-MM-DD)`, put
   ``Revision: `<full SHA>` `` on its first line, and start a new empty `## Unreleased` above it.
   Before 1.0, a version with a breaking entry raises MINOR and any other raises PATCH.
2. Once that change is on `main`, run `just tag-versions` on an up-to-date `main`. It runs the
   changelog check, then creates each missing annotated tag locally, on the section's revision,
   with the section as its message. It never moves or replaces a tag.
3. Push each new tag by name, for example `git push origin refs/tags/v0.6.0`. Pushing is the
   operator's step; no recipe does it.

`just check` then verifies every fetched `v*` tag: it must be annotated, point at the revision its
section names, and carry exactly that section, so a tag cannot drift from the changelog.

Every external `uses:` reference must use a full 40-character commit revision. Reusable inputs,
outputs, permissions, required secrets, and failure behavior must be documented alongside their
implementation. Do not weaken validation for dependency-update pull requests.

## Public-safe contributions

Use reserved example domains, synthetic identifiers, and fabricated fixtures. Do not contribute
credentials, organization secrets, private network locations, customer or incident data,
deployment instructions, private runbooks, or raw planning material. Follow [SECURITY.md](SECURITY.md)
for vulnerability reports instead of opening a public issue.

Contributions accepted into this repository are licensed under its [MIT License](LICENSE).
