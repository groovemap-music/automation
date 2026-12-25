#!/usr/bin/env python3
"""Behavior and documentation contract for consuming the shared scripts.

The interface guide documents one way to consume `publication-hygiene.py`, the database fixture
checker and the release-notes bump wrapper: fetch each at the pinned revision with the
`automation-script` recipe. These tests run that documented recipe against a local stand-in for this
repository (git rewrites the public URL, so nothing uses the network) and fail when any document
recommends vendoring a copy again.
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs" / "interfaces.md"
AUTOMATION_URL = "https://github.com/groovemap-music/automation.git"
SOURCES = {
    "publication-hygiene": "scripts/publication-hygiene.py",
    "validate-database-fixtures": ".github/actions/validate-database-fixtures/validate.py",
    "bump-keeping-release-notes": "scripts/bump_keeping_release_notes.py",
}
GIT_ENV = {
    **{key: value for key, value in os.environ.items() if not key.startswith("GIT_")},
    "GIT_AUTHOR_NAME": "Synthetic",
    "GIT_AUTHOR_EMAIL": "synthetic@example.invalid",
    "GIT_COMMITTER_NAME": "Synthetic",
    "GIT_COMMITTER_EMAIL": "synthetic@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
}


def git(path, *args):
    result = subprocess.run(["git", "-C", str(path), *args], capture_output=True, text=True, env=GIT_ENV, check=False)
    if result.returncode:
        raise AssertionError(result.stderr)
    return result.stdout.strip()


def recipe_text():
    block = DOCS.read_text(encoding="utf-8").split("<!-- automation-script-recipe -->\n```just\n", 1)[1]
    return block.split("```", 1)[0]


def recipe_script(*args):
    body = recipe_text().split("automation-script *args:\n", 1)[1]
    return "\n".join(line[4:] for line in body.split("\n")).replace("{{args}}", " ".join(args))


class Stand:
    """A local `automation` repository whose three shared scripts print a marker, and a caller repository pinning it."""

    def __init__(self, test, marker="one"):
        self.test = test
        self.temporary = Path(tempfile.mkdtemp())
        test.addCleanup(lambda: subprocess.run(["rm", "-rf", str(self.temporary)], check=False))
        self.automation = self.temporary / "automation"
        self.automation.mkdir()
        git(self.automation, "init", "--quiet")
        git(self.automation, "config", "uploadpack.allowAnySHA1InWant", "true")
        self.sha = self.publish(marker)
        self.caller = self.temporary / "caller"
        self.caller.mkdir()
        git(self.caller, "init", "--quiet")
        self.pin(self.sha)

    def publish(self, marker):
        for name, relative in SOURCES.items():
            target = self.automation / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(f"import sys\nprint({marker!r}, '{name}', *sys.argv[1:])\n", encoding="utf-8")
        git(self.automation, "add", "-A")
        git(self.automation, "commit", "--quiet", "-m", f"publish {marker}")
        return git(self.automation, "rev-parse", "HEAD")

    def pin(self, *shas):
        directory = self.caller / ".github" / "workflows"
        directory.mkdir(parents=True, exist_ok=True)
        for old in directory.glob("*.yml"):
            old.unlink()
        for number, sha in enumerate(shas):
            uses = f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{sha} # synthetic\n"
            (directory / f"ci{number}.yml").write_text(f"jobs:\n  required:\n{uses}", encoding="utf-8")

    def run(self, *args, cwd=None):
        env = {
            **GIT_ENV,
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": f"url.{self.automation.as_uri()}.insteadOf",
            "GIT_CONFIG_VALUE_0": AUTOMATION_URL,
        }
        return subprocess.run(["bash", "-c", recipe_script(*args)], cwd=cwd or self.caller, capture_output=True, text=True, env=env, check=False)

    def cache(self):
        return self.caller / ".git" / "automation-scripts" / self.sha


class RecipeTests(unittest.TestCase):
    def test_all_three_scripts_are_fetched_at_the_pin_and_run_offline(self):
        stand = Stand(self)
        self.assertEqual(stand.run("--fetch").returncode, 0)
        for name in SOURCES:
            result = stand.run(name, "arg")
            self.assertEqual((result.returncode, result.stdout), (0, f"one {name} arg\n"), result.stderr)

    def test_the_cached_file_is_the_pinned_commits_bytes_with_its_recorded_digest(self):
        stand = Stand(self)
        self.assertEqual(stand.run("--fetch").returncode, 0)
        for name, relative in SOURCES.items():
            shown = subprocess.run(["git", "-C", str(stand.automation), "show", f"{stand.sha}:{relative}"], capture_output=True, check=True).stdout
            cached = stand.cache() / f"{name}.py"
            self.assertEqual(cached.read_bytes(), shown)
            self.assertEqual((stand.cache() / f"{name}.py.sha256").read_text().strip(), hashlib.sha256(shown).hexdigest())
            self.assertEqual(Path(stand.run("--path", name).stdout.strip()).resolve(), cached.resolve())

    def test_run_before_fetch_exits_two(self):
        stand = Stand(self)
        result = stand.run("publication-hygiene")
        self.assertEqual(result.returncode, 2)
        self.assertIn("run: just automation-script --fetch", result.stderr)

    def test_a_tampered_cache_is_refused(self):
        stand = Stand(self)
        self.assertEqual(stand.run("--fetch").returncode, 0)
        (stand.cache() / "validate-database-fixtures.py").write_text("print('tampered')\n", encoding="utf-8")
        result = stand.run("validate-database-fixtures", ".")
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("tampered", result.stdout)
        self.assertIn("does not match its recorded SHA-256", result.stderr)

    def test_a_moved_pin_never_runs_the_old_script(self):
        stand = Stand(self)
        self.assertEqual(stand.run("--fetch").returncode, 0)
        newer = stand.publish("two")
        stand.pin(newer)
        self.assertEqual(stand.run("bump-keeping-release-notes").returncode, 2)
        self.assertEqual(stand.run("--fetch").returncode, 0)
        self.assertEqual(stand.run("bump-keeping-release-notes").stdout, "two bump-keeping-release-notes\n")

    def test_the_pin_must_be_exactly_one_full_sha(self):
        stand = Stand(self)
        for shas in (("main",), (stand.sha[:12],), (stand.sha, "0" * 40), ()):
            stand.pin(*shas)
            self.assertEqual(stand.run("--fetch").returncode, 2, shas)

    def test_a_failed_fetch_leaves_nothing_behind(self):
        stand = Stand(self)
        stand.pin("0" * 40)
        self.assertNotEqual(stand.run("--fetch").returncode, 0)
        self.assertEqual(stand.run("publication-hygiene").returncode, 2)
        leftovers = list((stand.caller / ".git" / "automation-scripts" / ("0" * 40)).glob("*"))
        self.assertEqual(leftovers, [])

    def test_unknown_names_are_rejected(self):
        stand = Stand(self)
        self.assertEqual(stand.run("--fetch").returncode, 0)
        self.assertEqual(stand.run("something-else").returncode, 2)

    def test_linked_worktrees_share_the_cache(self):
        stand = Stand(self)
        git(stand.caller, "-c", "user.name=s", "-c", "user.email=s@example.invalid", "commit", "--quiet", "--allow-empty", "-m", "root")
        self.assertEqual(stand.run("--fetch").returncode, 0)
        linked = stand.temporary / "linked"
        git(stand.caller, "worktree", "add", "--quiet", "--detach", str(linked), "HEAD")
        (linked / ".github" / "workflows").mkdir(parents=True)
        for workflow in (stand.caller / ".github" / "workflows").glob("*.yml"):
            (linked / ".github" / "workflows" / workflow.name).write_text(workflow.read_text(encoding="utf-8"), encoding="utf-8")
        result = stand.run("publication-hygiene", cwd=linked)
        self.assertEqual((result.returncode, result.stdout), (0, "one publication-hygiene\n"), result.stderr)

    def test_the_recipe_fetches_exactly_the_scripts_the_repository_ships(self):
        for relative in SOURCES.values():
            self.assertTrue((ROOT / relative).is_file(), relative)


class NoVendoringAdviceTests(unittest.TestCase):
    """No document recommends vendoring a shared script; a mention must call the practice deprecated or forbid it."""

    DOCUMENTS = sorted((ROOT / "docs").glob("*.md")) + [ROOT / "README.md"] + [ROOT / relative for relative in SOURCES.values()]

    def paragraphs(self, path):
        return re.split(r"\n\s*\n", path.read_text(encoding="utf-8"))

    def test_every_mention_of_vendoring_is_a_deprecation(self):
        offenders = []
        for path in self.DOCUMENTS:
            if not path.exists():
                continue
            for paragraph in self.paragraphs(path):
                if re.search(r"\bvendor", paragraph, re.IGNORECASE) and not re.search(
                    r"deprecated|do not vendor|not vendor", paragraph, re.IGNORECASE
                ):
                    offenders.append(f"{path.relative_to(ROOT)}: {paragraph.strip()[:80]}")
        self.assertEqual(offenders, [])

    def test_the_documents_name_the_one_way_and_how_to_migrate(self):
        guide = DOCS.read_text(encoding="utf-8")
        self.assertIn("Vendored copies are deprecated.", guide)
        self.assertIn("To migrate in one step", guide)
        for name in SOURCES:
            self.assertIn(name, recipe_text())
        contract = (ROOT / "docs" / "justfile-contract.md").read_text(encoding="utf-8")
        self.assertIn("automation-script --path bump-keeping-release-notes", contract)


if __name__ == "__main__":
    unittest.main()
