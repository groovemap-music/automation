#!/usr/bin/env python3
"""Fail when a caller grants a shared workflow fewer permissions than the workflow requests.

GitHub refuses to start a run (`startup_failure`, no job, no log) when a reusable workflow asks for a
permission its caller did not grant. The release workflow runs only on a tag, so nothing in the
caller's ordinary CI showed the gap until the tag was pushed. This check runs in ordinary CI.

For every job in the caller's workflow files that calls
`groovemap-music/automation/.github/workflows/<file>@<sha>`, it fetches that file at the pinned
commit, takes the highest level each job in it requests for each scope, and compares that with what
the calling job grants (its own `permissions`, else the workflow-level `permissions`). GitHub checks
every job of the called workflow, including jobs an `if:` would skip, so the check does too.

The workflow files are read with a small parser for the YAML subset these files use, because the
runner's Python has no YAML library. Anything it cannot read fails the check; it never guesses.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
import tempfile
from pathlib import Path

AUTOMATION_URL = "https://github.com/groovemap-music/automation.git"
USES = re.compile(r"^(?i:groovemap-music/automation)/(\.github/workflows/[^@\s]+\.ya?ml)@(\S+)$")
SHA = re.compile(r"^[0-9a-f]{40}$")
BLOCK_SCALAR = re.compile(r"^[|>][+\-0-9]*$")
LEVELS = {"none": 0, "read": 1, "write": 2}
# Permission scopes GitHub knows. A shorthand grant (read-all, write-all) covers all of them.
ALL = "*"


class Unreadable(Exception):
    """The workflow uses a construct this check does not read, so it cannot vouch for the file."""

    def __init__(self, message, line=None):
        super().__init__(message)
        self.line = line


class Text(str):
    """A scalar that remembers the line it came from."""

    def __new__(cls, value, line):
        item = super().__new__(cls, value)
        item.line = line
        return item


class FetchFailed(Exception):
    """The pinned shared workflow could not be fetched. That is a network or pin problem, not a permission one."""


def unquote(value):
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
        return value[1:-1]
    return value


def strip_comment(line):
    quote = None
    for index, char in enumerate(line):
        if quote:
            if char == quote:
                quote = None
        elif char in "'\"" and (index == 0 or line[index - 1] in " :[{,"):
            quote = char
        elif char == "#" and (index == 0 or line[index - 1] in " \t"):
            return line[:index]
    return line


def logical_lines(text):
    lines = []
    for number, raw in enumerate(text.splitlines(), 1):
        stripped = strip_comment(raw).rstrip()
        if "\t" in stripped[: len(stripped) - len(stripped.lstrip())]:
            raise Unreadable("a tab is used for indentation", number)
        if stripped.strip() and stripped.strip() not in ("---", "..."):
            lines.append((len(stripped) - len(stripped.lstrip(" ")), stripped.strip(), number))
    return lines


def parse_flow_mapping(value):
    inner = value.strip()
    if not (inner.startswith("{") and inner.endswith("}")):
        raise Unreadable(f"expected a mapping, found {value!r}")
    inner = inner[1:-1].strip()
    result = {}
    if not inner:
        return result
    for part in inner.split(","):
        key, sep, item = part.partition(":")
        if not sep or not key.strip():
            raise Unreadable(f"cannot read the inline mapping {value!r}")
        result[unquote(key)] = unquote(item)
    return result


def parse_block(lines, index, indent):
    """Parse a block mapping at `indent`. Lists and block scalars are skipped, not read."""
    result = {}
    while index < len(lines) and lines[index][0] >= indent:
        line_indent, text, number = lines[index]
        if line_indent > indent:
            raise Unreadable(f"unexpected indentation at {text!r}", number)
        if text.startswith("- "):
            raise Unreadable(f"unexpected list item {text!r}", number)
        match = re.match(r"^([^\s:'\"&*!?{\[|>%@`-][^:]*?)\s*:(?:\s+(.*))?$", text)
        if not match:
            raise Unreadable(f"cannot read the line {text!r} (quoted keys, anchors and other YAML forms are not read)", number)
        key, value = match.group(1), (match.group(2) or "").strip()
        if re.match(r"^[&*!]|^<<", value) or key == "<<":
            raise Unreadable(f"anchors, aliases and tags are not read: {text!r}", number)
        index += 1
        if value == "":
            following = lines[index] if index < len(lines) else None
            if following and following[0] > indent and not following[1].startswith("- "):
                result[key], index = parse_block(lines, index, following[0])
                continue
            while index < len(lines) and (lines[index][0] > indent or (lines[index][0] == indent and lines[index][1].startswith("- "))):
                index += 1
            result[key] = None
            continue
        while index < len(lines) and lines[index][0] > indent:
            index += 1
        if key in ("uses", "permissions") and BLOCK_SCALAR.match(value):
            raise Unreadable(f"a folded or literal value for {key!r} is not read: {text!r}", number)
        result[key] = Text("" if BLOCK_SCALAR.match(value) else value, number)
    return result, index


def parse_workflow(text):
    lines = logical_lines(text)
    if not lines:
        return {}
    mapping, index = parse_block(lines, 0, lines[0][0])
    if index != len(lines):
        raise Unreadable(f"cannot read the line {lines[index][1]!r}", lines[index][2])
    return mapping


def grants(value, line=None):
    """A dict of scope to level (ALL for read-all or write-all). An unlisted scope is none."""
    if value is None:
        return {}
    if isinstance(value, dict):
        result = {}
        for scope, level in value.items():
            if str(level) not in LEVELS:
                raise Unreadable(f"permission {scope!r} has the level {str(level)!r}, which GitHub does not accept", getattr(level, "line", line))
            result[scope] = str(level)
        return result
    if value in ("read-all", "write-all"):
        return {ALL: value.split("-")[0]}
    if str(value).startswith("{"):
        try:
            return grants(parse_flow_mapping(str(value)), line)
        except Unreadable as error:
            raise Unreadable(str(error), line) from None
    raise Unreadable(f"cannot read permissions {str(value)!r}", line)


def jobs_of(workflow):
    """The workflow's jobs as a dict of block mappings; any other spelling is unreadable, not skipped."""
    jobs = workflow.get("jobs")
    if jobs is None:
        return {}
    if not isinstance(jobs, dict):
        raise Unreadable("`jobs` is not a block mapping (an inline mapping is not read)", getattr(jobs, "line", None))
    for name, job in jobs.items():
        if not isinstance(job, dict):
            raise Unreadable(f"job {name!r} is not a block mapping (an inline or empty job is not read)", getattr(job, "line", None))
    return jobs


