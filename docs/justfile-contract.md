# Justfile capability contract

Every GrooveMap repository exposes a small, discoverable automation provider through its
`Justfile`. Reusable workflows select recipes from that provider; they do not own or infer the
repository-specific commands behind them.

## Core contract

`default` and `check` are universal. `setup` is also required when the repository has an
installable toolchain or dependencies. A static documentation or metadata repository may omit
`setup`; that is the only core-recipe exception and must be intentional. Optional capabilities are
implemented only when meaningful to the repository.

| Recipe | Semantics |
| --- | --- |
| `default` | list the repository's supported recipes without changing state |
| `setup` | install the pinned local toolchain or locked dependencies |
| `check` | run the complete deterministic, credential-free, offline validation gate |
| `format` | apply deterministic source formatting |
| `format-check` | verify formatting without modifying files |
| `lint` | run static style and correctness analysis |
| `typecheck` | run static type analysis |
| `test` | run the repository's deterministic test suite |
| `coverage` | generate local coverage evidence |
| `audit` | audit locked dependencies for known vulnerabilities |
| `license-check` | validate locked dependency licenses |
| `secret-scan` | scan source and history for committed secrets |
| `build` | build a local distributable artifact |
| `install-check` | install and smoke-test the built artifact locally |
| `image` | build and inspect a local container image without publishing it |
| `bump-preview` | preview a version change without modifying files |
| `bump` | apply an explicitly requested version change without publishing it |
| `release-dry-run` | build and verify release evidence without publishing it |

## Repository-specific extensions

A repository may expose domain or operator recipes that have no fleet-wide meaning, such as
`catalog-check` or `serve-local`. Its provider-contract validation must declare each extension by
its lowercase, hyphenated recipe name. An undeclared recipe, a stale declaration with no matching
recipe, a duplicate declaration, or an attempt to redeclare a shared capability fails validation.

Extensions remain local: declaration permits the provider and its own workflow references to use
the recipe, but does not add it to the shared vocabulary or give other repositories permission to
depend on its name or behavior. A stateful or network-backed extension also remains outside
`check`, even when explicitly declared.

A caller of `reusable-ci.yml` runs its publication-hygiene check locally through the `hygiene`
extension recipe in the [interface guide](interfaces.md#run-publication-hygiene-locally), copied
unchanged: `setup` fetches the pinned script and `check` runs it offline.

## Execution boundaries

`check` is safe in a clean checkout and uses no credentials, network services, container registry,
deployed service, or mutable infrastructure. It may compose focused read-only recipes such as
`format-check`, `lint`, `typecheck`, `test`, `audit`, `license-check`, and `secret-scan` only when
those recipes also satisfy that boundary.

Network-backed integration and browser tests must be explicit workflow commands and remain outside
`check`. So do publication, tagging, deployment, infrastructure apply, repository administration,
and other live or stateful operations. `bump` is local and stateful, so automation may invoke it
only after an explicit operator choice. `release-dry-run` proves release artifacts locally;
publication stays in the tag-gated reusable release workflow.

## Release notes across `bump`

`bump` must not lose hand-written release notes. Write them with the change, in `CHANGELOG.md`,
above the latest version. At rest, `Unreleased` holds hand-written notes under `### Release notes`:

```markdown
## Unreleased

### Release notes

What operators need to know.
```

A Commitizen change-type section, such as `### Feat` or `### Fix`, may appear under `Unreleased`
only as Commitizen writes it: the entries it generates from the commits being released. Do not add,
reword or annotate entries there; put that text under `### Release notes`. Headings inside the notes
must be level 4 or lower.

`cz bump --changelog` regenerates that whole section from commit subjects, so a Python provider must
not call it directly. Fetch
[`scripts/bump_keeping_release_notes.py`](../scripts/bump_keeping_release_notes.py) at the revision the
repository pins `reusable-ci.yml` to, with the
[`automation-script` recipe](interfaces.md#shared-scripts-one-way-to-consume-them), and run it from the
recipe. A vendored copy of the script still works but is deprecated; replace it by adding the recipe and
deleting the copy.

```just
bump:
    uv run python "$(just automation-script --path bump-keeping-release-notes)"
    uv lock
```

It runs `cz bump --version-files-only --changelog --yes --check-consistency` and then:

- moves the hand-written notes of the `Unreleased` section under the new version heading as one
  `### Release notes`, above the generated change groups. The section is any level-2 heading
  containing "Unreleased" that precedes the latest version. The notes are the body of each
  `### Release notes` subsection plus any text that is not under a change-type heading, in their
  original order. Other hand-written level-3 sections, such as `### Upgrade steps`, move one level
  down so they stay inside the notes;
- drops a change-type section only when Commitizen generated every entry in it again under the same
  heading, with the same text; only line wrapping and spacing may differ. When nothing else is
  hand-written, the new version has no `### Release notes`;
- takes the change-type headings from the `[tool.commitizen]` table of `.cz.toml`, `cz.toml` or
  `pyproject.toml` (`change_type_map` and `change_type_order`, also under `customize`), defaulting
  to `BREAKING CHANGE`, `Feat`, `Fix`, `Refactor` and `Perf`. A heading that Commitizen generates
  for this version counts too. JSON and YAML Commitizen configurations are not read;
- leaves Commitizen's output unchanged when the `Unreleased` section is absent or empty;
- restores the original changelog and keeps Commitizen's exit status when the bump fails;
- restores the original changelog and exits `1` when a change-type section holds anything Commitizen
  did not generate again, naming each line to move under `### Release notes`;
- restores the original changelog and exits `1` when a hand-written line under `Unreleased` repeats an
  entry Commitizen generated for the new version, naming each line to drop. Line wrapping, the
  list marker and the `- **scope**:` prefix are ignored; a reworded entry is kept, because it needs
  human judgement;
- restores the original changelog and exits `1` when the bump does not add exactly one version
  heading for a non-empty `Unreleased` section, or when any other non-blank, non-heading changelog
  line would be lost, such as text in another section between `Unreleased` and the latest version.

Version files may already be bumped when the wrapper exits `1`; revert them before retrying.

Notes kept under any other heading are not moved to the new version, so rename that heading to
`## Unreleased`. `bump-preview` writes nothing and needs no wrapper.

Reusable-workflow examples and fixtures may reference only recipes implemented by the represented
provider. Contract tests use synthetic Justfiles to reject missing recipe references and additions
to this vocabulary that have not been documented.
