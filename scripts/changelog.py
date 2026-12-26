"""Check CHANGELOG.md against the repository history, `.cz.toml` and the local version tags.

Callers pin this repository by full commit SHA with a `# vX.Y.Z` comment. CHANGELOG.md, written by
Commitizen (`just bump`) plus hand-written notes under `## Unreleased` / `### Release notes`, is how a
caller learns what moving that pin will break, so `just check` verifies:

- The first line is `# Changelog`. An optional `## Unreleased` comes first. Every other level-2
  heading is a version, `## vMAJOR.MINOR.PATCH (YYYY-MM-DD)`, newest first with strictly descending
  versions and no earlier date above a later one. The newest version equals `.cz.toml`'s `version`.
- A heading below level 2 whose title ends in `(breaking)` holds a paragraph that starts with
  `**Caller action required.**`, and no other heading does.
- Every non-merge commit after the starting revision that is marked breaking, with `!` before the
  colon of its conventional-commit subject or with a `BREAKING CHANGE:` footer, adds a
  `**Caller action required.**` line to CHANGELOG.md in that same commit. The starting revision is
  the commit named in `.changelog-start` (a full SHA; `#` comments allowed). Without that file every
  commit is checked. Commits at or before the start are never checked, and the rule is not relaxed
  for anything after it.
- Every local `vMAJOR.MINOR.PATCH` tag reachable from HEAD is annotated, has the tag name as its
  message, has a section in CHANGELOG.md, and points at a commit whose own CHANGELOG.md has that
  version as its newest section and whose `.cz.toml` says that version. Tags HEAD does not contain
  belong to other history and are only reported. A tag is never created, moved or deleted here.

Exit status: 0 clean, 1 findings, 2 when the check cannot run (no repository, a shallow clone).
"""

import argparse
import datetime
import re
import subprocess
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

CHANGELOG = "CHANGELOG.md"
CZ_CONFIG = ".cz.toml"
START_FILE = ".changelog-start"
CALLER_ACTION = "**Caller action required.**"
BREAKING_MARK = " (breaking)"
VERSION_HEADING = re.compile(r"## v(\d+)\.(\d+)\.(\d+) \((\d{4}-\d{2}-\d{2})\)")
SEMVER_TAG = re.compile(r"v(\d+)\.(\d+)\.(\d+)")
HEADING = re.compile(r"(#{1,6}) +(.*?) *$")
FENCE = re.compile(r" *(`{3,}|~{3,})")
BREAKING_SUBJECT = re.compile(r"[A-Za-z]+(?:\([^)]*\))?!: ")
BREAKING_FOOTER = re.compile(r"^BREAKING[ -]CHANGE: ", re.MULTILINE)
SIGNATURE = re.compile(r"^-----BEGIN (?:PGP SIGNATURE|SSH SIGNATURE|SIGNED MESSAGE)-----$", re.MULTILINE)


class CannotRun(Exception):
    """The check cannot reach a verdict, as opposed to finding a problem."""


@dataclass
class Entry:
    title: str
    line: int
    lines: list = field(default_factory=list)

    @property
    def breaking(self):
        return self.title.endswith(BREAKING_MARK)


@dataclass
class Section:
    heading: str
    line: int
    version: str = ""
    key: tuple = ()
    date: str = ""
    entries: list = field(default_factory=list)


def parse(text):
    """Split CHANGELOG.md into sections and report every structural problem found on the way."""
    issues = []
    lines = text.split("\n")
    if lines[0] != "# Changelog":
        issues.append(f"{CHANGELOG}:1: the first line must be '# Changelog'")
    sections = []
    entry = None
    fence = ""
    for number, line in enumerate(lines, start=1):
        marker = FENCE.match(line)
        heading = None
        if fence:
            if marker and marker[1].startswith(fence) and not line[marker.end() :].strip():
                fence = ""
        elif marker:
            fence = marker[1]
        else:
            heading = HEADING.fullmatch(line)
        if heading and len(heading[1]) == 1:
            entry = None
        elif heading and len(heading[1]) == 2:
            sections.append(Section(heading=line, line=number))
            entry = None
        elif heading and sections:
            entry = Entry(title=heading[2], line=number)
            sections[-1].entries.append(entry)
        elif entry is not None:
            entry.lines.append(line)
        elif line.startswith(CALLER_ACTION) and not fence:
            issues.append(f"{CHANGELOG}:{number}: '{CALLER_ACTION}' must belong to a '#### ... (breaking)' entry")
    for index, section in enumerate(sections):
        issues.extend(parse_section(section, first=index == 0))
    versions = [section for section in sections if section.version]
    seen = set()
    for newer, older in zip(versions, versions[1:]):
        if newer.key <= older.key:
            issues.append(f"{CHANGELOG}:{older.line}: {older.version} must be lower than {newer.version}, the version above it")
        if newer.date < older.date:
            issues.append(f"{CHANGELOG}:{older.line}: {older.version} is dated after {newer.version}, the version above it")
    for section in versions:
        if section.version in seen:
            issues.append(f"{CHANGELOG}:{section.line}: {section.version} appears more than once")
        seen.add(section.version)
    return sections, issues


