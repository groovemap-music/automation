"""Behavior tests for the CHANGELOG.md check and the version tags; every fixture repository is synthetic."""
import importlib.util
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts/changelog.py"
sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location("changelog", SCRIPT)
changelog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(changelog)

GIT_ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "Synthetic",
    "GIT_AUTHOR_EMAIL": "synthetic@example.invalid",
    "GIT_COMMITTER_NAME": "Synthetic",
    "GIT_COMMITTER_EMAIL": "synthetic@example.invalid",
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_SYSTEM": os.devnull,
}


def git(repo, *args):
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, env=GIT_ENV, check=False)
    assert result.returncode == 0, result.stderr
    return result.stdout.strip()


def run(repo, *args):
    return subprocess.run(
        [sys.executable, "-B", str(SCRIPT), "--repo", str(repo), *args], capture_output=True, text=True, env=GIT_ENV, check=False
    )


def document(unreleased="", versions=()):
    """A CHANGELOG.md with the given Unreleased body and (version, date, revision, body) sections."""
    parts = ["# Changelog\n\nIntro.\n\n## Unreleased\n\n" + unreleased]
    for version, date, revision, body in versions:
        parts.append(f"## {version} ({date})\n\nRevision: `{revision}`\n\n{body}")
    return "\n".join(parts)


ENTRY = "### Something changed\n\nIt changed. No caller action.\n"
BREAKING = "### Something broke (breaking)\n\nIt broke.\n\n**Caller action required.** Do the thing.\n"


class Repository:
    """A throwaway repository with a few commits to name as revisions."""

    def __init__(self, test):
        self.directory = tempfile.TemporaryDirectory()
        test.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "repo"
        self.path.mkdir()
        git(self.path, "init", "--quiet", "--initial-branch=main")
        git(self.path, "config", "commit.gpgsign", "false")
        git(self.path, "config", "tag.gpgsign", "false")

    def commit(self, message, files=None):
        for name, content in (files or {}).items():
            target = self.path / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        git(self.path, "add", "--all")
        git(self.path, "commit", "--quiet", "--allow-empty", "-m", message)
        return git(self.path, "rev-parse", "HEAD")

    def write_changelog(self, text, message="docs(changelog): update"):
        return self.commit(message, {"CHANGELOG.md": text})

    def check(self):
        return run(self.path, "check")


