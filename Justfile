set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

setup:
    mise install

check: test lint
    node --check scripts/validate.mjs
    node --check scripts/validate.test.mjs
    node --check scripts/workflow-contract.mjs
    node --check scripts/interface-docs.mjs
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile .github/actions/validate-database-fixtures/validate.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile .github/actions/validate-python-policy/validate.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/publication-hygiene.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/caller-permissions.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/bump_keeping_release_notes.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/changelog.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/guide-callers.py
    node scripts/validate.mjs
    python3 -B scripts/changelog.py check
    python3 -B scripts/guide-callers.py

test:
    node --test scripts/validate.test.mjs
    python3 scripts/validate-database-fixtures.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/bump-keeping-release-notes.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/validate-python-policy.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/signed-codecov.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/publication-hygiene.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/caller-permissions.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/changelog.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/guide-callers.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/automation-pin.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/shared-scripts.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/download-retry.test.py

# Replay the release's image-test steps against a real Docker daemon: build a FROM scratch image, load
# it as the release does and test it. Pulls and pushes nothing. Without a daemon it reports a skip,
# unless CI is set; ci.yml runs it on ubuntu-24.04 (Docker 28, classic image store).
image-load-test:
    node scripts/image-load.daemon-test.mjs

# Lint every workflow and composite action offline with the .mise.toml-pinned linters. actionlint
# silently skips its shell checks when shellcheck is missing, so a missing linter fails here instead.
lint:
    for tool in actionlint shellcheck zizmor; do command -v "$tool" >/dev/null || { echo "$tool is required; run just setup" >&2; exit 1; }; done
    actionlint -shellcheck="$(command -v shellcheck)" -pyflakes=
    zizmor --offline --no-progress .github

# Preview the next version from conventional commits; changes nothing.
# Commitizen comes from mise (.mise.toml), so the recipe runs it through `mise exec` and needs no mise activation.
bump-preview:
    mise exec -- cz bump --dry-run --yes --changelog

# Prepare the next version: version metadata and CHANGELOG.md only. Does not commit, tag, or push.
# Runs through `mise exec` so the wrapper's `cz` call finds Commitizen without mise activation.
bump:
    mise exec -- python3 scripts/bump_keeping_release_notes.py

# Reject tracked bytecode and absolute user-home paths in the worktree and in every commit.
hygiene *args:
    python3 -B scripts/publication-hygiene.py {{args}}

