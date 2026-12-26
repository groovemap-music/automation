"""Behavior tests for the CHANGELOG.md check; every fixture repository is synthetic."""

import importlib.util
import os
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


def cz(version):
    return f'[tool.commitizen]\nname = "cz_conventional_commits"\nversion = "{version}"\n'


def document(unreleased=None, versions=()):
    """A CHANGELOG.md in Commitizen's layout: an optional Unreleased body, then (version, date, body) sections."""
    parts = ["# Changelog\n"]
    if unreleased is not None:
        parts.append("## Unreleased\n\n" + unreleased)
    parts.extend(f"## {version} ({date})\n\n{body}" for version, date, body in versions)
    return "\n".join(parts)


NOTES = "### Release notes\n\n"
ENTRY = "#### Something changed\n\nIt changed. No caller action.\n"
BREAKING = "#### Something broke (breaking)\n\nIt broke.\n\n**Caller action required.** Do the thing.\n"
COMMITS = "### Fix\n\n- **ci**: a fix\n"


class Repository:
    """A throwaway repository."""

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

    def write_changelog(self, text, message="docs(changelog): update", version=None):
        files = {"CHANGELOG.md": text}
        if version:
            files[".cz.toml"] = cz(version)
        return self.commit(message, files)

    def check(self):
        return run(self.path, "check")


class StructureTests(unittest.TestCase):
    def issues(self, text):
        return changelog.parse(text)[1]

    def test_commitizen_layout_parses_cleanly(self):
        text = document(NOTES + ENTRY, [("v0.2.0", "2026-02-01", NOTES + BREAKING + COMMITS), ("v0.1.0", "2026-01-01", COMMITS)])
        sections, issues = changelog.parse(text)
        self.assertEqual(issues, [])
        self.assertEqual([s.version for s in sections], ["", "v0.2.0", "v0.1.0"])
        self.assertTrue(any(entry.breaking for entry in sections[1].entries))

    def test_unreleased_is_optional(self):
        self.assertEqual(self.issues(document(None, [("v0.1.0", "2026-01-01", COMMITS)])), [])

    def test_breaking_entry_without_caller_action_fails(self):
        issues = self.issues(document(NOTES + "#### Something broke (breaking)\n\nIt broke.\n"))
        self.assertTrue(any("has no paragraph starting" in issue for issue in issues), issues)

    def test_caller_action_in_an_entry_not_marked_breaking_fails(self):
        issues = self.issues(document(NOTES + "#### Quiet change\n\n**Caller action required.** Do it.\n"))
        self.assertTrue(any("end its title with ' (breaking)'" in issue for issue in issues), issues)

    def test_caller_action_outside_any_entry_fails(self):
        issues = self.issues(document("**Caller action required.** Do it.\n"))
        self.assertTrue(any("must belong to" in issue for issue in issues), issues)

    def test_caller_action_must_start_a_paragraph(self):
        issues = self.issues(document(NOTES + "#### Broke (breaking)\n\nIt broke; **Caller action required.** mid-line.\n"))
        self.assertTrue(any("has no paragraph starting" in issue for issue in issues), issues)

    def test_fenced_headings_are_not_entries(self):
        fenced = "#### Broke (breaking)\n\n**Caller action required.** Add:\n\n```md\n#### Example (breaking)\n```\n"
        self.assertEqual(self.issues(document(NOTES + fenced)), [])

    def test_unreleased_must_come_first(self):
        text = "# Changelog\n\n## v0.1.0 (2026-01-01)\n\n## Unreleased\n"
        self.assertTrue(any("must be the first level-2 heading" in issue for issue in self.issues(text)))

    def test_title_line_is_required(self):
        self.assertTrue(any("'# Changelog'" in issue for issue in self.issues("# Notes\n\n## Unreleased\n")))

    def test_malformed_version_heading_fails(self):
        for heading in ("## 0.1.0 (2026-01-01)", "## v0.1 (2026-01-01)", "## v0.1.0 - 2026-01-01", "## v0.1.0", "## v0.1.0 (2026-13-45)"):
            with self.subTest(heading=heading):
                issues = self.issues(f"# Changelog\n\n## Unreleased\n\n{heading}\n")
                self.assertTrue(any("version heading must read" in i or "not a calendar date" in i for i in issues), issues)

    def test_versions_must_descend(self):
        text = document(None, [("v0.1.0", "2026-01-01", ""), ("v0.2.0", "2026-01-01", "")])
        self.assertTrue(any("must be lower than v0.1.0" in issue for issue in self.issues(text)))
        numeric = document(None, [("v0.10.0", "2026-02-01", ""), ("v0.9.0", "2026-01-01", "")])
        self.assertEqual(self.issues(numeric), [])

    def test_duplicate_versions_and_backward_dates_fail(self):
        same = document(None, [("v0.1.0", "2026-01-01", ""), ("v0.1.0", "2026-01-01", "")])
        self.assertTrue(any("more than once" in issue for issue in self.issues(same)))
        dates = document(None, [("v0.2.0", "2026-01-01", ""), ("v0.1.0", "2026-02-01", "")])
        self.assertTrue(any("is dated after" in issue for issue in self.issues(dates)))


