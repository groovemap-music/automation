#!/usr/bin/env python3
"""Behavior tests for the copyable pin-check job in docs/interfaces.md.

The test cuts the job's shell script out of the guide and runs it with bash in a synthetic caller
checkout, against a local repository that stands in for groovemap-music/automation, so it needs no
network.
"""

from __future__ import annotations

import os
import re
import subprocess
import tempfile
import textwrap
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GUIDE = (ROOT / "docs/interfaces.md").read_text(encoding="utf-8")
GIT_ENV = {
    **{k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
    "GIT_AUTHOR_NAME": "Synthetic", "GIT_AUTHOR_EMAIL": "synthetic@example.invalid",
    "GIT_COMMITTER_NAME": "Synthetic", "GIT_COMMITTER_EMAIL": "synthetic@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull,
}
CALL = "    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{sha} # {tag}\n"


def git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), *args], env=GIT_ENV, capture_output=True, text=True, check=True).stdout.strip()


def job_yaml():
    match = re.search(r"<!-- pin-check -->\n```yaml\n(.*?)^```", GUIDE, re.M | re.S)
    assert match, "docs/interfaces.md has no <!-- pin-check --> block"
    return match.group(1)


def job_script():
    lines = job_yaml().split("\n")
    start = next(i for i, line in enumerate(lines) if line.strip() == "run: |") + 1
    body = []
    for line in lines[start:]:
        if line.strip() and not line.startswith(" " * 10):
            break
        body.append(line)
    return textwrap.dedent("\n".join(body))


class PinCheck(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.scratch = Path(scratch.name)
        self.upstream = self.scratch / "upstream"
        self.upstream.mkdir()
        git(self.upstream, "init", "--quiet")
        git(self.upstream, "commit", "--quiet", "--allow-empty", "-m", "one")
        git(self.upstream, "tag", "-a", "v1.0.0", "-m", "v1.0.0")
        self.one = git(self.upstream, "rev-parse", "HEAD")
        git(self.upstream, "commit", "--quiet", "--allow-empty", "-m", "two")
        git(self.upstream, "tag", "v2.0.0")  # lightweight: the tag line is the commit
        self.two = git(self.upstream, "rev-parse", "HEAD")
        self.caller = self.scratch / "caller"
        (self.caller / ".github/workflows").mkdir(parents=True)

    def run_job(self, *calls, extra=""):
        text = "name: CI\njobs:\n" + extra
        for index, (sha, tag) in enumerate(calls):
            text += f"  job{index}:\n" + CALL.format(sha=sha, tag=tag)
        (self.caller / ".github/workflows/ci.yml").write_text(text, encoding="utf-8")
        env = {**GIT_ENV, "AUTOMATION_URL": str(self.upstream)}
        return subprocess.run(["bash", "-c", job_script()], cwd=self.caller, env=env, capture_output=True, text=True)

    def test_the_guide_job_is_a_plain_runner_job_that_requires_nothing_from_the_pinned_workflow(self):
        yaml = job_yaml()
        self.assertIn("runs-on: ubuntu-24.04", yaml)
        self.assertNotIn("reusable-ci.yml", yaml.replace("groovemap-music/automation/[^", ""))
        self.assertIn("persist-credentials: false", yaml)
        self.assertRegex(yaml, r"actions/checkout@[0-9a-f]{40} # v\d")

    def test_annotated_and_lightweight_pins_that_match_pass(self):
        result = self.run_job((self.one, "v1.0.0"), (self.two, "v2.0.0"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_a_pin_to_another_commit_fails(self):
        result = self.run_job((self.two, "v1.0.0"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("is not the commit of v1.0.0", result.stdout)

    def test_an_older_release_under_a_newer_label_fails(self):
        result = self.run_job((self.one, "v2.0.0"))
        self.assertEqual(result.returncode, 1)

    def test_an_unknown_tag_fails(self):
        result = self.run_job((self.one, "v9.9.9"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("v9.9.9 is not a tag", result.stdout)

    def test_a_pin_without_a_version_comment_or_sha_fails(self):
        for use in (
            f"groovemap-music/automation/.github/workflows/reusable-ci.yml@{self.one}",
            "groovemap-music/automation/.github/workflows/reusable-ci.yml@main # v1.0.0",
            f"groovemap-music/automation/.github/workflows/reusable-ci.yml@{self.one} # main",
        ):
            (self.caller / ".github/workflows/ci.yml").write_text(f"jobs:\n  a:\n    uses: {use}\n", encoding="utf-8")
            result = subprocess.run(["bash", "-c", job_script()], cwd=self.caller, env={**GIT_ENV, "AUTOMATION_URL": str(self.upstream)}, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1, use)
            self.assertIn("pin the shared workflow as", result.stdout)

    def test_one_bad_pin_among_good_ones_fails(self):
        result = self.run_job((self.one, "v1.0.0"), (self.two, "v1.0.0"))
        self.assertEqual(result.returncode, 1)

    def test_no_pin_at_all_fails(self):
        result = self.run_job()
        self.assertEqual(result.returncode, 1)
        self.assertIn("no groovemap-music/automation pin found", result.stdout)


if __name__ == "__main__":
    unittest.main()
