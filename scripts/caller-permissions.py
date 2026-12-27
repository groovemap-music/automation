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
runner's Python has no YAML library. A file that cannot name an automation workflow is not read at all.
A file that can, and that the parser cannot read, fails the check and says why; it never guesses.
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


SIMPLE_ESCAPES = {"0": "\0", "a": "\a", "b": "\b", "t": "\t", "n": "\n", "v": "\v", "f": "\f", "r": "\r", "e": "\x1b",
                  " ": " ", '"': '"', "/": "/", "\\": "\\", "N": "\x85", "_": "\xa0", "L": "\u2028", "P": "\u2029"}


def decode_quoted(raw, line=None):
    """The value of a complete quoted YAML scalar: escapes decoded, line breaks folded."""
    quote, body = raw[0], raw[1:-1]
    if quote == "'":
        return re.sub(r"[ \t]*\n[ \t]*", " ", body).replace("''", "'")
    out, index = [], 0
    while index < len(body):
        char = body[index]
        if char == "\\":
            index += 1
            code = body[index] if index < len(body) else ""
            if code == "\n":
                index += 1
                while index < len(body) and body[index] in " \t":
                    index += 1
                continue
            if code in "xuU":
                width = {"x": 2, "u": 4, "U": 8}[code]
                digits = body[index + 1 : index + 1 + width]
                try:
                    out.append(chr(int(digits, 16)))
                except ValueError:
                    raise Unreadable(f"the escape \\{code}{digits} is not valid", line) from None
                index += 1 + width
                continue
            if code not in SIMPLE_ESCAPES:
                raise Unreadable(f"the escape \\{code} is not valid", line)
            out.append(SIMPLE_ESCAPES[code])
            index += 1
            continue
        if char == "\n":
            while out and out[-1] in " \t":
                out.pop()
            out.append(" ")
            index += 1
            while index < len(body) and body[index] in " \t":
                index += 1
            continue
        out.append(char)
        index += 1
    return "".join(out)


def closed(raw):
    quote = raw[0]
    index = 1
    while index < len(raw):
        if quote == '"' and raw[index] == "\\":
            index += 2
            continue
        if raw[index] == quote:
            if quote == "'" and raw[index + 1 : index + 2] == "'":
                index += 2
                continue
            return index == len(raw) - 1
        index += 1
    return False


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


KEY = re.compile(r"""^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s:'"&*!?{\[|>%@`#-][^:]*?))\s*:(?:\s+(.*))?$""")
ANCHOR = re.compile(r"^&([^\s,\[\]{}]+)\s*(.*)$")
ALIAS = re.compile(r"^\*([^\s,\[\]{}]+)$")


def parse_block(lines, index, indent, anchors):
    """Parse a block mapping at `indent`. Lists and block scalars are skipped, not read."""
    result = {}
    while index < len(lines) and lines[index][0] >= indent:
        line_indent, text, number = lines[index]
        if line_indent > indent:
            raise Unreadable(f"unexpected indentation at {text!r}", number)
        if text.startswith("- "):
            raise Unreadable(f"unexpected list item {text!r}", number)
        match = KEY.match(text)
        if not match:
            raise Unreadable(f"cannot read the line {text!r} (this form of YAML is not read)", number)
        double, single, plain, value = match.groups()
        if double is not None:
            try:
                key = decode_quoted(f'"{double}"', number)
            except Unreadable as error:
                raise Unreadable(str(error), number) from None
        else:
            key = single.replace("''", "'") if single is not None else plain
        value = (value or "").strip()
        anchor = None
        found = ANCHOR.match(value)
        if found:
            anchor, value = found.group(1), found.group(2).strip()
        if value.startswith("!") or (value.startswith("*") and not ALIAS.match(value)):
            raise Unreadable(f"tags are not read: {text!r}", number)
        index += 1
        if ALIAS.match(value):
            name = ALIAS.match(value).group(1)
            if name not in anchors:
                raise Unreadable(f"the alias *{name} has no anchor above it", number)
            item = anchors[name]
            while index < len(lines) and lines[index][0] > indent:
                index += 1
        elif value == "":
            following = lines[index] if index < len(lines) else None
            if following and following[0] > indent and not following[1].startswith("- "):
                item, index = parse_block(lines, index, following[0], anchors)
            else:
                while index < len(lines) and (lines[index][0] > indent or (lines[index][0] == indent and lines[index][1].startswith("- "))):
                    index += 1
                item = None
        else:
            if key == "uses" and value[0] in "'\"" and not closed(value):
                parts = [value]
                while index < len(lines) and lines[index][0] > indent and not closed("".join(parts)):
                    parts.append("\n" + lines[index][1])
                    index += 1
                value = "".join(parts)
                if not closed(value):
                    raise Unreadable(f"the quoted value for 'uses' is never closed: {text!r}", number)
            while index < len(lines) and lines[index][0] > indent:
                index += 1
            if key in ("uses", "permissions") and BLOCK_SCALAR.match(value):
                raise Unreadable(f"a folded or literal value for {key!r} is not read: {text!r}", number)
            item = Text("" if BLOCK_SCALAR.match(value) else value, number)
        if anchor:
            anchors[anchor] = item
        if key == "<<":
            if not isinstance(item, dict):
                raise Unreadable(f"a merge key must name a mapping: {text!r}", number)
            for merged, merged_value in item.items():
                result.setdefault(merged, merged_value)
            continue
        result[key] = item
    return result, index


def parse_workflow(text):
    lines = logical_lines(text)
    if not lines:
        return {}
    mapping, index = parse_block(lines, 0, lines[0][0], {})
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


ESCAPE = re.compile(r"\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))")
CALLS = "groovemap-music/automation/.github/workflows/"


def may_call_automation(text):
    """True when the file could call an automation reusable workflow, however the reference is written.

    This is deliberately wider than a real call: it undoes YAML escapes and drops quotes, whitespace and
    line-continuation backslashes, so a reference split or escaped inside a quoted scalar is still seen. A file
    that fails this test cannot name an automation workflow, so it is none of this check's business.
    """

    def decode(found):
        try:
            return chr(int(next(group for group in found.groups() if group), 16))
        except ValueError:
            return ""

    flat = ESCAPE.sub(decode, "\n".join(strip_comment(line) for line in text.splitlines()))
    flat = re.sub(r"\\\r?\n", "", flat)
    flat = re.sub(r"[\s'\"\\]", "", flat).lower()
    return CALLS in flat


def check_file(path, url, cache, local=None):
    errors = []
    source = path.read_text(encoding="utf-8", errors="replace")
    if not may_call_automation(source):
        return errors
    try:
        workflow = parse_workflow(source)
    except Unreadable as error:
        raise Unreadable(f"{path}{f':{error.line}' if error.line else ''}: {error}") from None
    try:
        jobs = jobs_of(workflow)
    except Unreadable as error:
        raise Unreadable(f"{path}{f':{error.line}' if error.line else ''}: {error}") from None
    for name, job in jobs.items():
        uses = job.get("uses")
        if uses and uses[:1] in ("'", '"') and closed(uses):
            try:
                reference = decode_quoted(uses, uses.line)
            except Unreadable as error:
                raise Unreadable(f"{path}:{error.line}: {error}") from None
        else:
            reference = unquote(uses) if uses else ""
        match = USES.match(reference.strip()) if uses else None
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
            errors.append(f"{error} (this file calls an automation workflow, and this check could not read it; it fails closed)")
    for error in errors:
        print(f"ERROR {error}", file=sys.stderr)
    if errors:
        print("A run that asks for more than its caller grants ends in startup_failure, with no job and no log.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
