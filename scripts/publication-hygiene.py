#!/usr/bin/env python3
"""Reject committed Python bytecode and absolute user-home paths before a repository is published."""

from __future__ import annotations

import argparse
import functools
import os
import re
import subprocess
import sys
from pathlib import PurePosixPath
from typing import NamedTuple

ALLOWLIST_NAME = ".publication-hygiene-allowlist"
ALL_ZEROS = re.compile(r"0+")
BYTECODE_SUFFIXES = (".pyc", ".pyo")
GITLINK_MODE = b"160000"
BINARY_PROBE = 8192

# The home prefixes are assembled from parts so this file never contains the strings it hunts for;
# repository exposure rules scan every tracked file, this one included.
_MAC_HOME = b"/" + b"Us" + b"ers"
_LINUX_HOME = b"/" + b"ho" + b"me"
# Generic or placeholder account names that identify no one. The list is closed: an exempt name must be
# the whole path segment and match case-sensitively, so a longer or differently cased name still fails.
GENERIC_ACCOUNTS = ("runner", "Shared", "user", "username", "you", "yourname", "name", "me", "example")
_NAME_CHARACTER = rb"[^\x00-\x20\\/<>:\"'|?*$%{}()\[\]~`]"
_WINDOWS_NAME_CHARACTER = rb"[^\x00-\x1f\\/<>:\"'|?*$%{}()\[\]~`]"
# A user name ends at a separator or at the end of the token: `HOME=<home>/<name>` leaks as much as
# `<home>/<name>/project` does. Trailing dots belong to the sentence, not to an exempt name.
_SEGMENT_END = rb"\.*(?:[\\/]|(?!" + _NAME_CHARACTER + rb"))"
_WINDOWS_SEGMENT_END = rb"\.*(?:[\\/]|(?!" + _WINDOWS_NAME_CHARACTER + rb"))"
_NOT_DOTS = rb"(?!" + _SEGMENT_END + rb")"
# `\/` is JSON's escaped slash; a JSON string nested in JSON doubles the backslash.
_POSIX_SEPARATOR = rb"\\*/"
_SEPARATOR = rb"[\\/]{1,4}"
# In text, a POSIX home path is absolute wherever it starts: after a space, a quote, `=`, a compiler
# flag such as `-I` or `-L`, or a word it was glued to in a log line. Only an explicitly relative
# `./` or `../`, or a path under `~/`, is not one. A drive letter is a single letter, so it must not
# end a longer word such as `file:`; one letter before it is still allowed, as in `-IC:` or `/IC:`.
_POSIX_TEXT_LEAD = rb"(?<![.~])"
_WINDOWS_TEXT_LEAD = rb"(?<![A-Za-z0-9_]{2})"
ACCOUNT_PREFIX = "account:"
# A commit exception is `<40 lowercase hex> <path>`. Anything that starts like a hash followed by white
# space is read as one, so a short or upper-case hash is refused instead of becoming an odd path.
_COMMIT_LEAD = re.compile(r"[0-9A-Fa-f]{7,64}[ \t]")
_COMMIT_ENTRY = re.compile(r"([0-9a-f]{40})[ \t]+(\S(?:.*\S)?)")
CommitException = tuple[str, str]
_ACCOUNT_NAME = re.compile(_NAME_CHARACTER + rb"+")

Patterns = tuple[tuple[str, "re.Pattern[bytes]"], ...]


