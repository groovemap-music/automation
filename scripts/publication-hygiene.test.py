"""Behavior tests for the publication-hygiene check; every fixture path and name is synthetic."""
import importlib.util
import os
import py_compile
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts/publication-hygiene.py"
WORKFLOW = ROOT / ".github/workflows/reusable-ci.yml"
DOCS = ROOT / "docs/interfaces.md"
sys.dont_write_bytecode = True

spec = importlib.util.spec_from_file_location("publication_hygiene", SCRIPT)
hygiene = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hygiene)

# Fixtures assemble the forbidden prefixes at run time so this file never contains one.
NAME = "synthetic" + "-person"
MAC_PATH = "/".join(["", "Us" + "ers", NAME, "project", "module.py"])
LINUX_PATH = "/".join(["", "ho" + "me", NAME, "project", "module.py"])
WINDOWS_PATH = "\\".join(["C:", "Us" + "ers", NAME, "project", "module.py"])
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


def check(repo, *args):
    result = subprocess.run(
        [sys.executable, "-B", str(SCRIPT), "--repo", str(repo), *args], capture_output=True, text=True, env=GIT_ENV, check=False
    )
    return result


class Repository:
    """A throwaway repository whose commits are made from synthetic content."""

    def __init__(self, test):
        self.directory = tempfile.TemporaryDirectory()
        test.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "repo"
        self.path.mkdir()
        git(self.path, "init", "--quiet", "--initial-branch=main")
        git(self.path, "config", "commit.gpgsign", "false")

    def commit(self, message, files=None, remove=()):
        for name, content in (files or {}).items():
            target = self.path / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content if isinstance(content, bytes) else content.encode())
        for name in remove:
            git(self.path, "rm", "--quiet", name)
        git(self.path, "add", "--all")
        git(self.path, "commit", "--quiet", "--allow-empty", "-m", message)
        return git(self.path, "rev-parse", "HEAD")


def build_bytecode(directory, recorded_path):
    """Compile a synthetic module so the resulting bytecode embeds `recorded_path` as its source path."""
    source = Path(directory) / "synthetic_module.py"
    source.write_text("VALUE = 1\n", encoding="utf-8")
    target = Path(directory) / "synthetic_module.cpython.pyc"
    py_compile.compile(str(source), cfile=str(target), dfile=recorded_path, doraise=True)
    return target.read_bytes()


