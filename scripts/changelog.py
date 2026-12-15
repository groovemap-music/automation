"""Check CHANGELOG.md against the repository history and its version tags, and create those tags.

Callers pin this repository by full commit SHA. CHANGELOG.md is how a caller learns what moving that
pin will break, so it is checked as part of `just check`:

- `## Unreleased` comes first. Every other level-2 heading is a version, `## vMAJOR.MINOR.PATCH
  (YYYY-MM-DD)`, newest first, and its first line is ``Revision: `<40-hex commit>` ``: the reviewed
  revision that version names. Each revision is a commit reachable from HEAD and descends from the
  revision of the version below it.
- A level-3 entry whose title ends in `(breaking)` holds a paragraph that starts with
  `**Caller action required.**`, and no other entry does.
- Every non-merge commit reachable from HEAD that is marked breaking, with `!` before the colon of its
  conventional-commit subject or with a `BREAKING CHANGE:` footer, adds a `**Caller action
  required.**` line to CHANGELOG.md in that same commit.
- Every local `v*` tag names a version section, is annotated, points at that section's revision and
  carries exactly the section's notes, so `git show <tag>` and GitHub show what the changelog says.

`notes <version>` prints a version's tag message, and `tag` creates the annotated tags that are
missing, locally. Nothing here pushes, fetches or changes a branch.

Exit status: 0 clean, 1 findings, 2 when the check cannot run (no repository, a shallow clone).
"""
import argparse
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

CHANGELOG = "CHANGELOG.md"
CALLER_ACTION = "**Caller action required.**"
VERSION_HEADING = re.compile(r"## (v(\d+)\.(\d+)\.(\d+)) \((\d{4}-\d{2}-\d{2})\)")
REVISION_LINE = re.compile(r"Revision: `([0-9a-f]{40})`")
SEMVER_TAG = re.compile(r"v\d+\.\d+\.\d+")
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
        return self.title.endswith(" (breaking)")


@dataclass
class Section:
    heading: str
    line: int
    body: list = field(default_factory=list)
    version: str = ""
    key: tuple = ()
    date: str = ""
    revision: str = ""
    entries: list = field(default_factory=list)

    def notes(self):
        """The tag message for this version: its heading text, a blank line, then its body."""
        body = "\n".join(self.body).strip("\n")
        return f"{self.heading[3:]}\n\n{body}\n"


def parse(text):
    """Split CHANGELOG.md into sections and report every structural problem found on the way."""
    issues = []
    lines = text.split("\n")
    if not lines or lines[0] != "# Changelog":
        issues.append(f"{CHANGELOG}:1: the first line must be '# Changelog'")
    sections = []
    for number, line in enumerate(lines, start=1):
        if line.startswith("## "):
            sections.append(Section(heading=line, line=number))
        elif sections:
            sections[-1].body.append(line)
    if not sections or sections[0].heading != "## Unreleased":
        issues.append(f"{CHANGELOG}: the first level-2 heading must be '## Unreleased'")
    for section in sections:
        issues.extend(parse_section(section, first=section is sections[0]))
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
            section.version = match[1]
            section.key = tuple(int(part) for part in match.group(2, 3, 4))
            section.date = match[5]
            content = [line for line in section.body if line.strip()]
            revision = REVISION_LINE.fullmatch(content[0]) if content else None
            if revision:
                section.revision = revision[1]
            else:
                issues.append(f"{where}: the first line of {section.version} must be 'Revision: `<40-hex commit>`'")
    current = None
    for offset, line in enumerate(section.body, start=1):
        if line.startswith("### "):
            current = Entry(title=line[4:].strip(), line=section.line + offset)
            section.entries.append(current)
        elif line.startswith(CALLER_ACTION) and current is None:
            issues.append(f"{CHANGELOG}:{section.line + offset}: '{CALLER_ACTION}' must belong to a '### ... (breaking)' entry")
        elif current is not None:
            current.lines.append(line)
    for entry in section.entries:
        actions = sum(line.startswith(CALLER_ACTION) for line in entry.lines)
        if entry.breaking and not actions:
            issues.append(f"{CHANGELOG}:{entry.line}: breaking entry {entry.title!r} has no paragraph starting '{CALLER_ACTION}'")
        if not entry.breaking and actions:
            issues.append(f"{CHANGELOG}:{entry.line}: entry {entry.title!r} names a caller action; end its title with ' (breaking)'")
    return issues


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

    def breaking_commits(self):
        """Non-merge commits reachable from HEAD whose message marks a breaking change."""
        log = self.run("log", "--no-merges", "--format=%H%x00%B%x01", "HEAD").stdout
        for record in log.split("\x01"):
            sha, _, message = record.strip("\n").partition("\x00")
            if sha and (BREAKING_SUBJECT.match(message) or BREAKING_FOOTER.search(message)):
                yield sha, message.split("\n", 1)[0]

    def adds_caller_action(self, sha):
        diff = self.run("show", "--format=", "--unified=0", "--no-renames", sha, "--", CHANGELOG).stdout
        return any(line.startswith("+" + CALLER_ACTION) for line in diff.split("\n"))

    def version_tags(self):
        """Every local tag that looks like a version, mapped to (object type, commit it peels to)."""
        refs = self.run("for-each-ref", "--format=%(refname:strip=2) %(objecttype) %(*objectname)", "refs/tags/v*").stdout
        tags = {}
        for line in refs.splitlines():
            name, kind, peeled = (line.split(" ") + ["", ""])[:3]
            tags[name] = (kind, peeled)
        return tags

    def tag_message(self, name):
        raw = self.run("cat-file", "tag", name).stdout
        message = raw.split("\n\n", 1)[1] if "\n\n" in raw else ""
        signature = list(SIGNATURE.finditer(message))
        return message[: signature[-1].start()] if signature else message