def effective(workflow, job):
    """What a job holds: its own `permissions` replaces the workflow's. None when neither exists."""
    for source in (job, workflow):
        if "permissions" in source:
            value = source["permissions"]
            return grants(value, getattr(value, "line", None))
    return None


def requested(workflow):
    """The highest level any job of a called workflow requests per scope, and the job that asks."""
    result = {}
    for name, job in jobs_of(workflow).items():
        for scope, level in (effective(workflow, job) or {}).items():
            if LEVELS[level] > LEVELS[result.get(scope, ("none", ""))[0]]:
                result[scope] = (level, name)
    return result


def level_held(held, scope):
    # write implies read; a read-all or write-all shorthand covers every scope.
    return max(LEVELS[held.get(scope, "none")], LEVELS[held.get(ALL, "none")])


def describe(held):
    if not held:
        return "no permissions"
    return ", ".join(f"{'read-all' if s == ALL and l == 'read' else 'write-all' if s == ALL else f'{s}: {l}'}" for s, l in sorted(held.items()))


def shortfalls(held, wanted):
    """What `wanted` asks for that `held` does not cover: (need, scope, granted level, asking job)."""
    missing = []
    for scope, (level, job) in sorted(wanted.items()):
        have = level_held(held, ALL if scope == ALL else scope)
        if have < LEVELS[level]:
            granted = [name for name, rank in LEVELS.items() if rank == have][0]
            missing.append((f"{level}-all" if scope == ALL else f"{scope}: {level}", scope, granted, job))
    return missing