class ClassificationTests(unittest.TestCase):
    def test_each_home_path_class_in_text(self):
        for label, path in (("home-path-macos", MAC_PATH), ("home-path-linux", LINUX_PATH), ("home-path-windows", WINDOWS_PATH)):
            with self.subTest(label=label):
                self.assertEqual(hygiene.classify_content(f"see {path} for details\n".encode()), [label])
        self.assertIn("home-path-windows", hygiene.classify_content(("path = " + WINDOWS_PATH.replace("\\", "/")).encode()))
        self.assertEqual(hygiene.classify_content(("file://" + MAC_PATH).encode()), ["home-path-macos"])
        self.assertEqual(hygiene.classify_content(f'"{WINDOWS_PATH.replace(chr(92), chr(92) * 2)}"'.encode()), ["home-path-windows"])

    def test_paths_in_flags_assignments_json_and_log_lines(self):
        # Each shape passed as clean before the lookbehind, separator and end-of-name rules were fixed.
        mac, linux = "/" + "Us" + "ers", "/" + "ho" + "me"
        for shape, sample, label in (
            ("compiler flag", f"CFLAGS=-I{mac}/{NAME}/include -O2\n", "home-path-macos"),
            ("linker flag", f"LDFLAGS=-L{linux}/{NAME}/lib\n", "home-path-linux"),
            ("name ends the value", f"HOME={mac}/{NAME}\n", "home-path-macos"),
            ("name ends the file", f"HOME={linux}/{NAME}", "home-path-linux"),
            ("name before a quote", f'cwd = "{mac}/{NAME}"\n', "home-path-macos"),
            ("name ends a sentence", f"It lives in {linux}/{NAME}.\n", "home-path-linux"),
            ("JSON escaped slashes", '{"cwd": "' + f"{mac}/{NAME}/app".replace("/", "\\/") + '"}\n', "home-path-macos"),
            ("JSON in JSON", '"{\\"cwd\\": \\"' + f"{linux}/{NAME}".replace("/", "\\\\/") + '\\"}"\n', "home-path-linux"),
            ("glued to a word", f"error at{mac}/{NAME}/app/main.py:3\n", "home-path-macos"),
            ("relative-looking prefix", f"docs{linux}/{NAME}/x\n", "home-path-linux"),
            ("Windows compiler flag", f"-IC:\\{'Us' + 'ers'}\\{NAME}\\include", "home-path-windows"),
            ("Windows name ends the value", f"USERPROFILE=C:\\{'Us' + 'ers'}\\{NAME}\n", "home-path-windows"),
        ):
            with self.subTest(shape=shape):
                self.assertEqual(hygiene.classify_content(sample.encode()), [label])

    def test_web_url_paths_are_not_home_paths_but_file_urls_are(self):
        mac, linux = "/" + "Us" + "ers", "/" + "ho" + "me"
        for sample in (
            f"https://example.invalid{linux}/{NAME}/page\n",
            f"see <http://example.invalid:8080{mac}/{NAME}>\n",
            '"' + f"https://example.invalid{linux}/about".replace("/", "\\/") + '"\n',
        ):
            with self.subTest(sample=sample):
                self.assertEqual(hygiene.classify_content(sample.encode()), [])
        self.assertEqual(hygiene.classify_content(f"file://{linux}/{NAME}\n".encode()), ["home-path-linux"])
        query = f"https://example.invalid/open?path={mac}/{NAME}/x\n"
        self.assertEqual(hygiene.classify_content(query.encode()), ["home-path-macos"], "a query value is not a URL path")
        both = f"https://example.invalid{linux}/a then {linux}/{NAME}/x\n"
        self.assertEqual(hygiene.classify_content(both.encode()), ["home-path-linux"], "a URL does not hide a later leak")

    def test_utf16_and_utf32_text_is_decoded_before_scanning(self):
        for encoding in ("utf-16", "utf-16-le", "utf-16-be", "utf-32"):
            for label, path in (("home-path-macos", MAC_PATH), ("home-path-linux", LINUX_PATH), ("home-path-windows", WINDOWS_PATH)):
                with self.subTest(encoding=encoding, label=label):
                    self.assertEqual(hygiene.classify_content(f"see {path} for details\r\n".encode(encoding)), [label])
        clean = "./" + "ho" + "me/guide/index.md and https://example.invalid/" + "Us" + "ers/" + NAME + "\n"
        self.assertEqual(hygiene.classify_content(clean.encode("utf-16")), [], "decoded text keeps the text rules")

    def test_a_byte_order_mark_does_not_hide_the_raw_bytes(self):
        for bom in (b"\xff\xfe", b"\xfe\xff", b"\xff\xfe\x00\x00"):
            with self.subTest(bom=bom):
                self.assertEqual(hygiene.classify_content(bom + f"see {LINUX_PATH}\n".encode()), ["home-path-linux"])

    def test_only_web_url_paths_are_exempt(self):
        mac, linux = "/" + "Us" + "ers", "/" + "ho" + "me"
        for scheme in ("ssh", "sftp", "smb", "nfs", "vscode", "ftp", "x-unknown"):
            with self.subTest(scheme=scheme):
                self.assertEqual(hygiene.classify_content(f"{scheme}://host{linux}/{NAME}/x\n".encode()), ["home-path-linux"])
                self.assertEqual(hygiene.classify_content(f"{scheme}://host{mac}/{NAME}\n".encode()), ["home-path-macos"])
        for scheme in ("http", "https", "HTTPS"):
            with self.subTest(scheme=scheme):
                self.assertEqual(hygiene.classify_content(f"{scheme}://host{linux}/{NAME}/x\n".encode()), [])

    def test_a_url_on_this_machine_is_a_file_path(self):
        # The 2026-12-26 re-judge (F8): a dev server serves the developer's own files under their real path.
        mac, linux = "/" + "Us" + "ers", "/" + "ho" + "me"
        for host in ("localhost", "localhost:5173", "LOCALHOST", "app.localhost:3000", "127.0.0.1:8000", "127.1.2.3",
                     "[::1]:3000", "[::]", "0.0.0.0:8080", "user@localhost"):
            for scheme in ("http", "https"):
                with self.subTest(host=host, scheme=scheme):
                    self.assertEqual(hygiene.classify_content(f"{scheme}://{host}/@fs{mac}/{NAME}/app/main.ts\n".encode()), ["home-path-macos"])
                    self.assertEqual(hygiene.classify_content(f"{scheme}://{host}{linux}/{NAME}\n".encode()), ["home-path-linux"])
        escaped = '"' + f"http://localhost:5173{linux}/{NAME}/x".replace("/", "\\/") + '"\n'
        self.assertEqual(hygiene.classify_content(escaped.encode()), ["home-path-linux"])
        # Other hosts keep the web-page exemption, including ones that only start like a loopback name.
        for host in ("example.invalid", "localhost.example.invalid", "127.0.0.1.example.invalid", "notlocalhost"):
            with self.subTest(host=host):
                self.assertEqual(hygiene.classify_content(f"https://{host}{mac}/{NAME}/page\n".encode()), [])

    def test_percent_encoded_paths_are_decoded_before_scanning(self):
        mac, linux, users = "/" + "Us" + "ers", "/" + "ho" + "me", "Us" + "ers"
        for sample, label in (
            (f"see {mac}/{NAME}/x".replace("/", "%2F"), "home-path-macos"),
            (f"see {linux}/{NAME}/x".replace("/", "%2f"), "home-path-linux"),
            (f"path={linux}/{NAME}".replace("/", "%252F"), "home-path-linux"),
            (f"C%3A%5C{users}%5C{NAME}%5Cproject", "home-path-windows"),
            (f"file%3A%2F%2F{mac}/{NAME}".replace("/", "%2F"), "home-path-macos"),
            (f"https://example.invalid/open?path={mac}/{NAME}/x".replace("?path=/", "?path=%2F").replace(f"{NAME}/", f"{NAME}%2F"), "home-path-macos"),
            (f"http://localhost:5173/@fs{mac}/{NAME}".replace("/@fs/", "/@fs%2F"), "home-path-macos"),
        ):
            with self.subTest(sample=sample):
                # Only the decoded view holds the home path; the raw text never spells it out.
                for prefix in (mac, linux, "\\" + users):
                    self.assertNotIn(prefix, sample)
                self.assertEqual(hygiene.classify_content(sample.encode()), [label])
        # A UTF-16 file and a binary file are decoded the same way.
        encoded = f"see {mac}/{NAME}/x".replace("/", "%2F")
        self.assertEqual(hygiene.classify_content(encoded.encode("utf-16")), ["home-path-macos"])
        self.assertEqual(hygiene.classify_content(b"\x00\x01" + encoded.encode() + b"\x00"), ["home-path-macos"])
        # Every escape is decoded, so a fully encoded URL cannot pass its query, or a path split off by
        # an encoded space, as part of a web page's path.
        encode = lambda text: "".join(f"%{ord(c):02X}" if c in "/:?=# " else c for c in text)
        for sample, label in (
            (encode(f"https://example.invalid/open?path={mac}/{NAME}/x"), "home-path-macos"),
            ("https://example.invalid/r?u=" + encode(f"https://example.invalid/p?q={linux}/{NAME}"), "home-path-linux"),
            (encode(f"https://example.invalid {mac}/{NAME}"), "home-path-macos"),
            (encode(f"https://example.invalid#{linux}/{NAME}"), "home-path-linux"),
            # The accepted cost: a literal web URL with an encoded space before a home-shaped segment.
            (f"https://example.invalid/a%20b{mac}/{NAME}/page\n", "home-path-macos"),
        ):
            with self.subTest(sample=sample):
                self.assertEqual(hygiene.classify_content(sample.encode()), [label])
        # An encoded web page URL keeps the web-page exemption, and stray escapes match nothing.
        for sample in (encode(f"https://example.invalid{mac}/{NAME}/page") + "\n", "100%2F7 and 50%25 off\n"):
            with self.subTest(sample=sample):
                self.assertEqual(hygiene.classify_content(sample.encode()), [])

    def test_binary_content_embeds_two_byte_paths_at_either_alignment(self):
        for encoding in ("utf-16-le", "utf-16-be"):
            for padding in (b"\x00\x01", b"\x00\x01\x02"):
                with self.subTest(encoding=encoding, odd=len(padding) % 2 == 1):
                    data = padding + LINUX_PATH.encode(encoding) + b"\x00\x00"
                    self.assertEqual(hygiene.classify_content(data), ["home-path-linux"])

    def test_binary_content_matches_a_name_at_the_end_of_a_string(self):
        path = "/".join(["", "Us" + "ers", NAME])
        self.assertEqual(hygiene.classify_content(b"\x00\x01z\x41" + path.encode() + b"\x00"), ["home-path-macos"])

    def test_binary_content_matches_without_a_leading_delimiter(self):
        self.assertEqual(hygiene.classify_content(b"\x00\x01z\x41" + MAC_PATH.encode() + b"\x00"), ["home-path-macos"])

    def test_relative_paths_placeholders_and_dots_are_not_home_paths(self):
        for sample in (
            "./" + "ho" + "me/guide/index.md",
            "../" + "ho" + "me/" + NAME + "/x",
            "~/" + "Us" + "ers/" + NAME + "/x",
            "/".join(["", "ho" + "me", "<name>", "x"]),
            "/".join(["", "Us" + "ers", "$USER", "x"]),
            "/".join(["", "ho" + "me", "{user}", "x"]),
            "/".join(["", "ho" + "me", "..", "x"]),
            "/".join(["", "ho" + "me", ".."]),
            "/".join(["", "ho" + "me"]) + "/",
            "/".join(["", "ho" + "me"]) + " directory",
            "plain prose with no paths",
        ):
            with self.subTest(sample=sample):
                self.assertEqual(hygiene.classify_content(sample.encode()), [])

    def test_generic_and_placeholder_account_names_are_exempt(self):
        self.assertEqual(
            hygiene.GENERIC_ACCOUNTS, ("runner", "Shared", "user", "username", "you", "yourname", "name", "me", "example")
        )
        for account in hygiene.GENERIC_ACCOUNTS:
            for path in (
                f"/{'Us' + 'ers'}/{account}/project/x.py",
                f"/{'ho' + 'me'}/{account}/project/x.py",
                f"C:\\{'Us' + 'ers'}\\{account}\\project\\x.py",
                f"C:/{'Us' + 'ers'}/{account}/project/x.py",
                f"C:\\\\{'Us' + 'ers'}\\\\{account}\\\\x",
                f"/{'Us' + 'ers'}/{account}",
                f"/{'ho' + 'me'}/{account}.",
                f"C:\\{'Us' + 'ers'}\\{account} and more",
            ):
                for data in (f"see {path}\n".encode(), b"\x00\x01z\x41" + path.encode() + b"\x00"):
                    with self.subTest(path=path, binary=b"\0" in data):
                        self.assertEqual(hygiene.classify_content(data), [])

    def test_near_misses_of_generic_names_still_fail(self):
        for account in (
            "username2", "user1", "users", "runners", "Runner", "SHARED", "shared", "You", "names", "memo", "example.com",
            "my-user", "user.name", "username-", "e", "us",
        ):
            for prefix, label in (("/" + "Us" + "ers", "home-path-macos"), ("/" + "ho" + "me", "home-path-linux")):
                for data in (f"{prefix}/{account}/x\n".encode(), b"\x00z\x10" + f"{prefix}/{account}/x".encode()):
                    with self.subTest(account=account, prefix=prefix, binary=b"\0" in data):
                        self.assertEqual(hygiene.classify_content(data), [label])
            with self.subTest(account=account, windows=True):
                data = f"C:\\{'Us' + 'ers'}\\{account}\\x".encode()
                self.assertEqual(hygiene.classify_content(data), ["home-path-windows"])

    def test_a_generic_name_does_not_hide_a_real_path_on_the_same_line(self):
        data = f"{'/' + 'Us' + 'ers'}/user/a and {MAC_PATH}\n".encode()
        self.assertEqual(hygiene.classify_content(data), ["home-path-macos"])

    def test_bytecode_paths(self):
        for path in ("a.pyc", "pkg/a.cpython-313.PYC", "pkg/a.pyo", "pkg/__pycache__/a.txt", "__pycache__/x"):
            with self.subTest(path=path):
                self.assertTrue(hygiene.bytecode_path(path))
        for path in ("a.py", "pkg/pycache/a.txt", "a.pyc.md", "docs/bytecode.md"):
            with self.subTest(path=path):
                self.assertFalse(hygiene.bytecode_path(path))

    def test_output_helpers_escape_hostile_paths(self):
        self.assertEqual(hygiene.printable("a\nb\x1b[0m\udcff"), "a\\x0ab\\x1b[0m\\udcff")
        self.assertEqual(hygiene.error_line("100%\n::error::x"), "ERROR 100%25%0A::error::x")