@functools.lru_cache(maxsize=8)
def compile_patterns(accounts: frozenset[str] = frozenset()) -> tuple[Patterns, Patterns]:
    """Compile the text and binary patterns; `accounts` are a caller's declared service accounts.

    A declared account is exempt exactly like a generic one: as the whole path segment, with exactly
    the declared case.
    """
    def exempt(names: set[str] | frozenset[str], end: bytes) -> bytes:
        if not names:
            return b""
        ordered = sorted(names, key=lambda name: (-len(name), name))
        return rb"(?!(?-i:(?:" + b"|".join(re.escape(name.encode()) for name in ordered) + rb"))" + end + rb")"

    generic = exempt(set(GENERIC_ACCOUNTS), _SEGMENT_END)
    declared = accounts - set(GENERIC_ACCOUNTS)
    name = generic + exempt(declared, _SEGMENT_END) + _NOT_DOTS + _NAME_CHARACTER + rb"+"
    # A Windows profile name may contain spaces. A generic name followed by a space is taken as prose
    # that goes on after the path, but a declared account must end where a Windows name ends, so a
    # profile such as `<account> Smith` is still caught.
    windows_name = generic + exempt(declared, _WINDOWS_SEGMENT_END) + _NOT_DOTS + _WINDOWS_NAME_CHARACTER + rb"+"
    patterns = (
        ("home-path-macos", _POSIX_TEXT_LEAD, re.escape(_MAC_HOME) + _POSIX_SEPARATOR + name, 0),
        ("home-path-linux", _POSIX_TEXT_LEAD, re.escape(_LINUX_HOME) + _POSIX_SEPARATOR + name, 0),
        (
            "home-path-windows",
            _WINDOWS_TEXT_LEAD,
            rb"[A-Za-z]:" + _SEPARATOR + b"Us" + b"ers" + _SEPARATOR + windows_name,
            re.IGNORECASE,
        ),
    )
    # Binary files embed paths after a length byte, so they match anywhere.
    text = tuple((label, re.compile(lead + source, flags)) for label, lead, source, flags in patterns)
    binary = tuple((label, re.compile(source, flags)) for label, _, source, flags in patterns)
    return text, binary