class StructureTests(unittest.TestCase):
    def issues(self, text):
        return changelog.parse(text)[1]

    def test_versions_with_entries_parse_cleanly(self):
        text = document(ENTRY, [("v0.2.0", "2026-02-01", "b" * 40, BREAKING), ("v0.1.0", "2026-01-01", "a" * 40, ENTRY)])
        sections, issues = changelog.parse(text)
        self.assertEqual(issues, [])
        self.assertEqual([s.version for s in sections], ["", "v0.2.0", "v0.1.0"])
        self.assertEqual(sections[1].revision, "b" * 40)
        self.assertTrue(sections[1].entries[0].breaking)

    def test_breaking_entry_without_caller_action_fails(self):
        issues = self.issues(document("### Something broke (breaking)\n\nIt broke.\n"))
        self.assertTrue(any("has no paragraph starting" in issue for issue in issues), issues)

    def test_caller_action_in_an_entry_not_marked_breaking_fails(self):
        issues = self.issues(document("### Quiet change\n\n**Caller action required.** Do it.\n"))
        self.assertTrue(any("end its title with ' (breaking)'" in issue for issue in issues), issues)

    def test_caller_action_outside_any_entry_fails(self):
        issues = self.issues(document("**Caller action required.** Do it.\n"))
        self.assertTrue(any("must belong to" in issue for issue in issues), issues)

    def test_caller_action_must_start_a_paragraph(self):
        issues = self.issues(document("### Broke (breaking)\n\nIt broke; **Caller action required.** mid-line.\n"))
        self.assertTrue(any("has no paragraph starting" in issue for issue in issues), issues)

    def test_unreleased_must_come_first(self):
        text = "# Changelog\n\n## v0.1.0 (2026-01-01)\n\nRevision: `" + "a" * 40 + "`\n\n## Unreleased\n"
        issues = self.issues(text)
        self.assertTrue(any("first level-2 heading must be '## Unreleased'" in issue for issue in issues), issues)
        self.assertTrue(any("must be the first level-2 heading" in issue for issue in issues), issues)

    def test_title_line_is_required(self):
        self.assertTrue(any("'# Changelog'" in issue for issue in self.issues("# Notes\n\n## Unreleased\n")))

    def test_malformed_version_heading_fails(self):
        for heading in ("## 0.1.0 (2026-01-01)", "## v0.1 (2026-01-01)", "## v0.1.0 - 2026-01-01", "## v0.1.0"):
            with self.subTest(heading=heading):
                issues = self.issues(f"# Changelog\n\n## Unreleased\n\n{heading}\n\nRevision: `{'a' * 40}`\n")
                self.assertTrue(any("version heading must read" in issue for issue in issues), issues)

    def test_version_needs_a_full_revision_first(self):
        for body in ("Some text.\n\nRevision: `" + "a" * 40 + "`\n", "Revision: `abc1234`\n", "Revision: " + "a" * 40 + "\n", ""):
            with self.subTest(body=body):
                issues = self.issues(f"# Changelog\n\n## Unreleased\n\n## v0.1.0 (2026-01-01)\n\n{body}")
                self.assertTrue(any("must be 'Revision:" in issue for issue in issues), issues)

    def test_versions_must_descend(self):
        text = document("", [("v0.1.0", "2026-01-01", "a" * 40, ""), ("v0.2.0", "2026-01-01", "b" * 40, "")])
        self.assertTrue(any("must be lower than v0.1.0" in issue for issue in self.issues(text)))
        numeric = document("", [("v0.10.0", "2026-02-01", "a" * 40, ""), ("v0.9.0", "2026-01-01", "b" * 40, "")])
        self.assertEqual(self.issues(numeric), [])

    def test_duplicate_versions_and_backward_dates_fail(self):
        same = document("", [("v0.1.0", "2026-01-01", "a" * 40, ""), ("v0.1.0", "2026-01-01", "b" * 40, "")])
        self.assertTrue(any("more than once" in issue for issue in self.issues(same)))
        dates = document("", [("v0.2.0", "2026-01-01", "a" * 40, ""), ("v0.1.0", "2026-02-01", "b" * 40, "")])
        self.assertTrue(any("is dated after" in issue for issue in self.issues(dates)))

    def test_notes_are_the_heading_and_body(self):
        text = document("", [("v0.1.0", "2026-01-01", "a" * 40, BREAKING + "\n\n")])
        section = changelog.parse(text)[0][1]
        self.assertEqual(section.notes(), f"v0.1.0 (2026-01-01)\n\nRevision: `{'a' * 40}`\n\n{BREAKING}")