class WorktreeTests(unittest.TestCase):
    def test_clean_repository_passes(self):
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n", "src/a.py": "VALUE = 1\n"})
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Publication hygiene clean", result.stdout)
        self.assertEqual(result.stderr, "")

    def test_tracked_bytecode_fails_and_reports_without_content(self):
        repo = Repository(self)
        with tempfile.TemporaryDirectory() as scratch:
            bytecode = build_bytecode(scratch, MAC_PATH)
        sha = repo.commit("add bytecode", {"pkg/__pycache__/module.cpython-313.pyc": bytecode})
        result = check(repo.path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("bytecode in worktree: pkg/__pycache__/module.cpython-313.pyc", result.stderr)
        self.assertIn("home-path-macos in worktree: pkg/__pycache__/module.cpython-313.pyc", result.stderr)
        self.assertNotIn(NAME, result.stdout + result.stderr)
        self.assertNotIn(sha[:12], result.stderr)

    def test_real_bytecode_under_an_innocent_name_is_still_found_by_content(self):
        repo = Repository(self)
        with tempfile.TemporaryDirectory() as scratch:
            bytecode = build_bytecode(scratch, MAC_PATH)
        self.assertIn(MAC_PATH.encode(), bytecode)
        repo.commit("disguised", {"assets/blob.bin": bytecode})
        result = check(repo.path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("home-path-macos in worktree: assets/blob.bin", result.stderr)
        self.assertNotIn("ERROR bytecode", result.stderr)

    def test_each_text_class_in_the_worktree(self):
        for label, path in (("home-path-macos", MAC_PATH), ("home-path-linux", LINUX_PATH), ("home-path-windows", WINDOWS_PATH)):
            with self.subTest(label=label):
                repo = Repository(self)
                repo.commit("leak", {"notes.txt": f"built in {path}\n"})
                result = check(repo.path)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"{label} in worktree: notes.txt", result.stderr)
                self.assertNotIn(NAME, result.stdout + result.stderr)

    def test_symlink_target_is_scanned(self):
        repo = Repository(self)
        link = repo.path / "link"
        link.symlink_to(LINUX_PATH)
        git(repo.path, "add", "link")
        git(repo.path, "commit", "--quiet", "-m", "link")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn("home-path-linux in worktree: link", result.stderr)

    def test_hostile_path_names_cannot_start_a_workflow_command(self):
        repo = Repository(self)
        hostile = "pkg/__pycache__/x\n::error::forged.pyc"
        repo.commit("hostile", {hostile: "x"})
        result = check(repo.path)
        self.assertEqual(result.returncode, 1)
        for line in result.stderr.splitlines():
            self.assertTrue(line.startswith("ERROR ") or line.startswith("Matched text"), line)
        self.assertIn("x\\x0a::error::forged.pyc", result.stderr)


class HistoryTests(unittest.TestCase):
    def leak_then_delete(self):
        repo = Repository(self)
        first = repo.commit("clean", {"README.md": "synthetic\n"})
        leak = repo.commit("leak", {"notes/trace.txt": f"at {MAC_PATH}\n", "build/mod.pyc": b"\x00synthetic"})
        repo.commit("remove", remove=("notes/trace.txt", "build/mod.pyc"))
        last = repo.commit("later", {"docs/guide.md": "synthetic\n"})
        return repo, first, leak, last

    def test_a_file_added_then_deleted_in_the_range_still_fails(self):
        repo, first, leak, last = self.leak_then_delete()
        self.assertEqual(check(repo.path).returncode, 0, "the worktree itself is clean")
        result = check(repo.path, "--base", first, "--head", last)
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"home-path-macos in {leak[:12]}: notes/trace.txt", result.stderr)
        self.assertIn(f"bytecode in {leak[:12]}: build/mod.pyc", result.stderr)
        self.assertNotIn(NAME, result.stdout + result.stderr)

    def test_history_mode_scans_every_commit(self):
        repo, _, leak, _ = self.leak_then_delete()
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"in {leak[:12]}: notes/trace.txt", result.stderr)
        self.assertIn("2 finding(s) (bytecode: 1, home-path-macos: 1)", result.stderr)

    def test_a_range_after_the_leak_does_not_report_it(self):
        repo, _, leak, last = self.leak_then_delete()
        result = check(repo.path, "--base", leak, "--head", last)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("2 commit(s)", result.stdout)

    def test_pull_request_style_range_checks_only_the_branch(self):
        repo = Repository(self)
        repo.commit("base", {"README.md": "synthetic\n"})
        base = repo.commit("base two", {"docs/a.md": "synthetic\n"})
        git(repo.path, "checkout", "--quiet", "-b", "topic")
        repo.commit("topic leak", {"notes.txt": f"{LINUX_PATH}\n"})
        head = repo.commit("topic remove", remove=("notes.txt",))
        self.assertEqual(check(repo.path, "--base", base, "--head", head).returncode, 1)
        self.assertEqual(check(repo.path, "--base", head, "--head", head).returncode, 0)

    def test_without_a_usable_base_only_the_head_commit_and_tree_are_scanned(self):
        repo, _, leak, last = self.leak_then_delete()
        for base in ("0" * 40, "", "f" * 40):
            with self.subTest(base=base):
                result = check(repo.path, "--base", base, "--head", last)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("head commit's own changes only", result.stdout)
                self.assertIn("earlier history is not scanned", result.stdout)
                self.assertIn("1 commit(s)", result.stdout)
                self.assertNotIn(leak[:12], result.stdout + result.stderr)

    def test_the_head_commit_own_changes_still_fail_without_a_usable_base(self):
        repo, _, _, _ = self.leak_then_delete()
        leaking = repo.commit("new leak", {"notes/new.txt": f"at {LINUX_PATH}\n"})
        repo.commit("remove again", remove=("notes/new.txt",))
        for base in ("0" * 40, "f" * 40):
            with self.subTest(base=base, head="leaking commit"):
                result = check(repo.path, "--base", base, "--head", leaking)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"home-path-linux in {leaking[:12]}: notes/new.txt", result.stderr)
                self.assertNotIn("notes/trace.txt", result.stderr)
        self.assertEqual(check(repo.path, "--base", "0" * 40).returncode, 0, "the later head no longer holds the leak")

    def test_a_root_head_commit_is_scanned_in_full_without_a_base(self):
        repo = Repository(self)
        root = repo.commit("root leak", {"notes.txt": f"{WINDOWS_PATH}\n", "README.md": "synthetic\n"})
        result = check(repo.path, "--base", "0" * 40, "--head", root)
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"home-path-windows in {root[:12]}: notes.txt", result.stderr)

    def test_a_merge_head_is_compared_with_its_first_parent(self):
        repo = Repository(self)
        repo.commit("base", {"README.md": "synthetic\n"})
        git(repo.path, "checkout", "--quiet", "-b", "topic")
        repo.commit("topic", {"topic.txt": "synthetic\n"})
        git(repo.path, "checkout", "--quiet", "main")
        repo.commit("main", {"main.txt": "synthetic\n"})
        git(repo.path, "merge", "--quiet", "--no-ff", "-m", "merge", "topic")
        result = check(repo.path, "--base", "0" * 40)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("1 commit(s)", result.stdout)

    def test_a_shallow_clone_can_scan_the_head_commit_but_not_a_range_or_history(self):
        repo, _, _, last = self.leak_then_delete()
        with tempfile.TemporaryDirectory() as scratch:
            clone = Path(scratch) / "clone"
            git(scratch, "clone", "--quiet", "--depth", "1", f"file://{repo.path}", str(clone))
            self.assertEqual(check(clone, "--base", "0" * 40, "--head", last).returncode, 0)
            self.assertEqual(check(clone, "--base", last).returncode, 2)

    def test_a_clean_new_branch_reports_its_narrowed_scope(self):
        repo = Repository(self)
        head = repo.commit("clean", {"README.md": "synthetic\n"})
        result = check(repo.path, "--base", "0" * 40, "--head", head)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("no base revision", result.stdout)
        result = check(repo.path, "--base", "f" * 40, "--head", head)
        self.assertIn("base revision is not available locally", result.stdout)

    def test_history_is_explicit_only(self):
        repo, _, leak, _ = self.leak_then_delete()
        self.assertEqual(check(repo.path).returncode, 0)
        self.assertIn("tracked tree at HEAD only", check(repo.path).stdout)
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"in {leak[:12]}: notes/trace.txt", result.stderr)

    def test_a_blob_shared_by_two_commits_is_reported_for_each(self):
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        one = repo.commit("one", {"a.txt": f"{MAC_PATH}\n"})
        two = repo.commit("two", {"b.txt": f"{MAC_PATH}\n"})
        result = check(repo.path, "--history")
        self.assertIn(f"in {one[:12]}: a.txt", result.stderr)
        self.assertIn(f"in {two[:12]}: b.txt", result.stderr)

    def test_root_commit_is_scanned(self):
        repo = Repository(self)
        root = repo.commit("root leak", {"notes.txt": f"{WINDOWS_PATH}\n"})
        repo.commit("remove", remove=("notes.txt",))
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"home-path-windows in {root[:12]}: notes.txt", result.stderr)

    def test_shallow_clone_fails_closed(self):
        repo, _, _, _ = self.leak_then_delete()
        with tempfile.TemporaryDirectory() as scratch:
            clone = Path(scratch) / "clone"
            git(scratch, "clone", "--quiet", "--depth", "1", f"file://{repo.path}", str(clone))
            result = check(clone, "--history")
            self.assertEqual(result.returncode, 2)
            self.assertIn("shallow clone", result.stderr)
            self.assertEqual(check(clone).returncode, 0, "a worktree-only scan needs no history")

    def test_options_conflict_and_missing_head_are_usage_errors(self):
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        self.assertEqual(check(repo.path, "--history", "--base", "x").returncode, 2)
        result = check(repo.path, "--base", "", "--head", "does-not-exist")
        self.assertEqual(result.returncode, 2)
        self.assertIn("head revision is not a commit", result.stderr)


