# Changelog

## v0.1.0 (2026-12-16)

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
