#!/usr/bin/env python3
"""Check the caller examples in the interface guide against the workflows in this checkout.

Every fenced yaml block of docs/interfaces.md that calls a shared workflow of this repository is run
through scripts/caller-permissions.py, reading the called workflow from this checkout instead of the
network, so an example can never grant less than the workflow it calls needs. The quick start must pin
the newest local `vX.Y.Z` tag: the commit it points to and the version in the comment. A checkout with
no version tag skips the pin check, as scripts/changelog.py does.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CALL = re.compile(r"^\s*uses:\s*groovemap-music/automation/\.github/workflows/\S+@[0-9a-f]{40}\b", re.M)
USES_PIN = re.compile(r"@([0-9a-f]{40}) # (v\d+\.\d+\.\d+)\s*$")
BLOCK = re.compile(r"^```yaml\n(.*?)^```", re.M | re.S)
SEMVER = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")


def examples(text):
    """(first line number, yaml) for each yaml block that calls a shared workflow."""
    for match in BLOCK.finditer(text):
        if CALL.search(match.group(1)) and re.search(r"^jobs:", match.group(1), re.M):
            yield text.count("\n", 0, match.start()) + 2, match.group(1)


def check_permissions(guide, text, workflows):
    errors = []
    checker = HERE / "caller-permissions.py"
    for line, yaml in examples(text):
        with tempfile.TemporaryDirectory(prefix="guide-callers.") as scratch:
            (Path(scratch) / "example.yml").write_text(yaml, encoding="utf-8")
            run = subprocess.run(
                [sys.executable, "-I", "-B", str(checker), "--workflows", scratch, "--shared-workflows", str(workflows)],
                capture_output=True,
                text=True,
            )
        if run.returncode:
            detail = run.stderr.strip().replace("ERROR ", "").replace(f"{scratch}/example.yml", guide)
            errors.append(f"{guide} example at line {line}: {detail}")
    return errors


def newest_tag(root):
    listed = subprocess.run(
        ["git", "-C", str(root), "tag", "--list", "v*"], capture_output=True, text=True, check=True
    ).stdout.split()
    versions = sorted((tuple(map(int, m.groups())), name) for name in listed if (m := SEMVER.match(name)))
    return versions[-1][1] if versions else None


def check_pin(guide, text, root):
    tag = newest_tag(root)
    if tag is None:
        return []
    commit = subprocess.run(
        ["git", "-C", str(root), "rev-parse", f"{tag}^{{commit}}"], capture_output=True, text=True, check=True
    ).stdout.strip()
    quick = text.split("\n## ", 2)
    section = quick[1] if len(quick) > 1 and quick[1].startswith("Quick start") else ""
    pins = [
        m
        for m in (USES_PIN.search(line) for line in section.splitlines() if "groovemap-music/automation/" in line)
        if m
    ]
    if not pins:
        return [f"{guide}: the Quick start has no pinned `@<sha> # vX.Y.Z` caller"]
    errors = []
    for sha, version in sorted({m.groups() for m in pins}):
        if (sha, version) != (commit, tag):
            errors.append(
                f"{guide}: the Quick start pins {version} ({sha[:12]}) but the newest tag is {tag} ({commit[:12]}); "
                f"move every quick-start pin to `@{commit} # {tag}` (release step 5)"
            )
    return errors


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--root", default=str(ROOT), help="repository checkout to check")
    args = parser.parse_args(argv)
    root = Path(args.root)
    guide = "docs/interfaces.md"
    text = (root / guide).read_text(encoding="utf-8")
    errors = check_permissions(guide, text, root / ".github/workflows") + check_pin(guide, text, root)
    for error in errors:
        print(f"ERROR {error}", file=sys.stderr)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