class AllowlistTests(unittest.TestCase):
    def test_default_allowlist_is_optional_and_ships_only_the_reviewed_docs_account(self):
        self.assertEqual(hygiene.load_allowlist("/nonexistent/allowlist", required=False), hygiene.Allowlist())
        shipped = hygiene.load_allowlist(str(ROOT / hygiene.ALLOWLIST_NAME), required=True)
        self.assertEqual(shipped, hygiene.Allowlist(frozenset(), frozenset({"guide"})), "no reviewed path, only the docs account")

    def test_the_shipped_account_exempts_the_docs_example_and_no_path_is_allowlisted(self):
        shipped = hygiene.load_allowlist(str(ROOT / hygiene.ALLOWLIST_NAME), required=True)
        self.assertEqual(hygiene.classify_content(b"see `docs/home/guide/` for the layout\n", shipped.accounts), [])
        self.assertEqual(hygiene.classify_content(b"/home/guide/project/module.py\n", shipped.accounts), [])
        self.assertEqual(hygiene.classify_content(("/" + "ho" + "me/" + NAME + "/x\n").encode(), shipped.accounts), ["home-path-linux"])
        self.assertNotIn("docs/interfaces.md", shipped.paths)

    def test_an_exact_path_is_exempt_in_the_worktree_and_in_history(self):
        repo = Repository(self)
        repo.commit("leaks", {"docs/example.md": f"{MAC_PATH}\n", "notes.txt": f"{MAC_PATH}\n"})
        self.assertEqual(check(repo.path).returncode, 1)
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("# reviewed: documented example\ndocs/example.md\n", encoding="utf-8")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn("in worktree: notes.txt", result.stderr)
        self.assertNotIn("docs/example.md", result.stderr)
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("docs/example.md\nnotes.txt\n", encoding="utf-8")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("allowlist entries: 2", result.stdout)

    def test_the_allowlist_does_not_exempt_a_different_path(self):
        repo = Repository(self)
        repo.commit("leak", {"a/notes.txt": f"{MAC_PATH}\n"})
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("notes.txt\n", encoding="utf-8")
        self.assertEqual(check(repo.path).returncode, 1)

    def commit_exception_repo(self):
        """A file that leaked in a published commit, was cleaned, and is still in use."""
        repo = Repository(self)
        leak = repo.commit("leak", {"docs/example.md": f"{MAC_PATH}\n", "other.md": "fine\n"})
        repo.commit("clean", {"docs/example.md": "clean now\n"})
        return repo, leak

    def test_a_commit_exception_hides_only_that_path_in_that_commit(self):
        repo, leak = self.commit_exception_repo()
        self.assertEqual(check(repo.path, "--history").returncode, 1)
        (repo.path / hygiene.ALLOWLIST_NAME).write_text(f"{leak} docs/example.md\n", encoding="utf-8")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("commit exceptions: 1", result.stdout)
        self.assertIn("allowlist entries: 0", result.stdout)

    def test_a_leak_added_later_to_the_same_file_still_fails(self):
        repo, leak = self.commit_exception_repo()
        (repo.path / hygiene.ALLOWLIST_NAME).write_text(f"{leak} docs/example.md\n", encoding="utf-8")
        # In the worktree.
        (repo.path / "docs/example.md").write_text(f"{MAC_PATH}\n", encoding="utf-8")
        result = check(repo.path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("in worktree: docs/example.md", result.stderr)
        # In a new commit, which the range scan and the history scan both see.
        new = repo.commit("leak again", {"docs/example.md": f"{LINUX_PATH}\n"})
        for args in (("--history",), ("--base", leak, "--head", "HEAD")):
            with self.subTest(args=args):
                result = check(repo.path, *args)
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"in {new[:12]}: docs/example.md", result.stderr)
                self.assertNotIn(f"in {leak[:12]}", result.stderr)
        self.assertNotIn(NAME, result.stderr + result.stdout)

    def test_a_commit_exception_does_not_cover_another_path_or_commit(self):
        repo, leak = self.commit_exception_repo()
        other = repo.commit("second leak", {"docs/example.md": f"{MAC_PATH}\n", "other.md": f"{MAC_PATH}\n"})
        (repo.path / hygiene.ALLOWLIST_NAME).write_text(f"{leak} docs/example.md\n", encoding="utf-8")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"in {other[:12]}: docs/example.md", result.stderr)
        self.assertIn(f"in {other[:12]}: other.md", result.stderr)
        self.assertNotIn(f"in {leak[:12]}", result.stderr)

    def test_a_commit_exception_that_matched_nothing_fails_a_full_history_scan_only(self):
        repo, leak = self.commit_exception_repo()
        stale = f"{'1' * 40} docs/example.md"
        wrong_path = f"{leak} other.md"
        (repo.path / hygiene.ALLOWLIST_NAME).write_text(f"{leak} docs/example.md\n{stale}\n{wrong_path}\n", encoding="utf-8")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"matched nothing in the full history: {'1' * 40} docs/example.md", result.stderr)
        self.assertIn(f"matched nothing in the full history: {leak} other.md", result.stderr)
        self.assertNotIn(f"history: {leak} docs/example.md", result.stderr)
        for args in ((), ("--base", leak, "--head", "HEAD")):
            with self.subTest(args=args):
                self.assertEqual(check(repo.path, *args).returncode, 0)

    def test_commit_exception_lines_are_validated(self):
        full = "a" * 40
        # A bare hash is just a path with that name: existing allowlists parse unchanged.
        self.assertEqual(hygiene.parse_allowlist([full]).paths, frozenset({full}))
        for line in (
            f"{'a' * 7} docs/example.md",
            f"{'a' * 39} docs/example.md",
            f"{'a' * 41} docs/example.md",
            f"{'A' * 40} docs/example.md",
            f"{full}  ",
            f"{full} docs/example.md ",
            f"{full} docs/*.md",
            f"{full} docs/",
            f"{full} /docs/example.md",
            f"{full} ../docs/example.md",
            f"{full} docs/../example.md",
            f"{full} ./docs/example.md",
        ):
            with self.subTest(line=line):
                with self.assertRaises(hygiene.HygieneError) as caught:
                    hygiene.parse_allowlist([line])
                self.assertIn("allowlist line 1", str(caught.exception))
        parsed = hygiene.parse_allowlist(["# note", "docs/a.md", f"{full} docs/b.md", "account: svc"])
        self.assertEqual(parsed, hygiene.Allowlist(frozenset({"docs/a.md"}), frozenset({"svc"}), frozenset({(full, "docs/b.md")})))

    def test_a_malformed_commit_line_stops_the_run_with_a_message(self):
        repo = Repository(self)
        repo.commit("clean", {"a.md": "fine\n"})
        (repo.path / hygiene.ALLOWLIST_NAME).write_text(f"{'A' * 40} a.md\n", encoding="utf-8")
        result = check(repo.path)
        self.assertEqual(result.returncode, 2)
        self.assertIn("40-character lower-case commit hash", result.stderr)

    def test_a_pull_request_cannot_exempt_its_own_new_commit_with_a_commit_exception(self):
        repo = Repository(self)
        base = repo.commit("base", {"a.md": "fine\n"})
        head = repo.commit("leak", {"a.md": f"{MAC_PATH}\n"})
        (repo.path / hygiene.ALLOWLIST_NAME).write_text(f"{head} a.md\n", encoding="utf-8")
        result = check(repo.path, "--base", base, "--head", "HEAD", "--allowlist-base", base)
        self.assertEqual(result.returncode, 1)
        self.assertIn(f"this pull request adds allowlist entry {head} a.md", result.stdout)

    def test_broad_or_unsafe_entries_are_rejected(self):
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        for entry in ("docs/*", "../outside", "/absolute/path", "dir/[ab]"):
            with self.subTest(entry=entry):
                (repo.path / hygiene.ALLOWLIST_NAME).write_text(entry + "\n", encoding="utf-8")
                result = check(repo.path)
                self.assertEqual(result.returncode, 2)
                self.assertIn("exact repository-relative path", result.stderr)

    def service_account_repository(self):
        repo = Repository(self)
        home = "/".join(["", "ho" + "me", "service-account"])
        repo.commit("image", {"Dockerfile": f"FROM scratch\nENV HOME={home} \\\n    APP={home}/app\n", "notes.txt": f"{LINUX_PATH}\n"})
        return repo

    def test_a_declared_service_account_is_exempt_by_name_not_by_file(self):
        repo = self.service_account_repository()
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1)
        self.assertIn("home-path-linux in worktree: Dockerfile", result.stderr)
        self.assertIn("account: <name>", result.stderr)
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("# reviewed: the image's service user\naccount: service-account\n", encoding="utf-8")
        result = check(repo.path, "--history")
        self.assertEqual(result.returncode, 1, "a person's home path in another file still fails")
        self.assertNotIn("Dockerfile", result.stderr)
        self.assertIn("home-path-linux in worktree: notes.txt", result.stderr)
        git(repo.path, "rm", "--quiet", "notes.txt")
        git(repo.path, "commit", "--quiet", "-m", "remove")
        result = check(repo.path)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("allowlist entries: 0; declared accounts: 1", result.stdout)

    def test_a_declared_account_does_not_hide_a_person_in_the_same_file(self):
        repo = Repository(self)
        home = "/".join(["", "ho" + "me", "service-account"])
        repo.commit("image", {"Dockerfile": f"ENV HOME={home}\nCOPY {LINUX_PATH} /app\n"})
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("account: service-account\n", encoding="utf-8")
        result = check(repo.path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("home-path-linux in worktree: Dockerfile", result.stderr)

    def test_a_declared_account_is_exact_and_a_whole_segment(self):
        accounts = frozenset({"service-account"})
        for prefix, label in (("/" + "ho" + "me/", "home-path-linux"), ("/" + "Us" + "ers/", "home-path-macos"), ("C:\\" + "Us" + "ers\\", "home-path-windows")):
            with self.subTest(prefix=prefix):
                self.assertEqual(hygiene.classify_content(f"{prefix}service-account/x".encode(), accounts), [])
                self.assertEqual(hygiene.classify_content(f"{prefix}service-account".encode(), accounts), [])
                for near in ("service-accounts", "Service-account", "service-account.d", "service"):
                    self.assertEqual(hygiene.classify_content(f"{prefix}{near}/x".encode(), accounts), [label], near)
        self.assertEqual(hygiene.classify_content(b"\x00" + ("/" + "ho" + "me/service-account").encode() + b"\x00", accounts), [])
        windows = "C:\\" + "Us" + "ers\\"
        self.assertEqual(hygiene.classify_content(f"{windows}service-account and more".encode(), accounts), ["home-path-windows"],
                         "a declared Windows account ends where a Windows profile name ends")
        self.assertEqual(hygiene.classify_content(f"{windows}service-account Smith\\x".encode(), accounts), ["home-path-windows"])
        self.assertEqual(hygiene.classify_content(f'"{windows}service-account"'.encode(), accounts), [])

    def test_malformed_account_declarations_are_rejected(self):
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        for entry in ("account:", "account: two names", "account: a/b", "account: ..", "account: $USER"):
            with self.subTest(entry=entry):
                (repo.path / hygiene.ALLOWLIST_NAME).write_text(entry + "\n", encoding="utf-8")
                result = check(repo.path)
                self.assertEqual(result.returncode, 2)
                self.assertIn("must declare one account name", result.stderr)
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("account:service-account\naccount:  other_name \n", encoding="utf-8")
        allowlist = hygiene.load_allowlist(str(repo.path / hygiene.ALLOWLIST_NAME), required=True)
        self.assertEqual(allowlist, hygiene.Allowlist(frozenset(), frozenset({"service-account", "other_name"})))

    def test_an_explicit_allowlist_must_exist(self):
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        result = check(repo.path, "--allowlist", str(repo.path / "missing"))
        self.assertEqual(result.returncode, 2)
        self.assertIn("allowlist file not found", result.stderr)


AUTOMATION_URL = "https://github.com/groovemap-music/automation.git"
STEP = "Reject committed bytecode and local home paths"


class Automation:
    """A local stand-in for this repository; git rewrites the public URL to it, so no test uses the network."""

    def __init__(self, test, script=None):
        self.repo = Repository(test)
        git(self.repo.path, "config", "uploadpack.allowAnySHA1InWant", "true")
        self.sha = self.publish(SCRIPT.read_text(encoding="utf-8") if script is None else script)
        temporary = tempfile.TemporaryDirectory()
        test.addCleanup(temporary.cleanup)
        self.temporary = temporary.name

    def publish(self, script):
        return self.repo.commit("publish", {"scripts/publication-hygiene.py": script})

    def environment(self):
        return {
            **GIT_ENV,
            "GIT_CONFIG_COUNT": "1",
            "GIT_CONFIG_KEY_0": f"url.{self.repo.path.as_uri()}.insteadOf",
            "GIT_CONFIG_VALUE_0": AUTOMATION_URL,
            "RUNNER_TEMP": self.temporary,
        }


def step_block():
    workflow = WORKFLOW.read_text(encoding="utf-8")
    start = workflow.index(f"      - name: {STEP}\n")
    return workflow[start : workflow.index("\n      - name: ", start + 1)]


def run_step(automation, repo, sha=None, **event):
    lines = step_block().split("        run: |\n", 1)[1].split("\n")
    script = "\n".join(line[10:] for line in lines)
    env = {
        **automation.environment(),
        "HYGIENE_SOURCE_REPOSITORY": "groovemap-music/automation",
        "HYGIENE_SOURCE_SHA": automation.sha if sha is None else sha,
        **{f"HYGIENE_{key}": value for key, value in event.items()},
    }
    return subprocess.run(["bash", "-c", script], cwd=repo.path, capture_output=True, text=True, env=env, check=False)


def documented_recipe():
    text = DOCS.read_text(encoding="utf-8")
    block = text.split("<!-- publication-hygiene-recipe -->\n```just\n", 1)[1]
    return block.split("```", 1)[0]


def pin(repo, *shas):
    """Write caller workflows pinning reusable-ci.yml; they stay untracked so scans see only the fixture."""
    directory = repo.path / ".github/workflows"
    directory.mkdir(parents=True, exist_ok=True)
    for number, sha in enumerate(shas):
        uses = f"    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@{sha} # synthetic\n"
        (directory / f"ci{number}.yml").write_text(f"jobs:\n  required:\n{uses}", encoding="utf-8")


def recipe_script(*args):
    body = documented_recipe().split("hygiene *args:\n", 1)[1]
    return "\n".join(line[4:] for line in body.split("\n")).replace("{{args}}", " ".join(args))


def run_recipe(automation, repo, *args):
    script = recipe_script(*args)
    return subprocess.run(["bash", "-c", script], cwd=repo.path, capture_output=True, text=True, env=automation.environment(), check=False)


class Worktree:
    """A linked worktree of `repo`, added the way a clean-checkout validator adds one: detached, with no setup."""

    def __init__(self, test, repo, name):
        directory = tempfile.TemporaryDirectory()
        test.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / name
        git(repo.path, "worktree", "add", "--quiet", "--detach", str(self.path), "HEAD")


def hygiene_cache(repo):
    return repo.path / ".git" / "publication-hygiene"


def outcome(result):
    return result.returncode, result.stdout, result.stderr


class PullRequestAllowlistTests(unittest.TestCase):
    """A pull request reads the allowlist from its base commit, so it cannot exempt its own findings."""

    def base_repo(self, allowlist=None, **files):
        repo = Repository(self)
        content = {"README.md": "synthetic\n", **files}
        if allowlist is not None:
            content[hygiene.ALLOWLIST_NAME] = allowlist
        base = repo.commit("base", content)
        git(repo.path, "checkout", "--quiet", "-b", "topic")
        return repo, base

    def review(self, repo, base, *extra):
        return check(repo.path, "--base", base, "--head", "HEAD", "--allowlist-base", base, *extra)

    def test_a_pull_request_that_adds_a_leak_and_its_allowlist_entry_fails(self):
        repo, base = self.base_repo()
        repo.commit("leak and exemption", {"notes.txt": f"{MAC_PATH}\n", hygiene.ALLOWLIST_NAME: "notes.txt\n"})
        self.assertEqual(check(repo.path, "--base", base, "--head", "HEAD").returncode, 0, "the tree's own file still exempts it")
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 1)
        self.assertIn("in worktree: notes.txt (exempted only by an allowlist entry this pull request adds)", result.stderr)
        self.assertIn("::warning title=Publication hygiene allowlist::this pull request adds allowlist entry notes.txt", result.stdout)
        self.assertNotIn(NAME, result.stdout + result.stderr)
        self.assertIn("land the allowlist entry in its own reviewed pull request first", result.stderr)
        self.assertNotIn("add a reviewed exact path", result.stderr, "do not tell the author to add the entry they just added")

    def test_a_pull_request_that_adds_a_container_home_and_its_account_is_told_to_land_the_entry_first(self):
        # The 2026-12-26 re-judge (F10): the hint told this author to declare the account they had just declared.
        repo, base = self.base_repo()
        home = LINUX_PATH.rsplit("/", 2)[0]
        repo.commit("worker", {"Dockerfile": f"ENV APP={home}/app\n", hygiene.ALLOWLIST_NAME: f"account: {NAME}\n"})
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 1)
        self.assertIn("Dockerfile (exempted only by an allowlist entry this pull request adds)", result.stderr)
        self.assertIn("land the allowlist entry in its own reviewed pull request first", result.stderr)
        self.assertNotIn(f"declare `{hygiene.ACCOUNT_PREFIX} <name>`", result.stderr)
        # Only the warning names the entry the pull request adds; no error line repeats a matched path.
        self.assertNotIn(home, result.stdout + result.stderr)

    def test_a_pull_request_with_its_own_and_other_findings_gets_both_hints(self):
        repo, base = self.base_repo()
        repo.commit("mixed", {"notes.txt": f"{MAC_PATH}\n", "other.txt": f"{LINUX_PATH}\n", hygiene.ALLOWLIST_NAME: "notes.txt\n"})
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 1)
        self.assertIn("land the allowlist entry in its own reviewed pull request first", result.stderr)
        self.assertIn(f"declare `{hygiene.ACCOUNT_PREFIX} <name>`", result.stderr)
        plain = check(repo.path, "--base", base, "--head", "HEAD")
        self.assertNotIn("land the allowlist entry", plain.stderr, "a scan without a pull request base has no self-exemption")

    def test_a_leak_changed_in_the_range_fails_even_when_the_entry_was_added_in_a_later_commit(self):
        repo, base = self.base_repo(notes_old="synthetic\n")
        repo.commit("leak", {"notes.txt": f"{MAC_PATH}\n"})
        repo.commit("exempt", {hygiene.ALLOWLIST_NAME: "notes.txt\n"})
        repo.commit("hide", remove=("notes.txt",))
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 1)
        self.assertIn("notes.txt (exempted only by an allowlist entry this pull request adds)", result.stderr)

    def test_an_added_account_does_not_exempt_a_file_the_pull_request_changes(self):
        repo, base = self.base_repo()
        repo.commit("account", {"Dockerfile": "ENV HOME=" + LINUX_PATH.rsplit("/", 2)[0] + "\n", hygiene.ALLOWLIST_NAME: f"account: {NAME}\n"})
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 1)
        self.assertIn("account: " + NAME, result.stdout)

    def test_an_entry_for_an_existing_reviewed_leak_only_warns(self):
        repo, base = self.base_repo(**{"docs/example.md": f"{MAC_PATH}\n"})
        repo.commit("exempt", {hygiene.ALLOWLIST_NAME: "docs/example.md\n"})
        self.assertEqual(check(repo.path, "--base", base, "--head", "HEAD").returncode, 0)
        strict = check(repo.path, "--base", base, "--head", "HEAD", "--allowlist", str(repo.path / "missing"))
        self.assertEqual(strict.returncode, 2)
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("this pull request adds allowlist entry docs/example.md", result.stdout)
        self.assertIn("docs/example.md exists before this pull request", result.stdout)
        self.assertIn("allowlist read from base", result.stdout)
        self.assertNotIn(NAME, result.stdout + result.stderr)

    def test_entries_already_on_the_base_apply_and_do_not_warn(self):
        repo, base = self.base_repo(allowlist="docs/example.md\n", **{"docs/example.md": f"{MAC_PATH}\n"})
        repo.commit("edit the exempt file", {"docs/example.md": f"{MAC_PATH}\nmore\n"})
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("::warning", result.stdout)
        self.assertIn("allowlist entries: 1", result.stdout)

    def test_a_removed_entry_stops_applying_only_after_it_is_reviewed(self):
        repo, base = self.base_repo(allowlist="docs/example.md\n", **{"docs/example.md": f"{MAC_PATH}\n"})
        repo.commit("drop the entry", {hygiene.ALLOWLIST_NAME: ""})
        self.assertEqual(self.review(repo, base).returncode, 0, "the base file is the reviewed one")
        self.assertEqual(check(repo.path, "--base", base, "--head", "HEAD").returncode, 1)

    def test_a_base_without_the_file_is_an_empty_allowlist(self):
        repo, base = self.base_repo()
        repo.commit("no change", {"docs/a.md": "synthetic\n"})
        result = self.review(repo, base)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"has no {hygiene.ALLOWLIST_NAME}", result.stdout)
        self.assertIn("allowlist entries: 0", result.stdout)
        repo.commit("leak", {"notes.txt": f"{MAC_PATH}\n"})
        self.assertEqual(self.review(repo, base).returncode, 1)

    def test_an_unresolvable_base_fails_closed_and_a_zero_base_is_empty(self):
        repo, base = self.base_repo()
        repo.commit("allow", {hygiene.ALLOWLIST_NAME: "notes.txt\n", "notes.txt": f"{MAC_PATH}\n"})
        missing = check(repo.path, "--base", base, "--head", "HEAD", "--allowlist-base", "1" * 40)
        self.assertEqual(missing.returncode, 2)
        self.assertIn("allowlist base revision is not a commit", missing.stderr)
        zeros = check(repo.path, "--base", "0" * 40, "--head", "HEAD", "--allowlist-base", "0" * 40)
        self.assertEqual(zeros.returncode, 1)
        self.assertIn("exempted only by an allowlist entry this pull request adds", zeros.stderr)

    def test_push_mode_reads_the_trees_own_allowlist(self):
        repo, base = self.base_repo()
        head = repo.commit("reviewed exemption", {"notes.txt": f"{MAC_PATH}\n", hygiene.ALLOWLIST_NAME: "notes.txt\n"})
        result = check(repo.path, "--base", base, "--head", head)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("::warning", result.stdout)
        self.assertIn("allowlist entries: 1", result.stdout)

    def test_the_option_needs_a_range_and_excludes_other_allowlist_sources(self):
        repo, base = self.base_repo()
        for args in (("--allowlist-base", base), ("--history", "--allowlist-base", base), ("--base", base, "--allowlist-base", base, "--allowlist", "x")):
            with self.subTest(args):
                self.assertEqual(check(repo.path, *args).returncode, 2)

    def test_the_hosted_step_applies_the_base_allowlist_on_pull_requests_only(self):
        automation = Automation(self)
        repo, base = self.base_repo()
        head = repo.commit("leak and exemption", {"notes.txt": f"{MAC_PATH}\n", hygiene.ALLOWLIST_NAME: "notes.txt\n"})
        pull = run_step(automation, repo, EVENT="pull_request", PR_BASE=base, PR_HEAD=head)
        self.assertEqual(pull.returncode, 1, pull.stderr)
        self.assertIn("exempted only by an allowlist entry this pull request adds", pull.stderr)
        push = run_step(automation, repo, EVENT="push", PUSH_BEFORE=base, PUSH_AFTER=head)
        self.assertEqual(push.returncode, 0, push.stderr)