def parse_section(section, first):
    issues = []
    where = f"{CHANGELOG}:{section.line}"
    if section.heading == "## Unreleased":
        if not first:
            issues.append(f"{where}: '## Unreleased' must be the first level-2 heading")
    else:
        match = VERSION_HEADING.fullmatch(section.heading)
        if not match:
            issues.append(f"{where}: a version heading must read '## vMAJOR.MINOR.PATCH (YYYY-MM-DD)': {section.heading!r}")
        else:
            section.key = tuple(int(part) for part in match.group(1, 2, 3))
            section.version = "v" + ".".join(match.group(1, 2, 3))
            section.date = match[4]
            try:
                datetime.date.fromisoformat(section.date)
            except ValueError:
                issues.append(f"{where}: {section.date} is not a calendar date")
    for entry in section.entries:
        actions = sum(line.startswith(CALLER_ACTION) for line in entry.lines)
        if entry.breaking and not actions:
            issues.append(f"{CHANGELOG}:{entry.line}: breaking entry {entry.title!r} has no paragraph starting '{CALLER_ACTION}'")
        if not entry.breaking and actions:
            issues.append(f"{CHANGELOG}:{entry.line}: entry {entry.title!r} names a caller action; end its title with '{BREAKING_MARK}'")
    return issues


def newest_version(text):
    """The newest version heading of a CHANGELOG.md text, or an empty string."""
    return next((section.version for section in parse(text)[0] if section.version), "")


class Repository:
    def __init__(self, path):
        self.path = Path(path)

    def run(self, *args, check=True):
        result = subprocess.run(["git", "-C", str(self.path), *args], capture_output=True, text=True, check=False)
        if check and result.returncode != 0:
            raise CannotRun(f"git {' '.join(args)} failed: {result.stderr.strip()}")
        return result

    def require_full_history(self):
        if self.run("rev-parse", "--is-inside-work-tree", check=False).returncode != 0:
            raise CannotRun(f"{self.path} is not a Git work tree")
        if self.run("rev-parse", "--is-shallow-repository").stdout.strip() == "true":
            raise CannotRun("the clone is shallow; CHANGELOG.md is checked against full history (fetch-depth: 0)")

    def is_commit(self, revision):
        return self.run("cat-file", "-e", f"{revision}^{{commit}}", check=False).returncode == 0

    def is_ancestor(self, ancestor, descendant):
        return self.run("merge-base", "--is-ancestor", ancestor, descendant, check=False).returncode == 0

    def start_revision(self):
        """The commit named in `.changelog-start`, or None when the file does not exist."""
        try:
            lines = (self.path / START_FILE).read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            return None
        words = [line.split("#", 1)[0].strip() for line in lines]
        words = [word for word in words if word]
        if len(words) != 1 or not re.fullmatch(r"[0-9a-f]{40}", words[0]):
            raise CannotRun(f"{START_FILE} must hold one full 40-character commit SHA")
        return words[0]

    def breaking_commits(self, start):
        """Non-merge commits after `start` that are reachable from HEAD and marked breaking."""
        log = self.run("log", "--no-merges", "--format=%H%x00%B%x01", f"{start}..HEAD" if start else "HEAD").stdout
        for record in log.split("\x01"):
            sha, _, message = record.strip("\n").partition("\x00")
            if sha and (BREAKING_SUBJECT.match(message) or BREAKING_FOOTER.search(message)):
                yield sha, message.split("\n", 1)[0]

    def adds_caller_action(self, sha):
        diff = self.run("show", "--format=", "--unified=0", "--no-renames", sha, "--", CHANGELOG).stdout
        return any(line.startswith("+" + CALLER_ACTION) for line in diff.split("\n"))

    def version_tags(self):
        """Every local tag shaped like a version, mapped to (object type, commit it peels to)."""
        refs = self.run("for-each-ref", "--format=%(refname:strip=2) %(objecttype) %(*objectname)", "refs/tags/v*").stdout
        tags = {}
        for line in refs.splitlines():
            name, kind, peeled = (line.split(" ") + ["", ""])[:3]
            if SEMVER_TAG.fullmatch(name):
                tags[name] = (kind, peeled)
        return tags

    def tag_message(self, name):
        raw = self.run("cat-file", "tag", name).stdout
        message = raw.split("\n\n", 1)[1] if "\n\n" in raw else ""
        signature = list(SIGNATURE.finditer(message))
        return message[: signature[-1].start()] if signature else message

    def file_at(self, revision, name):
        result = self.run("show", f"{revision}:{name}", check=False)
        return result.stdout if result.returncode == 0 else None