TEXT_PATTERNS, BINARY_PATTERNS = compile_patterns()
# A web page's path is not a file system path: `https://<host>/<home>/<page>` names a page. Only
# http and https are exempt: `file:`, `ssh:`, `sftp:`, `smb:`, editor links and unknown schemes name
# files on some machine and are still scanned. So is a URL on this machine: a dev server such as
# `http://localhost:<port>/@fs<home>/...` serves the developer's own files under their real path.
WEB_SCHEMES = (b"http", b"https")
_URL_TOKEN = re.compile(rb"([A-Za-z][A-Za-z0-9+.\-]*):(?:\\*/){2}([^\x00-\x20\"'<>`?#=/\\]*)[^\x00-\x20\"'<>`?#=]*")
_LOOPBACK_HOSTS = (b"localhost", b"0.0.0.0", b"[::1]", b"[::]", b"[0:0:0:0:0:0:0:1]")
_LOOPBACK_IPV4 = re.compile(rb"127(?:\.[0-9]{1,3}){3}")
_PERCENT_ESCAPE = re.compile(rb"%([0-9A-Fa-f]{2})")
# Each round undoes one layer of percent-encoding; `%252F` is `/` encoded twice. Every escape is
# decoded, delimiters included: keeping `%3F` or `%20` encoded would let a fully encoded URL pass its
# query, or a split-off path, as part of a web page's path. The cost is that a literal web URL with an
# encoded space or `?` before a home-shaped segment is reported; allowlist such a file after review.
_PERCENT_ROUNDS = 3
_TOKEN_DELIMITERS = re.compile(rb"[\x00-\x20\"'<>()\[\]{}`,;|]")
_URL_LOOKBACK = 2048
_UTF16_BOMS = (b"\xff\xfe", b"\xfe\xff")
_UTF32_BOMS = (b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")


class HygieneError(Exception):
    """An operational failure, as opposed to a finding."""


def escape_data(value: str) -> str:
    """Escape text as GitHub's workflow-command parser expects, so it cannot end the line."""
    return value.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")


def printable(value: str) -> str:
    """Make a repository path safe to print: control and undecodable characters become escapes."""
    out = []
    for character in value:
        if character.isprintable():
            out.append(character)
        elif ord(character) <= 0xFF:
            out.append(f"\\x{ord(character):02x}")
        else:
            out.append(f"\\u{ord(character):04x}")
    return "".join(out)


def error_line(message: str) -> str:
    """Format a stderr error; the runner scans stderr for commands too, so it is escaped the same way."""
    return f"ERROR {escape_data(message)}"


def run_git(repo: str, *args: str, check: bool = True) -> subprocess.CompletedProcess[bytes]:
    result = subprocess.run(["git", "-C", repo, *args], capture_output=True, check=False)
    if check and result.returncode != 0:
        raise HygieneError(f"git {args[0]} failed: {result.stderr.decode('utf-8', 'replace').strip()}")
    return result


def resolve_commit(repo: str, revision: str) -> str | None:
    result = run_git(repo, "rev-parse", "--verify", "--quiet", "--end-of-options", f"{revision}^{{commit}}", check=False)
    return result.stdout.decode().strip() if result.returncode == 0 else None


def bytecode_path(path: str) -> bool:
    parts = path.split("/")
    return "__pycache__" in parts or parts[-1].lower().endswith(BYTECODE_SUFFIXES)


def is_loopback(authority: bytes) -> bool:
    """Whether a URL authority (`[user@]host[:port]`) names this machine."""
    host = authority.rpartition(b"@")[2].lower()
    if host.startswith(b"["):
        host = host[: host.find(b"]") + 1] if b"]" in host else host
    else:
        host = host.partition(b":")[0]
    host = host.rstrip(b".")
    return (
        not host
        or host in _LOOPBACK_HOSTS
        or host.endswith(b".localhost")
        or _LOOPBACK_IPV4.fullmatch(host) is not None
    )


def in_web_url(data: bytes, start: int) -> bool:
    """Whether the match at `start` is the path of an http or https URL on another host."""
    window = data[max(0, start - _URL_LOOKBACK) : start]
    delimiters = [match.end() for match in _TOKEN_DELIMITERS.finditer(window)]
    token = window[delimiters[-1] if delimiters else 0 :]
    url = _URL_TOKEN.fullmatch(token)
    return url is not None and url.group(1).lower() in WEB_SCHEMES and not is_loopback(url.group(2))


def percent_decoded(view: bytes) -> list[bytes]:
    """Return each percent-decoded layer of a view that differs from the one before it."""
    layers = []
    for _ in range(_PERCENT_ROUNDS):
        decoded = _PERCENT_ESCAPE.sub(lambda match: bytes([int(match.group(1), 16)]), view)
        if decoded == view:
            break
        layers.append(decoded)
        view = decoded
    return layers


def decoded_text(data: bytes) -> bytes | None:
    """Return a UTF-8 copy of a UTF-16 or UTF-32 text file that starts with a byte order mark."""
    if data.startswith(_UTF32_BOMS):
        encoding = "utf-32"
    elif data.startswith(_UTF16_BOMS):
        encoding = "utf-16"
    else:
        return None
    return data.decode(encoding, "replace").encode("utf-8", "replace")


def scan_views(data: bytes, accounts: frozenset[str] = frozenset()) -> list[tuple[bytes, Patterns]]:
    """Return each byte view of a blob to search, with the patterns that apply to it.

    A text file is scanned as it is, and also decoded to UTF-8 if a byte order mark says it is UTF-16
    or UTF-32. A binary file is scanned as bytes, and also as UTF-16 in both byte orders at both
    alignments, because compiled formats and BOM-less UTF-16 text store paths as two-byte characters.
    Every view that holds a percent escape is also scanned percent-decoded, so `%2F` hides nothing.
    """
    return [
        (layer, patterns)
        for view, patterns in encoded_views(data, accounts)
        for layer in (view, *percent_decoded(view))
    ]


def encoded_views(data: bytes, accounts: frozenset[str]) -> list[tuple[bytes, Patterns]]:
    """The raw and character-set-decoded views of a blob, before any percent-decoding."""
    text_patterns, binary_patterns = compile_patterns(accounts)
    # A byte order mark adds a decoded view; it never replaces the raw bytes, so a file that only
    # claims to be UTF-16 is still scanned as what it is.
    text = decoded_text(data)
    if text is not None:
        raw_patterns = binary_patterns if b"\0" in data[:BINARY_PROBE] else text_patterns
        return [(text, text_patterns), (data, raw_patterns)]
    if b"\0" not in data[:BINARY_PROBE]:
        return [(data, text_patterns)]
    views = [data]
    for encoding in ("utf-16-le", "utf-16-be"):
        for offset in (0, 1):
            body = data[offset:]
            views.append(body[: len(body) - len(body) % 2].decode(encoding, "replace").encode("utf-8", "replace"))
    return [(view, binary_patterns) for view in views]


def classify_content(data: bytes, accounts: frozenset[str] = frozenset()) -> list[str]:
    """Return the home-path classes found in a blob, in a fixed order, ignoring other hosts' URL paths."""
    views = scan_views(data, accounts)
    found = set()
    for view, patterns in views:
        for label, pattern in patterns:
            if label not in found and any(not in_web_url(view, match.start()) for match in pattern.finditer(view)):
                found.add(label)
    return [label for label, _ in TEXT_PATTERNS if label in found]


class Allowlist(NamedTuple):
    """Reviewed exemptions: exact paths, one path in one commit, and account names that are not people."""

    paths: frozenset[str] = frozenset()
    accounts: frozenset[str] = frozenset()
    commits: frozenset[CommitException] = frozenset()


def load_allowlist(path: str, required: bool) -> Allowlist:
    try:
        with open(path, encoding="utf-8") as handle:
            lines = handle.read().splitlines()
    except FileNotFoundError:
        if required:
            raise HygieneError(f"allowlist file not found: {printable(path)}") from None
        return Allowlist()
    except (OSError, UnicodeDecodeError) as error:
        raise HygieneError(f"allowlist file is unreadable: {printable(path)}: {error.__class__.__name__}") from None
    return parse_allowlist(lines)


def exact_path(text: str, number: int) -> str:
    pure = PurePosixPath(text)
    if pure.is_absolute() or ".." in pure.parts or any(character in text for character in "*?[]"):
        raise HygieneError(f"allowlist line {number} must be one exact repository-relative path")
    return pure.as_posix()


def commit_exception(line: str, number: int) -> CommitException:
    """Parse `<full commit hash> <path>`; a short or upper-case hash, or a loose path, is refused."""
    parsed = _COMMIT_ENTRY.fullmatch(line)
    if parsed is None:
        raise HygieneError(
            f"allowlist line {number} must be a full 40-character lower-case commit hash, a space, and one exact path "
            "with no leading or trailing space"
        )
    path = exact_path(parsed.group(2), number)
    if path != parsed.group(2) or path.endswith("/"):
        raise HygieneError(f"allowlist line {number} must name one exact repository-relative file path")
    return parsed.group(1), path


def parse_allowlist(lines: list[str]) -> Allowlist:
    paths: set[str] = set()
    accounts: set[str] = set()
    commits: set[CommitException] = set()
    for number, line in enumerate(lines, start=1):
        entry = line.strip()
        if not entry or entry.startswith("#"):
            continue
        if _COMMIT_LEAD.match(line.lstrip()):
            commits.add(commit_exception(line.lstrip(), number))
            continue
        if entry.startswith(ACCOUNT_PREFIX):
            account = entry[len(ACCOUNT_PREFIX) :].strip()
            encoded = account.encode("utf-8")
            if _ACCOUNT_NAME.fullmatch(encoded) is None or not account.strip("."):
                raise HygieneError(f"allowlist line {number} must declare one account name, as `{ACCOUNT_PREFIX} <name>`")
            accounts.add(account)
            continue
        paths.add(exact_path(entry, number))
    return Allowlist(frozenset(paths), frozenset(accounts), frozenset(commits))


def load_base_allowlist(repo: str, base: str) -> tuple[Allowlist, str, str | None]:
    """Read the allowlist as the base commit has it, so a pull request cannot approve its own findings.

    A base commit without the file has an empty allowlist. An empty or all-zero base has no commit to read
    and is treated the same way. A base that is named but cannot be resolved fails closed.
    """
    text = base.strip()
    if not text or ALL_ZEROS.fullmatch(text) is not None:
        return Allowlist(), "no base commit", None
    base_sha = resolve_commit(repo, text)
    if base_sha is None:
        raise HygieneError("allowlist base revision is not a commit in this repository; fetch it before scanning")
    shown = run_git(repo, "show", f"{base_sha}:{ALLOWLIST_NAME}", check=False)
    if shown.returncode != 0:
        exists = run_git(repo, "cat-file", "-e", f"{base_sha}:{ALLOWLIST_NAME}", check=False)
        if exists.returncode != 0:
            return Allowlist(), f"base {base_sha[:12]} has no {ALLOWLIST_NAME}", base_sha
        raise HygieneError(f"allowlist at the base commit is unreadable: {shown.stderr.decode('utf-8', 'replace').strip()}")
    try:
        lines = shown.stdout.decode("utf-8").splitlines()
    except UnicodeDecodeError:
        raise HygieneError("allowlist at the base commit is unreadable: not UTF-8") from None
    return parse_allowlist(lines), f"base {base_sha[:12]}", base_sha


def changed_paths(repo: str, base: str, head: str) -> frozenset[str]:
    """Paths the base..head range adds or changes, compared as two trees."""
    base_sha, head_sha = resolve_commit(repo, base), resolve_commit(repo, head)
    if base_sha is None or head_sha is None:
        raise HygieneError("cannot compare the base and head revisions; fetch both before scanning")
    output = run_git(repo, "diff", "--name-only", "-z", "--no-renames", "--diff-filter=ACMRT", base_sha, head_sha).stdout
    return frozenset(os.fsdecode(item) for item in output.split(b"\0") if item)


def added_entries(base: Allowlist, head: Allowlist) -> list[str]:
    return (
        sorted(head.paths - base.paths)
        + [f"{commit} {path}" for commit, path in sorted(head.commits - base.commits)]
        + [f"{ACCOUNT_PREFIX} {name}" for name in sorted(head.accounts - base.accounts)]
    )


class BlobReader:
    """Read blobs through one long-lived `git cat-file --batch` process."""

    def __init__(self, repo: str) -> None:
        self._process = subprocess.Popen(
            ["git", "-C", repo, "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL
        )

    def read(self, object_id: str) -> bytes:
        assert self._process.stdin is not None and self._process.stdout is not None
        self._process.stdin.write(object_id.encode() + b"\n")
        self._process.stdin.flush()
        header = self._process.stdout.readline().split()
        if len(header) != 3 or header[1] != b"blob":
            raise HygieneError("git cat-file could not read a blob")
        size = int(header[2])
        data = self._process.stdout.read(size)
        self._process.stdout.read(1)
        return data

    def close(self) -> None:
        if self._process.stdin is not None:
            self._process.stdin.close()
        self._process.wait()


def select_commits(repo: str, history: bool, base: str | None, head: str) -> tuple[list[tuple[str, list[str]]], str]:
    """Return (commit, parents) pairs to scan and a short description of the scope.

    Only --history scans every commit. A range without a usable base narrows to the head commit's own
    changes: published history that a new commit cannot change must not fail every later run.
    """
    head_sha = resolve_commit(repo, head)
    if head_sha is None:
        raise HygieneError("head revision is not a commit in this repository")
    revisions = [head_sha]
    description = "all commits reachable from head"
    narrowed = False
    if not history and base is not None:
        no_base = not base.strip() or ALL_ZEROS.fullmatch(base.strip()) is not None
        base_sha = None if no_base else resolve_commit(repo, base.strip())
        if base_sha is not None:
            revisions.append(f"^{base_sha}")
            description = "commits in the base..head range"
        else:
            reason = "no base revision, e.g. a new branch" if no_base else "base revision is not available locally"
            revisions = ["--max-count=1", head_sha]
            narrowed = True
            description = f"head commit's own changes only ({reason}); earlier history is not scanned"
    if not narrowed and run_git(repo, "rev-parse", "--is-shallow-repository").stdout.strip() == b"true":
        raise HygieneError("the repository is a shallow clone; fetch complete history before scanning commits")
    output = run_git(repo, "rev-list", "--parents", *revisions).stdout.decode()
    commits = []
    for line in output.splitlines():
        commit, *parents = line.split()
        commits.append((commit, parents))
    return commits, description


def commit_blobs(repo: str, commit: str, parents: list[str]) -> list[tuple[str, str]]:
    """Return (path, blob) for every blob this commit adds or changes relative to its first parent."""
    diff = ["diff-tree", "-r", "-z", "--no-commit-id", "--no-renames", "--diff-filter=ACMRT"]
    diff += [parents[0], commit] if parents else ["--root", commit]
    tokens = run_git(repo, *diff).stdout.split(b"\0")
    blobs = []
    index = 0
    while index + 1 < len(tokens) and tokens[index].startswith(b":"):
        fields = tokens[index][1:].split(b" ")
        path = os.fsdecode(tokens[index + 1])
        index += 2
        if fields[1] != GITLINK_MODE:
            blobs.append((path, fields[3].decode()))
    return blobs


def scan(
    repo: str,
    allowlist: Allowlist,
    commits: list[tuple[str, list[str]]],
    used: set[CommitException] | None = None,
) -> tuple[list[tuple[str, str, str]], int, int]:
    """Scan the worktree, then each commit's introduced blobs; return findings and the files and blobs scanned.

    A commit exception hides findings for its one path in its one commit only. Each one that hid a finding
    is added to `used`, so the caller can report an entry that matched nothing.
    """
    findings: list[tuple[str, str, str]] = []
    seen: set[tuple[str, str, str]] = set()

    def record(label: str, where: str, path: str) -> None:
        if (label, where, path) not in seen:
            seen.add((label, where, path))
            findings.append((label, where, path))

    tracked = [os.fsdecode(item) for item in run_git(repo, "ls-files", "-z").stdout.split(b"\0") if item]
    scanned_files = 0
    for path in tracked:
        if path in allowlist.paths:
            continue
        if bytecode_path(path):
            record("bytecode", "worktree", path)
        data = read_worktree_file(repo, path)
        if data is None:
            continue
        scanned_files += 1
        for label in classify_content(data, allowlist.accounts):
            record(label, "worktree", path)

    cache: dict[str, list[str]] = {}
    reader = BlobReader(repo)
    try:
        for commit, parents in commits:
            for path, blob in commit_blobs(repo, commit, parents):
                if path in allowlist.paths:
                    continue
                excepted = (commit, path) in allowlist.commits
                if blob not in cache:
                    cache[blob] = classify_content(reader.read(blob), allowlist.accounts)
                if excepted:
                    if used is not None and (cache[blob] or bytecode_path(path)):
                        used.add((commit, path))
                    continue
                if bytecode_path(path):
                    record("bytecode", commit[:12], path)
                for label in cache[blob]:
                    record(label, commit[:12], path)
    finally:
        reader.close()
    return findings, scanned_files, len(cache)


def read_worktree_file(repo: str, path: str) -> bytes | None:
    full = os.path.join(repo, path)
    try:
        if os.path.islink(full):
            return os.fsencode(os.readlink(full))
        if os.path.isfile(full):
            with open(full, "rb") as handle:
                return handle.read()
    except OSError:
        return None
    return None


def parse_arguments(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="publication-hygiene",
        description="Reject tracked Python bytecode and absolute user-home paths in the worktree and in commits.",
    )
    parser.add_argument("--repo", default=".", help="repository to scan (default: current directory)")
    parser.add_argument("--history", action="store_true", help="scan every commit reachable from the head revision (explicit only; no CI event implies it)")
    parser.add_argument(
        "--base",
        help="scan commits in BASE..HEAD; an empty or all-zero BASE, or one that is not available locally, scans the head commit's own changes only",
    )
    parser.add_argument("--head", default="HEAD", help="head revision of the range (default: HEAD)")
    parser.add_argument("--allowlist", help=f"reviewed allowlist of exact paths, commit-and-path exceptions and accounts (default: {ALLOWLIST_NAME} in the repository, if present)")
    parser.add_argument(
        "--allowlist-base",
        metavar="REV",
        help=(
            f"for a pull request: apply the {ALLOWLIST_NAME} that commit REV has, so entries the range adds do not exempt "
            "its own findings. A REV without the file means an empty allowlist. Needs --base and --head"
        ),
    )
    arguments = parser.parse_args(argv)
    if arguments.allowlist_base is not None and (arguments.allowlist is not None or arguments.base is None or arguments.history):
        parser.error("--allowlist-base needs --base and cannot be combined with --allowlist or --history")
    if arguments.history and arguments.base is not None:
        parser.error("--history and --base are mutually exclusive")
    return arguments


def main(argv: list[str] | None = None) -> int:
    arguments = parse_arguments(sys.argv[1:] if argv is None else argv)
    try:
        explicit = arguments.allowlist is not None
        allowlist_path = arguments.allowlist if explicit else os.path.join(arguments.repo, ALLOWLIST_NAME)
        allowlist = load_allowlist(allowlist_path, required=explicit)
        commits: list[tuple[str, list[str]]] = []
        description = "tracked tree at HEAD only; no commit range"
        if arguments.history or arguments.base is not None:
            commits, description = select_commits(arguments.repo, arguments.history, arguments.base, arguments.head)
        warned: list[str] = []
        stale: list[CommitException] = []
        self_exempt: set[tuple[str, str, str]] = set()
        if arguments.allowlist_base is None:
            used: set[CommitException] = set()
            findings, files, blobs = scan(arguments.repo, allowlist, commits, used)
            if arguments.history:
                stale = sorted(allowlist.commits - used)
        else:
            # Pull request: the base commit's reviewed allowlist decides, never the one the range edits.
            reviewed, source, base_sha = load_base_allowlist(arguments.repo, arguments.allowlist_base)
            description += f"; allowlist read from {source}"
            findings, files, blobs = scan(arguments.repo, reviewed, commits)
            added = added_entries(reviewed, allowlist)
            for entry in added:
                print(f"::warning title=Publication hygiene allowlist::{escape_data('this pull request adds allowlist entry ' + printable(entry) + '; it exempts only a file this pull request leaves unchanged, and a reviewer must confirm it')}")
            if added:
                # Without a base commit to compare with, every path counts as touched by this pull request.
                touched = changed_paths(arguments.repo, base_sha, arguments.head) if base_sha else None
                with_entries = set(scan(arguments.repo, allowlist, commits)[0])
                for item in findings:
                    if item in with_entries:
                        continue
                    if touched is None or item[1] != "worktree" or item[2] in touched:
                        self_exempt.add(item)
                    else:
                        warned.append(f"{item[0]} in {item[1]}: {printable(item[2])}")
                findings = [item for item in findings if item in with_entries or item in self_exempt]
    except HygieneError as error:
        print(error_line(f"publication hygiene could not run: {error}"), file=sys.stderr)
        return 2

    for commit, path in stale:
        print(
            error_line(f"allowlist commit exception matched nothing in the full history: {commit} {printable(path)}; remove it"),
            file=sys.stderr,
        )
    if findings:
        counts: dict[str, int] = {}
        for label, where, path in findings:
            counts[label] = counts.get(label, 0) + 1
            note = " (exempted only by an allowlist entry this pull request adds)" if (label, where, path) in self_exempt else ""
            print(error_line(f"{label} in {where}: {printable(path)}{note}"), file=sys.stderr)
        summary = ", ".join(f"{label}: {count}" for label, count in sorted(counts.items()))
        print(error_line(f"publication hygiene failed with {len(findings)} finding(s) ({summary})"), file=sys.stderr)
        hints = ["Matched text is never printed."]
        if self_exempt:
            # The author already added the entry the general advice would point to. Saying so again
            # sends them round in a loop; what they lack is the separate review of that entry.
            hints.append(
                "An allowlist entry cannot exempt a finding in the pull request that adds it: land the allowlist entry in "
                "its own reviewed pull request first, then rebase this one onto it."
            )
        if len(self_exempt) < len(findings):
            hints.append(
                "Remove the file and rewrite unpublished history; for a finding in published history of a file still in use, "
                "add `<full commit hash> <path>` to the allowlist; add a reviewed exact path only for a file that is never "
                f"scanned; for a service account that is not a person, declare `{ACCOUNT_PREFIX} <name>` there."
            )
        print(" ".join(hints), file=sys.stderr)
        return 1
    if stale:
        print(error_line(f"publication hygiene failed with {len(stale)} stale commit exception(s)"), file=sys.stderr)
        return 1

    for line in warned:
        print(f"::warning title=Publication hygiene allowlist::{escape_data(line + ' exists before this pull request and is exempted by an entry it adds; a reviewer must confirm it')}")
    print(
        f"Publication hygiene clean: {files} tracked file(s) in the worktree and {len(commits)} commit(s) "
        f"({blobs} distinct blob(s)) scanned; scope: {description}; allowlist entries: {len(allowlist.paths)}; "
        f"declared accounts: {len(allowlist.accounts)}; commit exceptions: {len(allowlist.commits)}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