class LocalRecipeTests(unittest.TestCase):
    def leaky_caller(self, automation):
        repo = Repository(self)
        first = repo.commit("clean", {"README.md": "synthetic\n"})
        leak = repo.commit("leak", {"notes.txt": f"{MAC_PATH}\n"})
        head = repo.commit("remove", remove=("notes.txt",))
        pin(repo, automation.sha)
        fetched = run_recipe(automation, repo, "--fetch")
        self.assertEqual(fetched.returncode, 0, fetched.stderr)
        return repo, first, leak, head

    def test_the_recipe_and_the_step_agree(self):
        automation = Automation(self)
        repo, first, leak, head = self.leaky_caller(automation)
        cases = (
            (1, (first, head), "a leak removed inside the range"),
            (0, (leak, head), "a leak before the range"),
            (0, ("0" * 40, head), "a new branch"),
        )

        def compare(status, base, tip, label):
            with self.subTest(label):
                local = run_recipe(automation, repo, "--base", base, "--head", tip)
                hosted = run_step(automation, repo, EVENT="push", PUSH_BEFORE=base, PUSH_AFTER=tip)
                self.assertEqual(local.returncode, status, local.stderr)
                self.assertEqual(outcome(local), outcome(hosted))

        for status, (base, tip), label in cases:
            compare(status, base, tip, label)
        (repo.path / hygiene.ALLOWLIST_NAME).write_text("notes.txt\n", encoding="utf-8")
        compare(0, first, head, "the caller's allowlist")
        self.assertEqual(outcome(run_recipe(automation, repo)), outcome(run_step(automation, repo, EVENT="schedule")))
        self.assertEqual(git(repo.path, "rev-parse", "--is-shallow-repository"), "false")

    def test_both_routes_run_the_pinned_revision_not_a_newer_one(self):
        automation = Automation(self, script="print('pinned revision')\n")
        automation.publish("print('newer revision')\n")
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        pin(repo, automation.sha)
        self.assertEqual(run_recipe(automation, repo, "--fetch").returncode, 0)
        self.assertEqual(run_recipe(automation, repo).stdout, "pinned revision\n")
        self.assertEqual(run_step(automation, repo, EVENT="schedule").stdout, "pinned revision\n")

    def test_the_recipe_is_offline_once_fetched_and_follows_the_pin(self):
        automation = Automation(self, script="print('old')\n")
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        pin(repo, automation.sha)
        unfetched = run_recipe(automation, repo)
        self.assertEqual(unfetched.returncode, 2)
        self.assertIn("just hygiene --fetch", unfetched.stderr)
        self.assertEqual(run_recipe(automation, repo, "--fetch").returncode, 0)
        moved = automation.publish("print('new')\n")
        automation.repo.path.rename(automation.repo.path.with_name("offline"))
        self.assertEqual(run_recipe(automation, repo).stdout, "old\n")
        pin(repo, moved)
        self.assertEqual(run_recipe(automation, repo).returncode, 2, "a moved pin never runs the old script")
        self.assertNotEqual(run_recipe(automation, repo, "--fetch").returncode, 0)
        self.assertEqual(run_recipe(automation, repo).returncode, 2, "a failed fetch leaves no script behind")
        self.assertEqual(sorted(path.name for path in hygiene_cache(repo).iterdir()), [f"{automation.sha}.py"])
        automation.repo.path.with_name("offline").rename(automation.repo.path)
        self.assertEqual(run_recipe(automation, repo, "--fetch").returncode, 0)
        self.assertEqual(run_recipe(automation, repo).stdout, "new\n")

    def test_a_new_worktree_of_the_clone_reuses_the_fetched_script(self):
        automation = Automation(self, script="print('pinned revision')\n")
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        pin(repo, automation.sha)
        self.assertEqual(run_recipe(automation, repo, "--fetch").returncode, 0)
        self.assertTrue((hygiene_cache(repo) / f"{automation.sha}.py").is_file(), "the cache is in the common Git directory")
        automation.repo.path.rename(automation.repo.path.with_name("offline"))
        for name in ("verify-one", "verify-two"):
            with self.subTest(name):
                linked = Worktree(self, repo, name)
                pin(linked, automation.sha)
                result = run_recipe(automation, linked)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(result.stdout, "pinned revision\n")

    def test_a_fetch_from_a_linked_worktree_serves_the_whole_clone(self):
        automation = Automation(self, script="print('pinned revision')\n")
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        seat = Worktree(self, repo, "seat")
        pin(seat, automation.sha)
        self.assertEqual(run_recipe(automation, seat, "--fetch").returncode, 0)
        verify = Worktree(self, repo, "verify")
        pin(verify, automation.sha)
        pin(repo, automation.sha)
        for checkout in (verify, repo):
            with self.subTest(checkout=checkout.path.name):
                self.assertEqual(run_recipe(automation, checkout).stdout, "pinned revision\n")
        unpinned = Worktree(self, repo, "moved")
        pin(unpinned, "f" * 40)
        self.assertEqual(run_recipe(automation, unpinned).returncode, 2, "a different pin still needs its own fetch")

    def test_concurrent_fetches_from_several_worktrees_all_succeed(self):
        automation = Automation(self, script="print('pinned revision')\n")
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        checkouts = [Worktree(self, repo, f"verify-{number}") for number in range(4)]
        for checkout in checkouts:
            pin(checkout, automation.sha)
        processes = [
            subprocess.Popen(
                ["bash", "-c", recipe_script("--fetch")],
                cwd=checkout.path,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                env=automation.environment(),
            )
            for checkout in checkouts
        ]
        for process in processes:
            _, stderr = process.communicate(timeout=120)
            self.assertEqual(process.returncode, 0, stderr)
        self.assertEqual(sorted(path.name for path in hygiene_cache(repo).iterdir()), [f"{automation.sha}.py"])
        for checkout in checkouts:
            self.assertEqual(run_recipe(automation, checkout).stdout, "pinned revision\n")

    def test_a_missing_mutable_or_split_pin_fails(self):
        automation = Automation(self)
        for label, shas in (("none", ()), ("mutable", ("main",)), ("split", ("a" * 40, "b" * 40))):
            with self.subTest(label):
                repo = Repository(self)
                pin(repo, *shas)
                (repo.path / ".github/workflows").mkdir(parents=True, exist_ok=True)
                (repo.path / ".github/workflows/other.yml").write_text("name: other\n", encoding="utf-8")
                result = run_recipe(automation, repo, "--fetch")
                self.assertEqual(result.returncode, 2)
                self.assertIn("exactly one full commit SHA", result.stderr)

    @unittest.skipUnless(shutil.which("just"), "just is not installed")
    def test_just_accepts_the_documented_recipe(self):
        automation = Automation(self)
        repo, first, _, head = self.leaky_caller(automation)
        (repo.path / "Justfile").write_text(documented_recipe(), encoding="utf-8")
        command = ["just", "hygiene", "--base", first, "--head", head]
        result = subprocess.run(command, cwd=repo.path, capture_output=True, text=True, env=automation.environment(), check=False)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("home-path-macos in", result.stderr)