class HistoryTests(unittest.TestCase):
    def test_versions_naming_commits_in_history_pass(self):
        repo = Repository(self)
        first = repo.commit("feat: first")
        second = repo.commit("feat: second")
        repo.write_changelog(document(ENTRY, [("v0.2.0", "2026-02-01", second, ENTRY), ("v0.1.0", "2026-01-01", first, ENTRY)]))
        result = repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("not tagged here yet: v0.2.0, v0.1.0", result.stdout)

    def test_revision_that_is_not_a_commit_fails(self):
        repo = Repository(self)
        repo.write_changelog(document("", [("v0.1.0", "2026-01-01", "0" * 40, "")]))
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("which is not a commit here", result.stderr)

    def test_revision_off_the_checked_out_history_fails(self):
        repo = Repository(self)
        repo.commit("feat: base")
        git(repo.path, "switch", "--quiet", "-c", "side")
        side = repo.commit("feat: unreviewed")
        git(repo.path, "switch", "--quiet", "main")
        repo.write_changelog(document("", [("v0.1.0", "2026-01-01", side, "")]))
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("which HEAD does not contain", result.stderr)

    def test_newer_version_must_descend_from_older_revision(self):
        repo = Repository(self)
        first = repo.commit("feat: first")
        second = repo.commit("feat: second")
        swapped = document("", [("v0.2.0", "2026-02-01", first, ""), ("v0.1.0", "2026-01-01", second, "")])
        repo.write_changelog(swapped)
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("the revision of v0.2.0 must descend from the revision of v0.1.0", result.stderr)
        repo.write_changelog(document("", [("v0.2.0", "2026-02-01", first, ""), ("v0.1.0", "2026-01-01", first, "")]))
        self.assertEqual(repo.check().returncode, 1)

    def test_breaking_commit_without_a_caller_action_fails(self):
        repo = Repository(self)
        repo.write_changelog(document())
        sha = repo.commit("fix(ci)!: require a new input", {"workflow.yml": "changed\n"})
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"commit {sha[:12]} (fix(ci)!: require a new input) is marked breaking", result.stderr)

    def test_breaking_footer_counts_as_breaking(self):
        repo = Repository(self)
        repo.write_changelog(document())
        repo.commit("fix(ci): require a new input\n\nBody.\n\nBREAKING CHANGE: callers must pass it.", {"w.yml": "x\n"})
        self.assertEqual(repo.check().returncode, 1)
        repo2 = Repository(self)
        repo2.write_changelog(document())
        repo2.commit("feat!: drop an input\n\nBREAKING-CHANGE: gone.", {"w.yml": "x\n"})
        self.assertEqual(repo2.check().returncode, 1)

    def test_caller_action_added_by_a_later_commit_does_not_count(self):
        repo = Repository(self)
        repo.write_changelog(document())
        repo.commit("feat(ci)!: require a new input", {"workflow.yml": "changed\n"})
        repo.write_changelog(document(BREAKING), "docs(changelog): note it afterwards")
        self.assertEqual(repo.check().returncode, 1)

    def test_breaking_commit_that_adds_its_caller_action_passes(self):
        repo = Repository(self)
        repo.write_changelog(document())
        repo.commit("feat(ci)!: require a new input", {"workflow.yml": "changed\n", "CHANGELOG.md": document(BREAKING)})
        result = repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unmarked_and_merge_commits_are_not_breaking(self):
        repo = Repository(self)
        repo.write_changelog(document())
        git(repo.path, "switch", "--quiet", "-c", "topic")
        repo.commit("fix: an ordinary fix that mentions feat!: in its body\n\nNot BREAKING CHANGE: inline.", {"a": "1\n"})
        git(repo.path, "switch", "--quiet", "main")
        git(repo.path, "merge", "--quiet", "--no-ff", "-m", "chore(merge)!: topic", "topic")
        result = repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_shallow_clone_cannot_be_checked(self):
        repo = Repository(self)
        repo.commit("feat: first")
        repo.write_changelog(document())
        shallow = Path(repo.directory.name) / "shallow"
        subprocess.run(
            ["git", "clone", "--quiet", "--depth=1", f"file://{repo.path}", str(shallow)], env=GIT_ENV, check=True, capture_output=True
        )
        result = run(shallow, "check")
        self.assertEqual(result.returncode, 2)
        self.assertIn("shallow", result.stderr)

    def test_missing_changelog_cannot_be_checked(self):
        repo = Repository(self)
        repo.commit("feat: first")
        result = repo.check()
        self.assertEqual(result.returncode, 2)
        self.assertIn("cannot read CHANGELOG.md", result.stderr)


