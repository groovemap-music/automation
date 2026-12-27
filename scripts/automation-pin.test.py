#!/usr/bin/env python3
"""Behavior tests for the copyable Automation pin job job in docs/interfaces.md.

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
    match = re.search(r"<!-- automation-pin -->\n```yaml\n(.*?)^```", GUIDE, re.M | re.S)
    assert match, "docs/interfaces.md has no <!-- automation-pin --> block"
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


def script_against(upstream):
    """The guide's script, with the GitHub URL replaced by a local repository."""
    script = job_script()
    lines = script.split("\n")
    index = next(i for i, line in enumerate(lines) if line.startswith("url="))
    lines[index] = f"url={upstream}"
    return "\n".join(lines)


class AutomationPin(unittest.TestCase):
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

    def run_text(self, workflow):
        """Run the job's script over a ci.yml made of `workflow` plus the guide's own job."""
        text = "name: CI\non: pull_request\njobs:\n" + workflow + job_yaml()
        (self.caller / ".github/workflows/ci.yml").write_text(text, encoding="utf-8")
        return subprocess.run(["bash", "-c", script_against(self.upstream)], cwd=self.caller, env=GIT_ENV, capture_output=True, text=True)

    def run_calls(self, *calls):
        return self.run_text("".join(f"  job{i}:\n" + CALL.format(sha=s, tag=t) for i, (s, t) in enumerate(calls)))

    def good(self):
        return f"  good:\n    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{self.one} # v1.0.0\n"

    def test_the_guide_job_is_a_plain_runner_job(self):
        yaml = job_yaml()
        self.assertIn("name: Automation pin", yaml)
        self.assertIn("runs-on: ubuntu-24.04", yaml)
        self.assertIn("persist-credentials: false", yaml)
        self.assertRegex(yaml, r"actions/checkout@[0-9a-f]{40} # v\d")
        self.assertNotIn("reusable-ci.yml", yaml)

    def test_annotated_and_lightweight_pins_that_match_pass_with_the_job_in_the_file(self):
        result = self.run_calls((self.one, "v1.0.0"), (self.two, "v2.0.0"))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_a_pin_to_another_commit_fails(self):
        result = self.run_calls((self.two, "v1.0.0"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("is not the commit of v1.0.0", result.stdout)

    def test_an_older_release_under_a_newer_label_fails(self):
        self.assertEqual(self.run_calls((self.one, "v2.0.0")).returncode, 1)

    def test_an_unknown_tag_fails(self):
        result = self.run_calls((self.one, "v9.9.9"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("v9.9.9 is not a release tag", result.stdout)

    def test_one_bad_pin_among_good_ones_fails(self):
        self.assertEqual(self.run_calls((self.one, "v1.0.0"), (self.two, "v1.0.0")).returncode, 1)

    def test_a_malformed_call_next_to_a_good_pin_fails(self):
        base = "groovemap-music/automation/.github/workflows/reusable-ci.yml"
        cases = {
            "quoted": f'    uses: "{base}@{self.one} # v1.0.0"\n',
            "quoted with a bad pin": f'    uses: "Groovemap-music/automation/.github/workflows/reusable-ci.yml@bad"\n',
            "re-cased": f"    uses: Groovemap-Music/Automation/.github/workflows/reusable-ci.yml@{self.one} # v1.0.0\n",
            "fork": f"    uses: someone/automation/.github/workflows/reusable-ci.yml@{self.one} # v1.0.0\n",
            "fork of the organization": f"    uses: groovemap-music/automation-fork/.github/workflows/reusable-ci.yml@{self.one} # v1.0.0\n",
            "branch": f"    uses: {base}@main # v1.0.0\n",
            "no comment": f"    uses: {base}@{self.one}\n",
            "wrong comment": f"    uses: {base}@{self.one} # main\n",
            "flow mapping": f"    {{uses: {base}@{self.one} # v1.0.0}}\n",
        }
        for name, bad in cases.items():
            result = self.run_text(self.good() + "  bad:\n" + bad)
            self.assertEqual(result.returncode, 1, f"{name}: {result.stdout}")

    def test_harmless_mentions_pass(self):
        result = self.run_text(
            self.good()
            + "  docs:\n    runs-on: ubuntu-24.04\n    steps:\n"
            + "      # see docs/automation-pin.md\n"
            + "      - run: python3 scripts/automation_pin.py\n"
            + "      - run: docker pull ghcr.io/groovemap-music/some-image@sha256:abc\n"
            + "      - run: echo groovemap-music/other-repo\n"
        )
        self.assertEqual(result.returncode, 0, result.stdout)

    def test_a_carriage_return_fails(self):
        result = self.run_text(self.good().replace("\n", "\r\n"))
        self.assertEqual(result.returncode, 1)
        self.assertIn("carriage return", result.stdout)

    def test_a_yaml_file_is_read_too(self):
        (self.caller / ".github/workflows/extra.yaml").write_text(
            f"jobs:\n  x:\n    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{self.two} # v1.0.0\n", encoding="utf-8")
        self.assertEqual(self.run_text(self.good()).returncode, 1)

    def test_no_pin_at_all_fails(self):
        result = self.run_text("")
        self.assertEqual(result.returncode, 1)
        self.assertIn("no pinned call found", result.stdout)


if __name__ == "__main__":
    unittest.main()