class WorkflowStepTests(unittest.TestCase):
    def test_the_step_has_no_copy_of_the_logic(self):
        block = step_block()
        self.assertNotIn("<<", block)
        self.assertNotIn("import ", block)
        self.assertNotIn("def ", block)
        for source in (block, documented_recipe()):
            self.assertIn(":scripts/publication-hygiene.py", source)

    def test_the_step_refuses_a_revision_that_is_not_a_full_commit(self):
        automation = Automation(self)
        repo = Repository(self)
        repo.commit("clean", {"README.md": "synthetic\n"})
        for sha in ("", "main"):
            with self.subTest(sha=sha):
                result = run_step(automation, repo, sha=sha, EVENT="schedule")
                self.assertEqual(result.returncode, 2)
                self.assertIn("not a full commit SHA", result.stderr)

    def test_the_step_scopes_each_event(self):
        automation = Automation(self)
        repo = Repository(self)
        first = repo.commit("clean", {"README.md": "synthetic\n"})
        repo.commit("leak", {"notes.txt": f"{MAC_PATH}\n"})
        head = repo.commit("remove", remove=("notes.txt",))
        for event in ("schedule", "workflow_dispatch", "release"):
            with self.subTest(event=event):
                result = run_step(automation, repo, EVENT=event)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("tracked tree at HEAD only", result.stdout)
        result = run_step(automation, repo, EVENT="push", PUSH_BEFORE="0" * 40, PUSH_AFTER=head)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("head commit's own changes only", result.stdout)
        result = run_step(automation, repo, EVENT="push", PUSH_BEFORE=first, PUSH_AFTER=head)
        self.assertEqual(result.returncode, 1)
        self.assertIn("home-path-macos in", result.stderr)
        result = run_step(automation, repo, EVENT="pull_request", PR_BASE=first, PR_HEAD=head)
        self.assertEqual(result.returncode, 1)
        (repo.path / "tree.txt").write_text(f"{LINUX_PATH}\n", encoding="utf-8")
        git(repo.path, "add", "tree.txt")
        result = run_step(automation, repo, EVENT="schedule")
        self.assertEqual(result.returncode, 1, "a leak in the tracked tree still fails a scheduled run")
        self.assertIn("home-path-linux in worktree: tree.txt", result.stderr)

    def test_the_step_is_in_required_validation_after_the_secret_scan(self):
        workflow = WORKFLOW.read_text(encoding="utf-8")
        scan = workflow.index("      - name: Scan repository and history for secrets")
        step = workflow.index(f"      - name: {STEP}")
        following = workflow.index("      - name: Build package or application artifact")
        self.assertLess(scan, step)
        self.assertLess(step, following)
        block = workflow[step:following]
        for expected in (
            "github.event_name",
            "github.event.before",
            "github.event.after",
            "github.event.pull_request.base.sha",
            "github.event.pull_request.head.sha",
            "github.event.merge_group.base_sha",
            "hygiene_range=()",
        ):
            self.assertIn(expected, block)
        self.assertNotIn("if:", block, "every caller runs the check")


