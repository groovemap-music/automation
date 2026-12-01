#!/usr/bin/env python3
"""Behavior tests for the release-note-preserving bump, against a stand-in for Commitizen."""

from __future__ import annotations

import contextlib
import importlib.util
import io
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().with_name("bump_keeping_release_notes.py")
SPEC = importlib.util.spec_from_file_location("bump_keeping_release_notes", SCRIPT)
assert SPEC and SPEC.loader
bump = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bump)

PREAMBLE = "# Changelog\n\nAll notable changes.\n\n"
PREVIOUS = "## v0.1.0 (2026-01-01)\n\n### Release notes\n\nOld notes.\n\n### Feat\n\n- first\n"
GENERATED = "## v0.2.0 (2026-02-01)\n\n### Fix\n\n- **deps**: move the pin\n\n"

# Like `cz bump --changelog`: everything from `Unreleased` up to the latest version is replaced by
# the section generated from commits, and the changelog is written before the bump can still fail.
FAKE_CZ = """
import re, sys
from pathlib import Path
path, generated, status = Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
text = path.read_text(encoding="utf-8")
latest = re.search(r"^## v", text, re.M).start()
unreleased = re.search(r"^##+ .*unreleased", text[:latest], re.M | re.I)
head = text[: unreleased.start() if unreleased else latest]
path.write_text(head + generated + text[latest:], encoding="utf-8")
raise SystemExit(status)
"""


class BumpKeepingReleaseNotesTest(unittest.TestCase):
    def run_bump(self, before: str, generated: str = GENERATED, status: int = 0) -> tuple[int, str, str]:
        with tempfile.TemporaryDirectory() as directory:
            changelog = Path(directory) / "CHANGELOG.md"
            changelog.write_text(before, encoding="utf-8")
            command = (sys.executable, "-c", FAKE_CZ, str(changelog), generated, str(status))
            stderr = io.StringIO()
            with contextlib.redirect_stderr(stderr):
                code = bump.main(command, changelog)
            return code, changelog.read_text(encoding="utf-8"), stderr.getvalue()

    def assert_bumped(self, unreleased: str, notes: str) -> None:
        code, after, _ = self.run_bump(f"{PREAMBLE}{unreleased}{PREVIOUS}")
        self.assertEqual(code, 0)
        expected = f"{PREAMBLE}## v0.2.0 (2026-02-01)\n\n{notes}### Fix\n\n- **deps**: move the pin\n\n{PREVIOUS}"
        self.assertEqual(after, expected)

    def test_release_notes_move_under_the_new_version(self) -> None:
        notes = "### Release notes\n\nMoves the pin. Operators see:\n\n- **Buckets** changed.\n\n"
        self.assert_bumped(f"## Unreleased\n\n{notes}", notes)

    def test_prose_without_a_subheading_becomes_release_notes(self) -> None:
        self.assert_bumped("## Unreleased\n\n- Extract the unit.\n\n", "### Release notes\n\n- Extract the unit.\n\n")

    def test_hand_written_change_groups_nest_inside_the_notes(self) -> None:
        self.assert_bumped(
            "## Unreleased\n\n### Feat\n\n- **tools**: by hand\n\n### Fix\n\n- **deps**: moved;\n  no visible change.\n\n",
            "### Release notes\n\n#### Feat\n\n- **tools**: by hand\n\n#### Fix\n\n- **deps**: moved;\n  no visible change.\n\n",
        )

    def test_a_later_release_notes_heading_is_merged_into_one(self) -> None:
        self.assert_bumped(
            "## [Unreleased]\n\nIntro.\n\n### Release notes\n\nDetail.\n\n",
            "### Release notes\n\nIntro.\n\nDetail.\n\n",
        )

    def test_fenced_headings_are_text(self) -> None:
        notes = "### Release notes\n\nRun:\n\n```sh\n## not a heading\n### nor this\n```\n\n"
        self.assert_bumped(f"## Unreleased\n\n{notes}", notes)

    def test_without_a_hand_written_section_the_bump_output_is_unchanged(self) -> None:
        for unreleased in ("", "## Unreleased\n\n"):
            with self.subTest(unreleased=unreleased):
                self.assert_bumped(unreleased, "")

    def test_a_failed_bump_restores_the_changelog_and_its_status(self) -> None:
        before = f"{PREAMBLE}## Unreleased\n\nKeep me.\n\n{PREVIOUS}"
        code, after, _ = self.run_bump(before, status=17)
        self.assertEqual((code, after), (17, before))

    def test_a_bump_without_one_new_version_heading_restores_and_fails(self) -> None:
        before = f"{PREAMBLE}## Unreleased\n\nKeep me.\n\n{PREVIOUS}"
        code, after, stderr = self.run_bump(before, generated="")
        self.assertEqual((code, after), (1, before))
        self.assertIn("one version heading", stderr)

    def test_text_dropped_outside_the_unreleased_section_restores_and_fails(self) -> None:
        for unreleased in ("## Unreleased\n\nKept.\n\n## Upgrade steps\n\nStop the loaders.\n\n", "### Unreleased\n\nStop the loaders.\n\n"):
            with self.subTest(unreleased=unreleased):
                before = f"{PREAMBLE}{unreleased}{PREVIOUS}"
                code, after, stderr = self.run_bump(before)
                self.assertEqual((code, after), (1, before))
                self.assertIn("Stop the loaders.", stderr)

    def test_default_command_is_the_non_publishing_bump(self) -> None:
        self.assertEqual(bump.COMMAND[:3], ("cz", "bump", "--version-files-only"))
        self.assertIn("--changelog", bump.COMMAND)


if __name__ == "__main__":
    unittest.main()
