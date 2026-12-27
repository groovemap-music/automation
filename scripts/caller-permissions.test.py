#!/usr/bin/env python3
"""Behavior tests for caller-permissions.py, against a local stand-in for the shared repository."""

from __future__ import annotations

import importlib.util
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SPEC = importlib.util.spec_from_file_location("caller_permissions", HERE / "caller-permissions.py")
cp = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(cp)

GIT_ENV = {
    **{k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
    "GIT_AUTHOR_NAME": "Synthetic", "GIT_AUTHOR_EMAIL": "synthetic@example.invalid",
    "GIT_COMMITTER_NAME": "Synthetic", "GIT_COMMITTER_EMAIL": "synthetic@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull,
}

# The shape of v0.1.0: workflow-level permissions, one job.
SHARED_V1 = """name: Reusable tag release
on:
  workflow_call:
permissions:
  attestations: write
  contents: read
  id-token: write
  packages: write
jobs:
  release:
    runs-on: ubuntu-24.04
    steps:
      - run: echo
"""
# The shape of later releases: workflow-level none, each job asks for its own.
SHARED_V2 = """name: Reusable tag release
on:
  workflow_call:
permissions: {}
jobs:
  build:
    permissions:
      contents: read
    runs-on: ubuntu-24.04
    steps:
      - run: echo
  github-release:
    needs: build
    if: false
    permissions:
      contents: write
    runs-on: ubuntu-24.04
    steps:
      - run: echo
  publish-image:
    permissions: { packages: write, contents: read }
    runs-on: ubuntu-24.04
    steps:
      - run: echo
"""
# operations-toolkit's release.yml before the fix that added packages: write; the failure behind this check.
TOOLKIT_V010_BROKEN = """name: Release

on:
  push:
    tags: ["v*"]

permissions:
  attestations: write
  contents: read
  id-token: write

jobs:
  release:
    uses: groovemap-music/automation/.github/workflows/reusable-release.yml@{sha}
    with:
      runner: ubuntu-24.04
"""


def caller(sha, top="", job_permissions="", name="release"):
    top_block = f"permissions:\n{top}" if top else ""
    job_block = f"    permissions:\n{job_permissions}" if job_permissions else ""
    return (
        "name: Release\non:\n  push:\n    tags: ['v*']\n"
        f"{top_block}\njobs:\n  {name}:\n{job_block}"
        f"    uses: groovemap-music/automation/.github/workflows/reusable-release.yml@{sha}\n"
    )


class Stand(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.root = Path(cls.tmp.name)
        cls.source = cls.root / "automation"
        cls.source.mkdir()
        cls.git("init", "--quiet", "-b", "main")
        cls.shas = {}
        for label, text in (("v1", SHARED_V1), ("v2", SHARED_V2)):
            target = cls.source / ".github/workflows/reusable-release.yml"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(text)
            cls.git("add", ".")
            cls.git("commit", "--quiet", "-m", label)
            cls.shas[label] = cls.git("rev-parse", "HEAD")
        cls.git("config", "uploadpack.allowAnySHA1InWant", "true")

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    @classmethod
    def git(cls, *args):
        return subprocess.run(["git", "-C", str(cls.source), *args], capture_output=True, text=True, env=GIT_ENV, check=True).stdout.strip()

    def run_check(self, **files):
        directory = Path(tempfile.mkdtemp(dir=self.root))
        for name, text in files.items():
            (directory / f"{name}.yml").write_text(text)
        result = subprocess.run(
            ["python3", "-B", str(HERE / "caller-permissions.py"), "--workflows", str(directory), "--repository-url", str(self.source)],
            capture_output=True, text=True, env=GIT_ENV, check=False,
        )
        return result.returncode, result.stderr


class Behavior(Stand):
    def test_operations_toolkit_v010_release_fails_naming_packages(self):
        code, err = self.run_check(release=TOOLKIT_V010_BROKEN.format(sha=self.shas["v1"]))
        self.assertEqual(code, 1)
        self.assertIn("release.yml:14", err)
        self.assertIn("reusable-release.yml", err)
        self.assertIn("job 'release'", err)
        self.assertIn("missing packages: write", err)
        self.assertIn("attestations: write, contents: read, id-token: write", err)
        self.assertIn("packages is none here", err)

    def test_exact_grants_pass(self):
        top = "  attestations: write\n  contents: read\n  id-token: write\n  packages: write\n"
        self.assertEqual(self.run_check(release=caller(self.shas["v1"], top=top))[0], 0)

    def test_write_implies_read(self):
        top = "  attestations: write\n  contents: write\n  id-token: write\n  packages: write\n"
        self.assertEqual(self.run_check(release=caller(self.shas["v1"], top=top))[0], 0)

    def test_read_does_not_cover_write(self):
        top = "  attestations: write\n  contents: read\n  id-token: write\n  packages: read\n"
        code, err = self.run_check(release=caller(self.shas["v1"], top=top))
        self.assertEqual(code, 1)
        self.assertIn("missing packages: write", err)
        self.assertIn("packages is read here", err)

    def test_write_all_and_read_all(self):
        self.assertEqual(self.run_check(release=caller(self.shas["v1"]).replace("jobs:", "permissions: write-all\njobs:", 1))[0], 0)
        code, err = self.run_check(release=caller(self.shas["v1"]).replace("jobs:", "permissions: read-all\njobs:", 1))
        self.assertEqual(code, 1)
        self.assertIn("missing attestations: write", err)
        self.assertIn("read-all", err)

    def test_job_level_requests_are_all_counted_even_when_skipped(self):
        # v2's image job has an inline flow mapping and github-release has `if: false`; both still count.
        top = "  contents: read\n"
        code, err = self.run_check(release=caller(self.shas["v2"], top=top))
        self.assertEqual(code, 1)
        self.assertIn("missing contents: write", err)
        self.assertIn("job 'github-release'", err)
        self.assertIn("missing packages: write", err)
        self.assertIn("job 'publish-image'", err)

    def test_caller_job_permissions_replace_the_top_level_block(self):
        wide = "  contents: write\n  packages: write\n"
        narrow = "      contents: read\n"
        code, err = self.run_check(release=caller(self.shas["v2"], top=wide, job_permissions=narrow))
        self.assertEqual(code, 1)
        self.assertIn("missing contents: write", err)
        self.assertIn("missing packages: write", err)

    def test_job_level_grant_passes(self):
        job = "      contents: write\n      packages: write\n"
        self.assertEqual(self.run_check(release=caller(self.shas["v2"], job_permissions=job))[0], 0)

    def test_empty_permissions_grant_nothing(self):
        code, err = self.run_check(release=caller(self.shas["v2"]).replace("jobs:", "permissions: {}\njobs:", 1))
        self.assertEqual(code, 1)
        self.assertIn("missing contents: write", err)
        self.assertIn("grants no permissions", err)

    def test_no_permissions_block_is_refused(self):
        code, err = self.run_check(release=caller(self.shas["v2"]))
        self.assertEqual(code, 1)
        self.assertIn("neither the job nor the workflow declares permissions", err)

    def test_each_job_is_compared_with_the_commit_it_pins(self):
        files = {
            "old": caller(self.shas["v1"], top="  attestations: write\n  contents: read\n  id-token: write\n  packages: write\n"),
            "new": caller(self.shas["v2"], top="  contents: read\n"),
        }
        code, err = self.run_check(**files)
        self.assertEqual(code, 1)
        self.assertIn("new.yml", err)
        self.assertNotIn("old.yml", err)

    def test_owner_and_repository_match_without_case(self):
        text = caller(self.shas["v2"], top="  contents: read\n").replace("groovemap-music/automation", "GrooveMap-Music/Automation")
        code, err = self.run_check(release=text)
        self.assertEqual(code, 1)
        self.assertIn("missing contents: write", err)

    def test_the_called_workflow_must_have_block_jobs_too(self):
        self.git("checkout", "--quiet", "-b", "inline", self.shas["v1"])
        target = self.source / ".github/workflows/reusable-release.yml"
        target.write_text("permissions: {}\njobs: {release: {permissions: {packages: write}}}\n")
        self.git("commit", "--quiet", "-am", "inline")
        sha = self.git("rev-parse", "HEAD")
        self.git("checkout", "--quiet", "main")
        code, err = self.run_check(release=caller(sha, top="  contents: read\n"))
        self.assertEqual(code, 1)
        self.assertIn(f"reusable-release.yml@{sha}:2", err)
        self.assertIn("fails closed", err)

    def test_other_uses_are_ignored(self):
        text = "name: x\non: push\npermissions:\n  contents: read\njobs:\n  a:\n    uses: someone/else/.github/workflows/w.yml@main\n"
        self.assertEqual(self.run_check(other=text)[0], 0)

    def test_unfetchable_pin_is_a_fetch_failure_not_a_permission_failure(self):
        code, err = self.run_check(release=caller("0" * 40, top="  contents: read\n"))
        self.assertEqual(code, 2)
        self.assertIn("could not be fetched", err)
        self.assertNotIn("missing", err)

    def test_unpinned_reference_fails(self):
        code, err = self.run_check(release=caller("main", top="  contents: read\n"))
        self.assertEqual(code, 1)
        self.assertIn("not a full commit SHA", err)

    def test_unreadable_yaml_fails_closed_with_the_line(self):
        call = "groovemap-music/automation/.github/workflows/reusable-release.yml@" + self.shas["v1"]
        for label, text, fragment in (
            ("tab", f"permissions:\n\tcontents: read\njobs:\n  a:\n    uses: {call}\n", ":2"),
            ("bad level", f"permissions:\n  contents: reed\njobs:\n  a:\n    uses: {call}\n", ":2"),
            ("inline job", f"permissions:\n  contents: read\njobs:\n  release: {{uses: {call}}}\n", ":4"),
            ("inline jobs", f"permissions:\n  contents: read\njobs: {{release: {{uses: '{call}'}}}}\n", ":3"),
            ("folded uses", f"permissions:\n  contents: read\njobs:\n  release:\n    uses: >-\n      {call}\n", ":5"),
            ("folded permissions", f"jobs:\n  release:\n    permissions: |\n      contents: read\n    uses: {call}\n", ":3"),
            ("odd shorthand", f"permissions: everything\njobs:\n  a:\n    uses: {call}\n", ":"),
            ("tag", f"permissions: !!map\n  contents: read\njobs:\n  a:\n    uses: {call}\n", ":1"),
            ("undefined alias", f"permissions: *p\njobs:\n  a:\n    uses: {call}\n", ":1"),
        ):
            with self.subTest(label):
                code, err = self.run_check(odd=text)
                self.assertEqual(code, 1, err)
                self.assertIn(f"odd.yml{fragment}", err)
                self.assertIn("calls an automation workflow", err)
                self.assertNotIn("startup_failure that", err)

    def test_files_that_never_call_automation_are_never_read(self):
        for label, text in (
            ("quoted on", '"on":\n  push:\n'),
            ("anchor", "x: &a\n  b: 1\ny: *a\n"),
            ("multi-line list", "on:\n  push:\n    branches:\n      - main\n      - [a,\n        b]\n"),
            ("tab", "a:\n\tb: 1\n"),
            ("inline jobs", "jobs: {a: {uses: someone/else/.github/workflows/w.yml@main}}\n"),
            ("comment only", "# groovemap-music/automation/.github/workflows/reusable-release.yml@main\n{{{ not yaml\n"),
            ("not yaml at all", "\x00 [ : :\n"),
        ):
            with self.subTest(label):
                self.assertEqual(self.run_check(other=text)[0], 0)

    def test_every_accepted_spelling_of_a_call_is_still_checked(self):
        sha = self.shas["v2"]
        path = "groovemap-music/automation/.github/workflows/reusable-release.yml"
        spellings = {
            "plain": f"{path}@{sha}",
            "single quoted": f"'{path}@{sha}'",
            "double quoted": f'"{path}@{sha}"',
            "mixed case": f"GrooveMap-Music/AUTOMATION/.github/workflows/reusable-release.yml@{sha}",
            "hex escape": f'"groovemap\\x2dmusic/automation/.github/workflows/reusable-release.yml@{sha}"',
            "unicode escape": f'"\\u0067roovemap-music/automation/.github/workflows/reusable-release.yml@{sha}"',
            "line continuation": f'"groovemap-music/\\\n      automation/.github/workflows/reusable-release.yml@{sha}"',
            "extra spaces": f"   {path}@{sha}   ",
        }
        for label, uses in spellings.items():
            with self.subTest(label):
                text = f"permissions:\n  contents: read\njobs:\n  release:\n    uses: {uses}\n"
                code, err = self.run_check(spelled=text)
                self.assertNotEqual(code, 0, f"{label} was skipped silently")
                self.assertIn("spelled.yml", err)

    def test_calling_files_read_quoted_keys_anchors_and_multi_line_lists(self):
        call = "uses: groovemap-music/automation/.github/workflows/reusable-release.yml@" + self.shas["v2"]
        text = (
            '"on":\n  push:\n    tags:\n      - "v*"\n      - [a,\n        b]\n'
            "permissions: &grant\n  contents: write\n  packages: write\n"
            f"jobs:\n  release:\n    needs:\n      - x\n    {call}\n"
            f"  second:\n    permissions: *grant\n    {call}\n"
            f"  third:\n    <<: &base\n      permissions:\n        contents: write\n        packages: write\n    {call}\n"
        )
        self.assertEqual(self.run_check(anchored=text), (0, ""))
        short = text.replace("contents: write\n  packages", "contents: read\n  packages", 1)
        code, err = self.run_check(anchored=short)
        self.assertEqual(code, 1)
        self.assertIn("missing contents: write", err)
        self.assertIn("job 'release'", err)
        self.assertIn("job 'second'", err)

    def test_escaped_quoted_keys_are_decoded_not_skipped(self):
        call = "groovemap-music/automation/.github/workflows/reusable-release.yml@" + self.shas["v1"]
        for label, text, code_expected, fragment in (
            ("escaped uses", f'permissions:\n  contents: read\njobs:\n  r:\n    "us\\x65s": {call}\n', 1, "missing attestations: write"),
            ("escaped jobs", f'permissions:\n  contents: read\n"jo\\u0062s":\n  r:\n    uses: {call}\n', 1, "missing attestations: write"),
            ("escaped permissions", f'"p\\x65rmissions":\n  attestations: write\n  contents: read\n  id-token: write\n  packages: write\njobs:\n  r:\n    uses: {call}\n', 0, ""),
            ("escaped permissions short", f'"p\\x65rmissions":\n  contents: read\njobs:\n  r:\n    uses: {call}\n', 1, "missing attestations: write"),
            ("invalid escape", f'"jo\\qs":\n  r:\n    uses: {call}\n', 1, "odd.yml:1"),
        ):
            with self.subTest(label):
                code, err = self.run_check(odd=text)
                self.assertEqual(code, code_expected, err)
                self.assertIn(fragment, err)

    def test_a_quoted_key_is_read_not_refused(self):
        call = "groovemap-music/automation/.github/workflows/reusable-release.yml@" + self.shas["v1"]
        text = f"'permissions':\n  contents: read\njobs:\n  r:\n    uses: {call}\n"
        code, err = self.run_check(quoted=text)
        self.assertEqual(code, 1)
        self.assertIn("missing attestations: write", err)

if __name__ == "__main__":
    unittest.main()