class EvidenceTests(unittest.TestCase):
    def test_each_reported_leak_shape_fails_a_history_scan(self):
        mac, linux = "/" + "Us" + "ers", "/" + "ho" + "me"
        shapes = {
            "path in prose": (f"see {mac}/{NAME}/project/file.txt\n".encode(), "home-path-macos"),
            "compiler flag": (f"CFLAGS=-I{mac}/{NAME}/include -O2\n".encode(), "home-path-macos"),
            "linker flag": (f"LDFLAGS=-L{linux}/{NAME}/lib\n".encode(), "home-path-linux"),
            "name ends the value": (f"HOME={mac}/{NAME}\n".encode(), "home-path-macos"),
            "JSON escaped slashes": (('{"cwd": "' + f"{mac}/{NAME}/app".replace("/", "\\/") + '"}\n').encode(), "home-path-macos"),
            "glued to a word": (f"error at{mac}/{NAME}/app/main.py:3\n".encode(), "home-path-macos"),
            "UTF-16 text": (f"see {mac}/{NAME}/project/file.txt\n".encode("utf-16"), "home-path-macos"),
        }
        for shape, (content, label) in shapes.items():
            with self.subTest(shape=shape):
                repo = Repository(self)
                sha = repo.commit("leak", {"leak.txt": content})
                repo.commit("remove", remove=("leak.txt",))
                result = check(repo.path, "--history")
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(f"{label} in {sha[:12]}: leak.txt", result.stderr)
                self.assertNotIn(NAME, result.stdout + result.stderr)