class TagTests(unittest.TestCase):
    def setUp(self):
        self.repo = Repository(self)
        self.first = self.repo.commit("feat: first")
        self.second = self.repo.commit("feat: second")
        self.text = document(
            ENTRY, [("v0.2.0", "2026-02-01", self.second, BREAKING), ("v0.1.0", "2026-01-01", self.first, ENTRY)]
        )
        self.repo.write_changelog(self.text)

    def notes(self, version):
        return run(self.repo.path, "notes", version).stdout

    def test_tag_creates_annotated_tags_carrying_the_notes(self):
        result = run(self.repo.path, "tag")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("tagged v0.2.0; publish it with: git push origin refs/tags/v0.2.0", result.stdout)
        self.assertEqual(git(self.repo.path, "rev-parse", "v0.2.0^{commit}"), self.second)
        self.assertEqual(git(self.repo.path, "cat-file", "-t", "v0.1.0"), "tag")
        message = git(self.repo.path, "cat-file", "tag", "v0.2.0").split("\n\n", 1)[1]
        self.assertEqual(message + "\n", self.notes("v0.2.0"))
        self.assertIn("### Something broke (breaking)", message)
        self.assertEqual(self.repo.check().returncode, 0)
        again = run(self.repo.path, "tag")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("already tagged", again.stdout)

    def test_tag_creates_only_the_named_version(self):
        result = run(self.repo.path, "tag", "v0.1.0")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(git(self.repo.path, "tag", "--list"), "v0.1.0")
        self.assertEqual(run(self.repo.path, "tag", "v9.9.9").returncode, 2)

    def test_tag_refuses_while_the_check_fails(self):
        git(self.repo.path, "tag", "v0.1.0", self.first)
        result = run(self.repo.path, "tag")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(git(self.repo.path, "tag", "--list"), "v0.1.0")

    def test_lightweight_tag_fails(self):
        git(self.repo.path, "tag", "v0.1.0", self.first)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("tag v0.1.0 is lightweight", result.stderr)

    def test_tag_on_another_revision_fails(self):
        git(self.repo.path, "tag", "--annotate", "--cleanup=verbatim", "-m", self.notes("v0.1.0"), "v0.1.0", self.second)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"tag v0.1.0 points at {self.second}", result.stderr)

    def test_tag_with_other_notes_fails(self):
        git(self.repo.path, "tag", "--annotate", "-m", "v0.1.0", "v0.1.0", self.first)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("does not carry the notes", result.stderr)
        git(self.repo.path, "tag", "--delete", "v0.1.0")
        # The default cleanup drops '### ' lines as comments, so such a tag no longer matches its notes.
        git(self.repo.path, "tag", "--annotate", "-m", self.notes("v0.2.0"), "v0.2.0", self.second)
        self.assertIn("tag v0.2.0 does not carry the notes", self.repo.check().stderr)

    def test_version_tag_without_a_section_fails(self):
        git(self.repo.path, "tag", "--annotate", "-m", "x", "v0.3.0", self.second)
        git(self.repo.path, "tag", "--annotate", "-m", "x", "v-not-a-version", self.second)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("tag v0.3.0 has no '## v0.3.0 (YYYY-MM-DD)' section", result.stderr)
        self.assertNotIn("v-not-a-version", result.stderr)

    def test_signature_is_not_part_of_the_notes(self):
        notes = self.notes("v0.1.0")

        class Signed(changelog.Repository):
            def run(self, *args, check=True):
                if args[:2] == ("cat-file", "tag"):
                    signature = "-----BEGIN SSH SIGNATURE-----\nU1NIU0lH\n-----END SSH SIGNATURE-----\n"
                    return subprocess.CompletedProcess(args, 0, f"object {'a' * 40}\ntype commit\n\n{notes}{signature}", "")
                return super().run(*args, check=check)

        self.assertEqual(Signed(self.repo.path).tag_message("v0.1.0"), notes)


class RepositoryTests(unittest.TestCase):
    """The real CHANGELOG.md, against this repository's own history and tags."""

    def test_repository_changelog_passes(self):
        result = run(ROOT, "check")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_reviewed_revisions_are_versioned(self):
        sections, _ = changelog.parse((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"))
        self.assertTrue([section for section in sections if section.version], "CHANGELOG.md names no version")

    def test_breaking_changes_once_announced_only_in_prose_have_caller_actions(self):
        # Both shipped as a sentence in docs/interfaces.md, so a caller moving its pin had only git log.
        sections, _ = changelog.parse((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"))
        breaking = {
            entry.title: section.version
            for section in sections
            for entry in section.entries
            if entry.breaking
        }
        for marker in ("fleet uv version", "description label"):
            with self.subTest(marker=marker):
                matches = [version for title, version in breaking.items() if marker in title]
                self.assertTrue(matches and all(matches), f"no versioned breaking entry mentions {marker!r}")

    def test_interface_guide_points_pin_moves_at_the_changelog(self):
        guide = (ROOT / "docs/interfaces.md").read_text(encoding="utf-8")
        self.assertNotIn("pick this up with their next pin move", guide)
        self.assertGreaterEqual(len(re.findall(r"\]\(\.\./CHANGELOG\.md[#)]", guide)), 2)


if __name__ == "__main__":
    unittest.main()