def fetch(url, sha, path, cache, local=None):
    key = (sha, path)
    if local is not None:
        # Offline mode: the shared workflow comes from a local checkout, whatever commit the caller pins.
        try:
            return (Path(local) / Path(path).name).read_text(encoding="utf-8")
        except OSError as error:
            raise FetchFailed(f"cannot read {Path(path).name} from {local}: {error}") from None
    if key not in cache:
        with tempfile.TemporaryDirectory(prefix="caller-permissions.") as work:
            git = ["git", "--git-dir", work]
            subprocess.run(["git", "init", "--quiet", "--bare", work], check=True, capture_output=True)
            fetched = subprocess.run([*git, "fetch", "--quiet", "--depth=1", "--no-tags", url, sha], capture_output=True, text=True)
            if fetched.returncode:
                raise FetchFailed(f"cannot fetch {sha} from {url}: {fetched.stderr.strip() or 'git failed'}")
            shown = subprocess.run([*git, "show", f"{sha}:{path}"], capture_output=True, text=True)
            if shown.returncode:
                raise FetchFailed(f"{sha} has no {path}: {shown.stderr.strip()}")
            cache[key] = shown.stdout
    return cache[key]


def check_file(path, url, cache, local=None):
    errors = []
    try:
        workflow = parse_workflow(path.read_text(encoding="utf-8"))
    except Unreadable as error:
        raise Unreadable(f"{path}{f':{error.line}' if error.line else ''}: {error}") from None
    try:
        jobs = jobs_of(workflow)
    except Unreadable as error:
        raise Unreadable(f"{path}{f':{error.line}' if error.line else ''}: {error}") from None
    for name, job in jobs.items():
        uses = job.get("uses")
        match = USES.match(unquote(uses)) if uses else None
        if not match:
            continue
        called, sha = match.groups()
        where = f"{path}:{uses.line}: job {name!r} calls {Path(called).name}@{sha[:12]}"
        if not SHA.match(sha):
            errors.append(f"{where}: the pin is not a full commit SHA, so its permissions cannot be compared")
            continue
        try:
            held = effective(workflow, job)
        except Unreadable as error:
            raise Unreadable(f"{path}:{error.line or uses.line}: {error}") from None
        if held is None:
            errors.append(
                f"{where}: neither the job nor the workflow declares permissions, so what it grants depends on"
                " the repository's default token settings; declare them explicitly"
            )
            continue
        try:
            wanted = requested(parse_workflow(fetch(url, sha, called, cache, local)))
        except Unreadable as error:
            raise Unreadable(f"{called}@{sha}{f':{error.line}' if error.line else ''}: {error}") from None
        for need, scope, granted, asker in shortfalls(held, wanted):
            errors.append(
                f"{where}: missing {need}. The calling job {name!r} grants {describe(held)}; the shared workflow's job"
                f" {asker!r} needs {need}, and {scope} is {granted} here"
            )
    return errors


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--workflows", default=".github/workflows", help="directory of the caller's workflow files")
    parser.add_argument("--repository-url", default=AUTOMATION_URL, help="where the shared workflows are fetched from")
    parser.add_argument(
        "--shared-workflows",
        help="read the shared workflows from this local directory instead of fetching the pinned commit (offline checks of examples)",
    )
    args = parser.parse_args(argv)
    errors, cache = [], {}
    directory = Path(args.workflows)
    for path in sorted([*directory.glob("*.yml"), *directory.glob("*.yaml")]):
        try:
            errors.extend(check_file(path, args.repository_url, cache, args.shared_workflows))
        except FetchFailed as error:
            print(f"ERROR could not compare permissions, because the pinned workflow could not be fetched: {error}", file=sys.stderr)
            return 2
        except Unreadable as error:
            errors.append(f"{error} (this check reads a YAML subset and fails closed)")
    for error in errors:
        print(f"ERROR {error}", file=sys.stderr)
    if errors:
        print("A run that asks for more than its caller grants ends in startup_failure, with no job and no log.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