class CommandLineTests(unittest.TestCase):
    def test_the_repository_itself_is_clean(self):
        result = check(ROOT)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_the_repository_published_history_is_clean_with_the_shipped_allowlist(self):
        # ci.yml runs `just hygiene --history`; the reviewed allowlist must keep it green on the published history.
        if git(ROOT, "rev-parse", "--is-shallow-repository") == "true":
            self.skipTest("a shallow checkout cannot scan history")
        result = check(ROOT, "--history")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("scope: all commits reachable from head", result.stdout)

    def test_a_placeholder_shaped_home_path_added_today_still_fails_with_the_shipped_allowlist(self):
        repo = Repository(self)
        allowlist = (ROOT / hygiene.ALLOWLIST_NAME).read_text(encoding="utf-8")
        home = "ho" + "me"
        repo.commit("published docs example", {hygiene.ALLOWLIST_NAME: allowlist, "docs/page.md": f"see `docs/{home}/guide/`\n"})
        repo.commit("reworded", {"docs/page.md": "synthetic\n"})
        self.assertEqual(check(repo.path, "--history").returncode, 0)
        # The same shape with any other name is a new finding, in the worktree and in history.
        for path in (f"docs/{home}/{NAME}/", "/".join(["", home, NAME, "project"])):
            with self.subTest(path=path):
                new = repo.commit("new placeholder", {"docs/page.md": f"see `{path}`\n"})
                self.assertEqual(check(repo.path).returncode, 1)
                result = check(repo.path, "--history")
                self.assertEqual(result.returncode, 1)
                self.assertIn(f"home-path-linux in {new[:12]}: docs/page.md", result.stderr)
                self.assertNotIn(NAME, result.stdout + result.stderr)
                repo.commit("reworded", {"docs/page.md": "synthetic\n"})


if __name__ == "__main__":
    unittest.main()
