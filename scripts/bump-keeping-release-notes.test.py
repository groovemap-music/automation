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
from unittest import mock


SCRIPT = Path(__file__).resolve().with_name("bump_keeping_release_notes.py")
SPEC = importlib.util.spec_from_file_location("bump_keeping_release_notes", SCRIPT)
assert SPEC and SPEC.loader
bump = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bump)

PREAMBLE = "# Changelog\n\nAll notable changes.\n\n"
PREVIOUS = "## v0.1.0 (2026-01-01)\n\n### Release notes\n\nOld notes.\n\n### Feat\n\n- first\n"
GENERATED = "## v0.2.0 (2026-02-01)\n\n### Fix\n\n- **deps**: move the pin\n\n"

# Like `cz bump --changelog`: it scans the file top-down the way Commitizen's changelog formats do, so
# a heading that merely holds a version number, even inside the notes, counts as the latest version.
# Everything from `Unreleased` up to that heading is replaced by the section generated from commits,
# and the changelog is written before the bump can still fail.
FAKE_CZ = """
import re, sys
from pathlib import Path
path, generated, status = Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
start = end = latest = level = None
for index, line in enumerate(lines):
    text = line.strip().lower()
    title = re.match(r"^(#+) (.*)$", text)
    if "unreleased" in text and title:
        start, level = index, len(title.group(1))
        continue
    if level and title and len(title.group(1)) == level:
        end = index
    if title and re.search(r"v?\\d+\\.\\d+", title.group(2)):
        latest = index
        break
if start is not None and end is None:
    end = latest
out = []
for index, line in enumerate(lines):
    if index == start:
        skip = True
    elif index == end:
        skip = False
    if index == latest:
        out.append(generated)
    if not (start is not None and start <= index < end):
        out.append(line)
path.write_text("".join(out), encoding="utf-8")
raise SystemExit(status)
"""