def check(repo, text):
    """Every finding, as text. An empty list means CHANGELOG.md, history and tags agree."""
    sections, issues = parse(text)
    repo.require_full_history()
    versions = [section for section in sections if section.version and section.revision]
    for section in versions:
        if not repo.is_commit(section.revision):
            issues.append(f"{CHANGELOG}:{section.line}: {section.version} names revision {section.revision}, which is not a commit here")
        elif not repo.is_ancestor(section.revision, "HEAD"):
            issues.append(f"{CHANGELOG}:{section.line}: {section.version} names revision {section.revision}, which HEAD does not contain")
    for newer, older in zip(versions, versions[1:]):
        if repo.is_commit(newer.revision) and repo.is_commit(older.revision):
            if newer.revision == older.revision or not repo.is_ancestor(older.revision, newer.revision):
                issues.append(f"{CHANGELOG}:{newer.line}: the revision of {newer.version} must descend from the revision of {older.version}")
    for sha, subject in repo.breaking_commits():
        if not repo.adds_caller_action(sha):
            issues.append(
                f"commit {sha[:12]} ({subject}) is marked breaking but does not add a "
                f"'{CALLER_ACTION}' line to {CHANGELOG}"
            )
    by_version = {section.version: section for section in sections if section.version}
    for name, (kind, peeled) in sorted(repo.version_tags().items()):
        section = by_version.get(name)
        if not SEMVER_TAG.fullmatch(name):
            continue
        if section is None:
            issues.append(f"tag {name} has no '## {name} (YYYY-MM-DD)' section in {CHANGELOG}")
        elif kind != "tag":
            issues.append(f"tag {name} is lightweight; version tags are annotated with their notes")
        elif section.revision and peeled != section.revision:
            issues.append(f"tag {name} points at {peeled}, but {CHANGELOG} names revision {section.revision}")
        elif repo.tag_message(name) != section.notes():
            issues.append(f"tag {name} does not carry the notes of its {CHANGELOG} section; compare: changelog.py notes {name}")
    return issues


def create_tags(repo, text, wanted):
    """Create each missing annotated version tag from its notes. Existing matching tags are kept."""
    sections, _ = parse(text)
    versions = {section.version: section for section in sections if section.version}
    unknown = [name for name in wanted if name not in versions]
    if unknown:
        raise CannotRun(f"{CHANGELOG} has no section for {', '.join(unknown)}")
    existing = repo.version_tags()
    created = []
    for name in wanted or list(versions):
        if name in existing:
            continue
        section = versions[name]
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as handle:
            handle.write(section.notes())
        try:
            # verbatim: the default cleanup would drop every '### ' heading as a comment line.
            repo.run("tag", "--annotate", "--cleanup=verbatim", f"--file={handle.name}", name, section.revision)
        finally:
            Path(handle.name).unlink()
        created.append(name)
    return created


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--repo", default=".", help="repository root (default: the current directory)")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("check", help="check CHANGELOG.md against history and version tags")
    notes = commands.add_parser("notes", help="print a version's tag message")
    notes.add_argument("version")
    tag = commands.add_parser("tag", help="create missing annotated version tags locally")
    tag.add_argument("versions", nargs="*", help="versions to tag (default: every version section)")
    args = parser.parse_args(argv)
    repo = Repository(args.repo)
    try:
        text = (repo.path / CHANGELOG).read_text(encoding="utf-8")
    except OSError as error:
        print(f"ERROR cannot read {CHANGELOG}: {error}", file=sys.stderr)
        return 2
    try:
        if args.command == "notes":
            sections, _ = parse(text)
            section = next((section for section in sections if section.version == args.version), None)
            if section is None:
                print(f"ERROR {CHANGELOG} has no section for {args.version}", file=sys.stderr)
                return 1
            sys.stdout.write(section.notes())
            return 0
        issues = check(repo, text)
        if issues:
            for issue in issues:
                print(f"ERROR {issue}", file=sys.stderr)
            return 1
        if args.command == "tag":
            created = create_tags(repo, text, args.versions)
            for name in created:
                print(f"tagged {name}; publish it with: git push origin refs/tags/{name}")
            if not created:
                print("every version section is already tagged")
            return 1 if check(repo, text) else 0
        missing = [s.version for s in parse(text)[0] if s.version and s.version not in repo.version_tags()]
        print(f"validated {CHANGELOG}" + (f"; not tagged here yet: {', '.join(missing)}" if missing else ""))
        return 0
    except CannotRun as error:
        print(f"ERROR {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
