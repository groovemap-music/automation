set shell := ["bash", "-euo", "pipefail", "-c"]

default:
    @just --list

setup:
    mise install

check: test lint
    node --check scripts/validate.mjs
    node --check scripts/validate.test.mjs
    node --check scripts/workflow-contract.mjs
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile .github/actions/validate-database-fixtures/validate.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile .github/actions/validate-python-policy/validate.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/publication-hygiene.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/bump_keeping_release_notes.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 -m py_compile scripts/changelog.py
    node scripts/validate.mjs
    python3 -B scripts/changelog.py check

test:
    node --test scripts/validate.test.mjs
    python3 scripts/validate-database-fixtures.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/bump-keeping-release-notes.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/validate-python-policy.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/signed-codecov.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/publication-hygiene.test.py
    PYTHONPYCACHEPREFIX=.build/pycache python3 scripts/changelog.test.py

# Lint every workflow and composite action offline with the .mise.toml-pinned linters. actionlint
# silently skips its shell checks when shellcheck is missing, so a missing linter fails here instead.
lint:
    for tool in actionlint shellcheck zizmor; do command -v "$tool" >/dev/null || { echo "$tool is required; run just setup" >&2; exit 1; }; done
    actionlint -shellcheck="$(command -v shellcheck)" -pyflakes=
    zizmor --offline --no-progress .github

# Reject tracked bytecode and absolute user-home paths in the worktree and in every commit.
hygiene *args:
    python3 -B scripts/publication-hygiene.py {{args}}

# Create the missing annotated vMAJOR.MINOR.PATCH tags from CHANGELOG.md, locally; never pushes.
tag-versions *versions:
    python3 -B scripts/changelog.py tag {{versions}}