class BumpKeepingReleaseNotesTest(unittest.TestCase):
    def run_bump(self, before: str, generated: str = GENERATED, status: int = 0, config: dict[str, str] | None = None) -> tuple[int, str, str]:
        with tempfile.TemporaryDirectory() as directory:
            for name, content in (config or {}).items():
                (Path(directory) / name).write_text(content, encoding="utf-8")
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

    def test_release_notes_alone_move_under_the_new_version(self) -> None:
        notes = "### Release notes\n\nMoves the pin. Operators see:\n\n- **Buckets** changed.\n\n"
        self.assert_bumped(f"## Unreleased\n\n{notes}", notes)

    def test_prose_without_a_subheading_becomes_release_notes(self) -> None:
        self.assert_bumped("## Unreleased\n\n- Extract the unit.\n\n", "### Release notes\n\n- Extract the unit.\n\n")

    def assert_refused(self, unreleased: str, *named: str, config: dict[str, str] | None = None) -> str:
        before = f"{PREAMBLE}{unreleased}{PREVIOUS}"
        code, after, stderr = self.run_bump(before, config=config)
        self.assertEqual((code, after), (1, before))
        self.assertIn("move each one under '### Release notes'", stderr)
        for line in named:
            self.assertIn(line, stderr)
        return stderr

    def test_release_notes_beside_generated_sections_stay_and_the_sections_are_not_repeated(self) -> None:
        notes = "### Release notes\n\nMoves the pin.\n\n"
        for unreleased in (f"{notes}### Fix\n\n- **deps**: move the pin\n\n", f"### Fix\n\n- **deps**: move the pin\n\n{notes}"):
            with self.subTest(unreleased=unreleased):
                self.assert_bumped(f"## Unreleased\n\n{unreleased}", notes)

    def test_generated_sections_alone_leave_no_release_notes(self) -> None:
        for unreleased in ("### Fix\n\n- **deps**: move the pin\n\n", "### Fix\n\n- **deps**: move\n  the   pin\n\n", "### Feat\n\n"):
            with self.subTest(unreleased=unreleased):
                self.assert_bumped(f"## Unreleased\n\n{unreleased}", "")

    def test_wrapped_and_repeated_sections_match_each_generated_group(self) -> None:
        generated = "## v0.2.0 (2026-02-01)\n\n### Feat\n\n- **tools**: add one\n- add two\n\n### Fix\n\n- **deps**: move the pin\n\n"
        before = f"{PREAMBLE}## Unreleased\n\n### Fix\n\n- **deps**: move the\npin\n\n### Feat\n\n- add two\n- **tools**: add\n  one\n\n{PREVIOUS}"
        code, after, _ = self.run_bump(before, generated=generated)
        self.assertEqual((code, after), (0, f"{PREAMBLE}{generated}{PREVIOUS}"))

    def test_a_reworded_entry_restores_and_names_only_the_lines_to_move(self) -> None:
        stderr = self.assert_refused(
            "## Unreleased\n\n### Fix\n\n- **deps**: move the pin\n- **deps**: moved;\n  no visible change.\n\n",
            "under '### Fix': - **deps**: moved;\n",
            "under '### Fix':   no visible change.\n",
        )
        self.assertNotIn("move the pin", stderr)

    def test_anything_commitizen_did_not_write_in_a_change_type_section_restores_and_fails(self) -> None:
        entry = "- **deps**: move the pin"
        for section, named in (
            (f"### Fix\n\n{entry}\n\nOperators see no change.", "Operators see no change."),
            (f"### Fix\n\n{entry}\n\n  Indented detail.", "Indented detail."),
            (f"### Fix\n\n{entry}\n  - nested detail", "nested detail"),
            (f"### Fix\n\n#### By hand\n\n{entry}", "#### By hand"),
            (f"### Fix\n\n```\n{entry}\n```", "```"),
            (f"### Feat\n\n{entry}", f"under '### Feat': {entry}"),
            ("### Perf\n\n- faster by hand", "under '### Perf': - faster by hand"),
            ("### BREAKING CHANGE\n\n- removed by hand", "removed by hand"),
        ):
            with self.subTest(section=section):
                self.assert_refused(f"## Unreleased\n\n### Release notes\n\nKept.\n\n{section}\n\n", named)

    def assert_duplicate_refused(self, unreleased: str, *named: str) -> None:
        before = f"{PREAMBLE}{unreleased}{PREVIOUS}"
        code, after, stderr = self.run_bump(before)
        self.assertEqual((code, after), (1, before))
        self.assertIn("repeat an entry Commitizen generated", stderr)
        self.assertIn("drop each one", stderr)
        for line in named:
            self.assertIn(line, stderr)

    def test_a_release_note_repeating_a_generated_entry_restores_and_names_it(self) -> None:
        self.assert_duplicate_refused(
            "## Unreleased\n\n### Release notes\n\nKept.\n\n- **deps**: move the pin\n\n",
            "  - **deps**: move the pin",
        )

    def test_a_release_note_without_the_scope_prefix_still_repeats_the_entry(self) -> None:
        self.assert_duplicate_refused(
            "## Unreleased\n\n### Release notes\n\n- move the pin\n\n",
            "  - move the pin",
        )

    def test_a_wrapped_release_note_repeating_a_generated_entry_restores_and_names_it(self) -> None:
        self.assert_duplicate_refused(
            "## Unreleased\n\n### Release notes\n\n- **deps**: move\n  the   pin\n\n",
            "  - **deps**: move the pin",
        )

    def test_a_duplicate_written_as_prose_outside_a_release_notes_heading_is_refused(self) -> None:
        self.assert_duplicate_refused(
            "## Unreleased\n\n- **deps**: move the pin\n\n",
            "  - **deps**: move the pin",
        )

    def test_a_release_note_that_only_rewords_an_entry_or_is_prose_is_kept(self) -> None:
        for notes in (
            "- **deps**: moved the pin; no visible change.",
            "Moves the pin so operators see the new bucket sizes.",
            "- **Buckets** changed; move the pin first.",
        ):
            with self.subTest(notes=notes):
                body = f"### Release notes\n\n{notes}\n\n"
                self.assert_bumped(f"## Unreleased\n\n{body}", body)

    def test_other_level_three_sections_nest_inside_the_notes(self) -> None:
        self.assert_bumped(
            "## Unreleased\n\n### Release notes\n\n#### Detail\n\nText.\n\n### Upgrade steps\n\n#### Loaders\n\nStop them.\n\n",
            "### Release notes\n\n#### Detail\n\nText.\n\n#### Upgrade steps\n\n##### Loaders\n\nStop them.\n\n",
        )

    def test_change_types_follow_the_commitizen_configuration(self) -> None:
        renamed = '[tool.commitizen]\nname = "cz_conventional_commits"\nchange_type_map = { fix = "Repairs" }\n'
        customized = '[tool.commitizen]\nname = "cz_customize"\n[tool.commitizen.customize]\nchange_type_order = ["Chores"]\n'
        for config, title in (({"pyproject.toml": renamed}, "Repairs"), ({".cz.toml": customized}, "Chores"), ({".cz.toml": "", "pyproject.toml": renamed}, "Repairs")):
            with self.subTest(config=config):
                self.assert_refused(f"## Unreleased\n\n### {title}\n\n- by hand\n\n", f"under '### {title}': - by hand", config=config)
        # A title that this configuration does not use is an ordinary hand-written section.
        before = f"{PREAMBLE}## Unreleased\n\n### Perf\n\n- by hand\n\n{PREVIOUS}"
        code, after, _ = self.run_bump(before, config={"pyproject.toml": renamed})
        self.assertEqual(code, 0)
        self.assertIn("### Release notes\n\n#### Perf\n\n- by hand\n\n### Fix", after)

    def test_an_unreadable_configuration_restores_and_fails(self) -> None:
        before = f"{PREAMBLE}## Unreleased\n\nKeep me.\n\n{PREVIOUS}"
        code, after, _ = self.run_bump(before, config={"pyproject.toml": "[tool.commitizen\n"})
        self.assertEqual((code, after), (1, before))

    def test_a_later_release_notes_heading_is_merged_into_one(self) -> None:
        self.assert_bumped(
            "## [Unreleased]\n\nIntro.\n\n### Release notes\n\nDetail.\n\n",
            "### Release notes\n\nIntro.\n\nDetail.\n\n",
        )

    def test_a_version_in_a_notes_heading_does_not_repeat_the_previous_release(self) -> None:
        notes = "### Release notes\n\nIntro.\n\n#### Container homes are scanned for v0.1.0 callers\n\nBody.\n\n"
        self.assert_bumped(f"## Unreleased\n\n{notes}", notes)
        code, after, _ = self.run_bump(f"{PREAMBLE}## Unreleased\n\n{notes}{PREVIOUS}")
        self.assertEqual((code, after.count("## v0.1.0"), after.count("Old notes."), after.count("Body.")), (0, 1, 1, 1))

    def test_a_word_unreleased_in_a_notes_heading_keeps_the_notes_once(self) -> None:
        notes = "### Release notes\n\n#### Notes on unreleased builds\n\nBody.\n\n"
        self.assert_bumped(f"## Unreleased\n\n{notes}", notes)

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

    def write_changelog(self, before: str) -> Path:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        changelog = Path(directory.name) / "CHANGELOG.md"
        changelog.write_bytes(before.encode("utf-8"))
        return changelog

    def test_a_missing_command_restores_the_changelog_with_a_one_line_error(self) -> None:
        before = f"{PREAMBLE}## Unreleased\n\nKeep me.\n\n{PREVIOUS}"
        changelog = self.write_changelog(before)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            code = bump.main(("definitely-not-a-command-cz",), changelog)
        self.assertNotEqual(code, 0)
        self.assertEqual(changelog.read_bytes(), before.encode("utf-8"))
        self.assertEqual(len(stderr.getvalue().splitlines()), 1)
        self.assertIn("definitely-not-a-command-cz", stderr.getvalue())

    def test_an_interrupted_bump_restores_the_changelog_and_reraises(self) -> None:
        before = f"{PREAMBLE}## Unreleased\n\nKeep me.\n\n{PREVIOUS}"
        changelog = self.write_changelog(before)

        def interrupted(*_args: object, **_kwargs: object) -> None:
            self.assertNotIn(b"Keep me.", changelog.read_bytes())  # the notes were set aside for the run
            raise KeyboardInterrupt

        with mock.patch.object(bump.subprocess, "run", side_effect=interrupted), self.assertRaises(KeyboardInterrupt):
            bump.main(("cz",), changelog)
        self.assertEqual(changelog.read_bytes(), before.encode("utf-8"))

    def test_an_unexpected_error_in_the_merge_restores_the_changelog_and_reraises(self) -> None:
        before = f"{PREAMBLE}## Unreleased\n\nKeep me.\n\n{PREVIOUS}"
        changelog = self.write_changelog(before)
        command = (sys.executable, "-c", FAKE_CZ, str(changelog), GENERATED, "0")
        with mock.patch.object(bump, "keep_release_notes", side_effect=RuntimeError("boom")), self.assertRaises(RuntimeError):
            bump.main(command, changelog)
        self.assertEqual(changelog.read_bytes(), before.encode("utf-8"))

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