def cz_version(text):
    try:
        return str(tomllib.loads(text).get("tool", {}).get("commitizen", {}).get("version", ""))
    except tomllib.TOMLDecodeError:
        return ""


def check(repo, text):
    """Returns (findings, notes). No findings means CHANGELOG.md, history and tags agree."""
    sections, issues = parse(text)
    notes = []
    repo.require_full_history()
    versions = [section for section in sections if section.version]
    # The working tree, like CHANGELOG.md, so `just check` also passes right after `just bump`.
    try:
        configured = (repo.path / CZ_CONFIG).read_text(encoding="utf-8")
    except FileNotFoundError:
        configured = None
    if configured is not None and versions and cz_version(configured) != versions[0].version[1:]:
        issues.append(f"{CZ_CONFIG} says version {cz_version(configured)!r}, but the newest {CHANGELOG} section is {versions[0].version}")
    start = repo.start_revision()
    if start and not repo.is_commit(start):
        raise CannotRun(f"{START_FILE} names {start}, which is not a commit here")
    if start and not repo.is_ancestor(start, "HEAD"):
        issues.append(f"{START_FILE} names {start}, which HEAD does not contain")
        start = None
    for sha, subject in repo.breaking_commits(start):
        if not repo.adds_caller_action(sha):
            issues.append(f"commit {sha[:12]} ({subject}) is marked breaking but does not add a '{CALLER_ACTION}' line to {CHANGELOG}")
    by_version = {section.version for section in versions}
    for name, (kind, peeled) in sorted(repo.version_tags().items()):
        if kind != "tag":
            issues.append(f"tag {name} is lightweight; version tags are annotated")
            continue
        if not repo.is_ancestor(peeled, "HEAD"):
            notes.append(f"tag {name} is not in HEAD's history; not checked")
            continue
        if name not in by_version:
            issues.append(f"tag {name} has no '## {name} (YYYY-MM-DD)' section in {CHANGELOG}")
        if repo.tag_message(name).strip() != name:
            issues.append(f"tag {name} must carry exactly its name as the tag message")
        at_tag = repo.file_at(peeled, CHANGELOG)
        if at_tag is None or newest_version(at_tag) != name:
            issues.append(f"tag {name} points at {peeled}, whose {CHANGELOG} does not have {name} as its newest section")
        configured = repo.file_at(peeled, CZ_CONFIG)
        if configured is not None and cz_version(configured) != name[1:]:
            issues.append(f"tag {name} points at {peeled}, whose {CZ_CONFIG} says version {cz_version(configured)!r}")
    return issues, notes


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--repo", default=".", help="repository root (default: the current directory)")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check", help="check CHANGELOG.md against history, .cz.toml and version tags")
    args = parser.parse_args(argv)
    repo = Repository(args.repo)
    try:
        text = (repo.path / CHANGELOG).read_text(encoding="utf-8")
    except OSError as error:
        print(f"ERROR cannot read {CHANGELOG}: {error}", file=sys.stderr)
        return 2
    try:
        issues, notes = check(repo, text)
    except CannotRun as error:
        print(f"ERROR {error}", file=sys.stderr)
        return 2
    for issue in issues:
        print(f"ERROR {issue}", file=sys.stderr)
    if issues:
        return 1
    print(f"validated {CHANGELOG}" + "".join(f"; {note}" for note in notes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
