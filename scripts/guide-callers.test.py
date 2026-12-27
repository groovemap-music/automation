#!/usr/bin/env python3
"""Behavior tests for guide-callers.py: stale permissions and a stale quick-start pin fail."""

from __future__ import annotations

import importlib.util
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("guide_callers", HERE / "guide-callers.py")
gc = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gc)

GIT_ENV = {
    **{k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
    "GIT_AUTHOR_NAME": "Synthetic", "GIT_AUTHOR_EMAIL": "synthetic@example.invalid",
    "GIT_COMMITTER_NAME": "Synthetic", "GIT_COMMITTER_EMAIL": "synthetic@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull,
}
SHARED = """name: Reusable
on:
  workflow_call:
permissions: {}
jobs:
  build:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
    steps:
      - run: echo
  release:
    runs-on: ubuntu-24.04
    permissions:
      contents: write
    steps:
      - run: echo
"""
GUIDE = """# Guide

## Quick start

```yaml
name: CI
on:
  push:
{permissions}jobs:
  ci:
    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{sha} # {tag}
```

## Next
"""


def git(root, *args):
    return subprocess.run(["git", "-C", str(root), *args], env=GIT_ENV, capture_output=True, text=True, check=True).stdout.strip()


class GuideCallers(unittest.TestCase):
    def repo(self, permissions="permissions:\n  contents: write\n", pinned="v0.1.0"):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        git(root, "init", "--quiet")
        (root / ".github/workflows").mkdir(parents=True)
        (root / "docs").mkdir()
        (root / ".github/workflows/reusable-ci.yml").write_text(SHARED, encoding="utf-8")
        (root / "docs/interfaces.md").write_text("placeholder", encoding="utf-8")
        git(root, "add", ".")
        git(root, "commit", "--quiet", "-m", "first")
        git(root, "tag", "-a", "v0.1.0", "-m", "v0.1.0")
        first = git(root, "rev-parse", "HEAD")
        (root / "second").write_text("2", encoding="utf-8")
        git(root, "add", ".")
        git(root, "commit", "--quiet", "-m", "second")
        git(root, "tag", "-a", "v0.2.0", "-m", "v0.2.0")
        second = git(root, "rev-parse", "HEAD")
        sha, tag = (second, "v0.2.0") if pinned == "v0.2.0" else (first, "v0.1.0")
        (root / "docs/interfaces.md").write_text(GUIDE.format(permissions=permissions, sha=sha, tag=tag), encoding="utf-8")
        return root

    def run_check(self, root):
        return subprocess.run(["python3", "-B", str(HERE / "guide-callers.py"), "--root", str(root)], capture_output=True, text=True)

    def test_matching_example_and_newest_pin_pass(self):
        result = self.run_check(self.repo(pinned="v0.2.0"))
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_an_example_without_permissions_fails(self):
        result = self.run_check(self.repo(permissions="", pinned="v0.2.0"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("neither the job nor the workflow declares permissions", result.stderr)

    def test_an_example_that_grants_less_than_the_workflow_asks_fails(self):
        result = self.run_check(self.repo(permissions="permissions:\n  contents: read\n", pinned="v0.2.0"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("missing contents: write", result.stderr)

    def test_a_quick_start_pin_behind_the_newest_tag_fails(self):
        result = self.run_check(self.repo(pinned="v0.1.0"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("pins v0.1.0", result.stderr)
        self.assertIn("newest tag is v0.2.0", result.stderr)

    def test_no_tags_skips_the_pin_check(self):
        root = self.repo(pinned="v0.1.0")
        git(root, "tag", "-d", "v0.1.0", "v0.2.0")
        self.assertEqual(self.run_check(root).returncode, 0)


if __name__ == "__main__":
    unittest.main()