class HistoryTests(unittest.TestCase):
    def test_breaking_commit_without_a_caller_action_fails(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        sha = repo.commit("fix(ci)!: require a new input", {"workflow.yml": "changed\n"})
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"commit {sha[:12]} (fix(ci)!: require a new input) is marked breaking", result.stderr)

    def test_breaking_footer_counts_as_breaking(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        repo.commit("fix(ci): require a new input\n\nBody.\n\nBREAKING CHANGE: callers must pass it.", {"w.yml": "x\n"})
        self.assertEqual(repo.check().returncode, 1)
        repo2 = Repository(self)
        repo2.write_changelog(document(""))
        repo2.commit("feat!: drop an input\n\nBREAKING-CHANGE: gone.", {"w.yml": "x\n"})
        self.assertEqual(repo2.check().returncode, 1)

    def test_caller_action_added_by_a_later_commit_does_not_count(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        repo.commit("feat(ci)!: require a new input", {"workflow.yml": "changed\n"})
        repo.write_changelog(document(NOTES + BREAKING), "docs(changelog): note it afterwards")
        self.assertEqual(repo.check().returncode, 1)

    def test_breaking_commit_that_adds_its_caller_action_passes(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        repo.commit("feat(ci)!: require a new input", {"workflow.yml": "changed\n", "CHANGELOG.md": document(NOTES + BREAKING)})
        result = repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_unmarked_and_merge_commits_are_not_breaking(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        git(repo.path, "switch", "--quiet", "-c", "topic")
        repo.commit("fix: an ordinary fix that mentions feat!: in its body\n\nNot BREAKING CHANGE: inline.", {"a": "1\n"})
        git(repo.path, "switch", "--quiet", "main")
        git(repo.path, "merge", "--quiet", "--no-ff", "-m", "chore(merge)!: topic", "topic")
        result = repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_start_revision_exempts_only_earlier_commits(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        repo.commit("feat!: before the start", {"a": "1\n"})
        start = repo.commit("chore: the start")
        repo.commit("docs: the start file", {".changelog-start": f"# why\n{start}\n"})
        result = repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)
        sha = repo.commit("fix!: after the start", {"b": "1\n"})
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"commit {sha[:12]}", result.stderr)
        self.assertNotIn("before the start", result.stderr)

    def test_bad_start_file_cannot_be_checked_or_fails(self):
        repo = Repository(self)
        repo.write_changelog(document(""))
        repo.commit("docs: bad", {".changelog-start": "abc123\n"})
        self.assertEqual(repo.check().returncode, 2)
        repo.commit("docs: absent", {".changelog-start": "0" * 40 + "\n"})
        self.assertEqual(repo.check().returncode, 2)
        git(repo.path, "switch", "--quiet", "-c", "side")
        other = repo.commit("feat: elsewhere", {"c": "1\n"})
        git(repo.path, "switch", "--quiet", "main")
        repo.commit("docs: not an ancestor", {".changelog-start": other + "\n"})
        result = repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("which HEAD does not contain", result.stderr)

    def test_shallow_clone_cannot_be_checked(self):
        repo = Repository(self)
        repo.commit("feat: first")
        repo.write_changelog(document(""))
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


class ReleaseTests(unittest.TestCase):
    """Versions, `.cz.toml` and tags, in the order `just bump` and the operator produce them."""

    def setUp(self):
        self.repo = Repository(self)
        self.repo.write_changelog(document(NOTES + ENTRY, [("v0.1.0", "2026-01-01", COMMITS)]), version="0.1.0")
        self.first = git(self.repo.path, "rev-parse", "HEAD")

    def tag(self, name, commit, message=None):
        git(self.repo.path, "tag", "--annotate", "-m", message or name, name, commit)

    def release(self, version="0.2.0"):
        """What `just bump` leaves: Unreleased renamed to the version, .cz.toml moved."""
        text = document(None, [(f"v{version}", "2026-02-01", NOTES + ENTRY + COMMITS), ("v0.1.0", "2026-01-01", COMMITS)])
        return self.repo.write_changelog(text, f"chore(release): prepare v{version}", version=version)

    def test_a_tagged_release_with_no_tags_in_a_checkout_passes(self):
        self.assertEqual(self.repo.check().returncode, 0)
        self.release()
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_prepared_release_before_tagging_passes_and_tagged_passes(self):
        self.tag("v0.1.0", self.first)
        release = self.release()
        self.assertEqual(self.repo.check().returncode, 0)
        self.tag("v0.2.0", release)
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(git(self.repo.path, "tag", "--list"), "v0.1.0\nv0.2.0")

    def test_cz_version_must_match_the_newest_section(self):
        text = document(None, [("v0.2.0", "2026-02-01", COMMITS), ("v0.1.0", "2026-01-01", COMMITS)])
        self.repo.write_changelog(text)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn(".cz.toml says version '0.1.0'", result.stderr)

    def test_lightweight_tag_fails(self):
        git(self.repo.path, "tag", "v0.1.0", self.first)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("tag v0.1.0 is lightweight", result.stderr)

    def test_tag_on_another_commit_fails(self):
        later = self.repo.commit("feat: later", {"a": "1\n"})
        self.tag("v0.1.0", later)
        self.assertEqual(self.repo.check().returncode, 0)
        release = self.release()
        git(self.repo.path, "tag", "--annotate", "-m", "v0.2.0", "v0.2.0", later)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("does not have v0.2.0 as its newest section", result.stderr)
        self.assertNotEqual(release, later)

    def test_tag_message_must_be_its_name(self):
        self.tag("v0.1.0", self.first, message="v0.1.0 with notes")
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("must carry exactly its name", result.stderr)

    def test_tag_without_a_section_fails_and_other_tags_are_ignored(self):
        self.tag("v0.3.0", self.first)
        self.tag("v-not-a-version", self.first)
        result = self.repo.check()
        self.assertEqual(result.returncode, 1)
        self.assertIn("tag v0.3.0 has no '## v0.3.0 (YYYY-MM-DD)' section", result.stderr)
        self.assertNotIn("v-not-a-version", result.stderr)

    def test_tag_outside_head_history_is_reported_not_failed(self):
        git(self.repo.path, "switch", "--quiet", "-c", "other")
        other = self.repo.commit("feat: other", {"a": "1\n"})
        git(self.repo.path, "switch", "--quiet", "main")
        self.tag("v0.9.0", other)
        result = self.repo.check()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("tag v0.9.0 is not in HEAD's history", result.stdout)

    def test_signature_is_not_part_of_the_message(self):
        class Signed(changelog.Repository):
            def run(self, *args, check=True):
                if args[:2] == ("cat-file", "tag"):
                    signature = "-----BEGIN SSH SIGNATURE-----\nU1NIU0lH\n-----END SSH SIGNATURE-----\n"
                    return subprocess.CompletedProcess(args, 0, f"object {'a' * 40}\ntype commit\n\nv0.1.0\n{signature}", "")
                return super().run(*args, check=check)

        self.assertEqual(Signed(self.repo.path).tag_message("v0.1.0"), "v0.1.0\n")


class RepositoryTests(unittest.TestCase):
    """The real CHANGELOG.md, against this repository's own history and tags."""

    def test_repository_changelog_passes(self):
        result = run(ROOT, "check")
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_a_version_section_exists_and_the_start_revision_is_named(self):
        text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
        self.assertTrue([section for section in changelog.parse(text)[0] if section.version], "CHANGELOG.md names no version")
        self.assertIsNotNone(changelog.Repository(ROOT).start_revision())

    def test_breaking_changes_once_announced_only_in_prose_have_caller_actions(self):
        # Both shipped as a sentence in docs/interfaces.md, so a caller moving its pin had only git log.
        sections, _ = changelog.parse((ROOT / "CHANGELOG.md").read_text(encoding="utf-8"))
        titles = [entry.title for section in sections for entry in section.entries if entry.breaking]
        for marker in ("fleet uv version", "description label"):
            with self.subTest(marker=marker):
                self.assertTrue([title for title in titles if marker in title], f"no breaking entry mentions {marker!r}")


if __name__ == "__main__":
    unittest.main()
