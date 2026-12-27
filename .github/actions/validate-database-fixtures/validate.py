#!/usr/bin/env python3
"""Reject unspecced mocks inside Neo4j and PostgreSQL pytest fixtures.

This is a heuristic source scan, not a proof. It follows module-level aliases of the
unittest.mock constructors, the pytest-mock `mocker` fixtures, and same-file helper functions that a
database fixture calls, and it flags unspecced patch() of a database target. A fixture is a database
boundary when its source names a database or its own name is a bare connection word such as
`session` or `pool`. It cannot see cross-file helpers, dynamic construction, or other fixtures
whose source never names a database."""

from __future__ import annotations

import ast
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable


MOCK_CONSTRUCTORS = {
    "AsyncMock",
    "MagicMock",
    "Mock",
    "NonCallableMagicMock",
    "NonCallableMock",
}
AUTOSPEC_CONSTRUCTORS = {"create_autospec"}
DATABASE_MARKERS = re.compile(
    r"neo4j|psycopg|postgres|cypher|database|(?<![a-z0-9])db(?![a-z0-9])", re.IGNORECASE
)
# pytest-mock's fixtures expose the unittest.mock constructors and patch() as attributes.
PYTEST_MOCK_FIXTURES = {"mocker", "class_mocker", "module_mocker", "package_mocker", "session_mocker"}
# A fixture called only `session`, `pool` and so on stands for the database connection in a GrooveMap
# service even when its body never names the driver. Mock-style prefixes and suffixes are ignored, so
# `mock_pool` counts but `http_session` or `amqp_connection` does not. A fixture whose source names
# another transport, such as a RabbitMQ `mock_connection`, is not taken for a database by its name.
DATABASE_FIXTURE_NAMES = {"conn", "connection", "cursor", "driver", "pool", "session", "transaction", "tx"}
_FIXTURE_NAME_AFFIXES = ("mock", "fake", "stub", "dummy", "async")
OTHER_TRANSPORT_MARKERS = re.compile(
    r"rabbit|amqp|pika|kafka|redis|celery|mqtt|nats|grpc|smtp|websocket|socket|https?|requests|httpx|aiohttp",
    re.IGNORECASE,
)
EXEMPTION = re.compile(r"#\s*groovemap-db-fixture:\s*allow-unspecced\(([^)\r\n]+)\)")
SKIPPED_DIRECTORIES = {
    ".git",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".venv",
    "node_modules",
    "target",
}


@dataclass(frozen=True)
class Finding:
    path: Path
    line: int
    column: int
    fixture: str
    constructor: str
    via: str | None = None

    def render(self, root: Path) -> str:
        relative = self.path.relative_to(root).as_posix()
        helper = f" (through helper {self.via!r})" if self.via else ""
        kind = "patch without autospec or spec" if self.constructor in PATCH_NAMES else f"unspecced {self.constructor}"
        return (
            f"{relative}:{self.line}:{self.column}: {kind} in "
            f"database-boundary fixture {self.fixture!r}{helper}; use create_autospec(Interface, "
            "instance=True, spec_set=True), Mock(spec=Interface), patch(..., autospec=True), or a line-scoped "
            "# groovemap-db-fixture: allow-unspecced(reason) exemption"
        )


def dotted_name(node: ast.expr) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        owner = dotted_name(node.value)
        return f"{owner}.{node.attr}" if owner else node.attr
    return None


def is_fixture(function: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    for decorator in function.decorator_list:
        target = decorator.func if isinstance(decorator, ast.Call) else decorator
        name = dotted_name(target)
        if name and name.split(".")[-1] == "fixture":
            return True
    return False


def fixture_source(lines: list[str], function: ast.FunctionDef | ast.AsyncFunctionDef) -> str:
    end = function.end_lineno or function.lineno
    return "\n".join(lines[function.lineno - 1 : end])


def names_database_connection(name: str) -> bool:
    """Whether a fixture's own name is a bare database connection word, mock affixes aside."""
    words = [word for word in name.lower().split("_") if word]
    while words and words[0] in _FIXTURE_NAME_AFFIXES:
        words.pop(0)
    while words and words[-1] in _FIXTURE_NAME_AFFIXES:
        words.pop()
    return len(words) == 1 and words[0] in DATABASE_FIXTURE_NAMES


def is_database_fixture(lines: list[str], function: ast.FunctionDef | ast.AsyncFunctionDef) -> bool:
    source = fixture_source(lines, function)
    if DATABASE_MARKERS.search(source):
        return True
    return names_database_connection(function.name) and not OTHER_TRANSPORT_MARKERS.search(source)


def mocker_parameters(scope: ast.AST) -> set[str]:
    """Parameters in `scope` that hold a pytest-mock fixture, by fixture name or MockerFixture type."""
    names: set[str] = set()
    for node in ast.walk(scope):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        arguments = node.args
        for argument in [*arguments.posonlyargs, *arguments.args, *arguments.kwonlyargs]:
            annotation = argument.annotation
            if isinstance(annotation, ast.Constant) and isinstance(annotation.value, str):
                typed = annotation.value.split(".")[-1] == "MockerFixture"
            else:
                typed = annotation is not None and (dotted_name(annotation) or "").split(".")[-1] == "MockerFixture"
            if argument.arg in PYTEST_MOCK_FIXTURES or typed:
                names.add(argument.arg)
    return names


PATCH_NAMES = {"patch", "patch.object", "patch.multiple"}


def imported_mock_names(tree: ast.Module) -> tuple[dict[str, str], set[str]]:
    """Map local names to canonical mock names, following imports and module-level aliases."""
    constructors: dict[str, str] = {}
    modules: set[str] = set()
    known = MOCK_CONSTRUCTORS | AUTOSPEC_CONSTRUCTORS | {"patch"}
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "unittest.mock":
            for alias in node.names:
                if alias.name in known:
                    constructors[alias.asname or alias.name] = alias.name
        elif isinstance(node, ast.ImportFrom) and node.module == "unittest":
            for alias in node.names:
                if alias.name == "mock":
                    modules.add(alias.asname or alias.name)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name == "unittest.mock":
                    modules.add(alias.asname or alias.name)
    # Module-level aliases such as `Fake = MagicMock` or `patch_db = mock.patch`.
    changed = True
    while changed:
        changed = False
        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1:
                target, value = node.targets[0], node.value
            elif isinstance(node, ast.AnnAssign) and node.value is not None:
                target, value = node.target, node.value
            else:
                continue
            if not isinstance(target, ast.Name) or target.id in constructors:
                continue
            dotted = dotted_name(value)
            if not dotted:
                continue
            canonical = resolve_mock_name(dotted, constructors, modules)
            if canonical:
                constructors[target.id] = canonical
                changed = True
            elif dotted in modules and target.id not in modules:
                modules.add(target.id)
                changed = True
    return constructors, modules


def resolve_mock_name(dotted: str, imported_names: dict[str, str], imported_modules: set[str]) -> str | None:
    """Return the canonical unittest.mock name for a dotted reference, or None."""
    head, _, rest = dotted.partition(".")
    if head in imported_names:
        canonical = imported_names[head] + (f".{rest}" if rest else "")
    else:
        canonical = None
        for module in imported_modules:
            if dotted.startswith(f"{module}."):
                canonical = dotted[len(module) + 1 :]
                break
    if canonical in MOCK_CONSTRUCTORS | AUTOSPEC_CONSTRUCTORS | PATCH_NAMES:
        return canonical
    return None


def mock_constructor(
    call: ast.Call,
    imported_names: dict[str, str],
    imported_modules: set[str],
) -> str | None:
    name = dotted_name(call.func)
    return resolve_mock_name(name, imported_names, imported_modules) if name else None


def is_unspecced_patch(call: ast.Call, source: str, constructor: str) -> bool:
    """A patch of a database driver with no autospec, spec, spec_set, or replacement."""
    segment = ast.get_source_segment(source, call) or ""
    if not DATABASE_MARKERS.search(segment):
        return False
    for keyword in call.keywords:
        if keyword.arg in {"autospec", "spec", "spec_set", "new"} and not (
            isinstance(keyword.value, ast.Constant) and keyword.value.value in {None, False}
        ):
            return False
    # The replacement is patch()'s second positional argument and patch.object()'s third.
    return len(call.args) < (3 if constructor == "patch.object" else 2)


def has_interface_spec(call: ast.Call, constructor: str) -> bool:
    def names_interface(node: ast.expr) -> bool:
        return not isinstance(node, ast.Constant) or node.value not in {None, True, False}

    if constructor in AUTOSPEC_CONSTRUCTORS:
        return (bool(call.args) and names_interface(call.args[0])) or any(
            keyword.arg == "spec" and names_interface(keyword.value) for keyword in call.keywords
        )
    if call.args and names_interface(call.args[0]):
        return True
    for keyword in call.keywords:
        if keyword.arg not in {"spec", "spec_set"}:
            continue
        if names_interface(keyword.value):
            return True
    return False


def is_exempt(call: ast.Call, lines: list[str]) -> bool:
    end = call.end_lineno or call.lineno
    source = "\n".join(lines[call.lineno - 1 : end])
    match = EXEMPTION.search(source)
    return bool(match and match.group(1).strip())


def helper_closure(
    function: ast.FunctionDef | ast.AsyncFunctionDef,
    helpers: dict[str, ast.FunctionDef | ast.AsyncFunctionDef],
) -> list[ast.FunctionDef | ast.AsyncFunctionDef]:
    """Same-file module-level functions the fixture calls, directly or transitively."""
    seen: dict[str, ast.FunctionDef | ast.AsyncFunctionDef] = {}
    pending = [function]
    while pending:
        for call in ast.walk(pending.pop()):
            if isinstance(call, ast.Call) and isinstance(call.func, ast.Name):
                helper = helpers.get(call.func.id)
                if helper is not None and helper.name not in seen and helper is not function:
                    seen[helper.name] = helper
                    pending.append(helper)
    return list(seen.values())


def validate_file(path: Path) -> list[Finding]:
    source = path.read_text(encoding="utf-8")
    lines = source.splitlines()
    tree = ast.parse(source, filename=str(path))
    imported_names, imported_modules = imported_mock_names(tree)
    helpers = {
        node.name: node
        for node in tree.body
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not is_fixture(node)
    }
    findings: dict[tuple[int, int, str], Finding] = {}

    def scan(scope: ast.AST, fixture: str, via: str | None) -> None:
        modules = imported_modules | mocker_parameters(scope)
        for call in ast.walk(scope):
            if not isinstance(call, ast.Call):
                continue
            constructor = mock_constructor(call, imported_names, modules)
            if constructor in MOCK_CONSTRUCTORS:
                if has_interface_spec(call, constructor):
                    continue
            elif constructor in PATCH_NAMES:
                if not is_unspecced_patch(call, source, constructor):
                    continue
            else:
                continue
            if is_exempt(call, lines):
                continue
            key = (call.lineno, call.col_offset, fixture)
            findings.setdefault(
                key,
                Finding(
                    path=path,
                    line=call.lineno,
                    column=call.col_offset + 1,
                    fixture=fixture,
                    constructor=constructor,
                    via=via,
                ),
            )

    for function in ast.walk(tree):
        if not isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if not is_fixture(function) or not is_database_fixture(lines, function):
            continue
        scan(function, function.name, None)
        for helper in helper_closure(function, helpers):
            scan(helper, function.name, helper.name)
    return list(findings.values())


def discover(root: Path, targets: Iterable[str]) -> tuple[list[Path], list[str]]:
    files: set[Path] = set()
    errors: list[str] = []
    for raw_target in targets:
        target = Path(raw_target)
        if target.is_absolute() or ".." in target.parts:
            errors.append(f"target must be repository-relative without '..': {raw_target}")
            continue
        resolved = root / target
        if not resolved.exists():
            errors.append(f"target does not exist: {raw_target}")
            continue
        candidates = [resolved] if resolved.is_file() else resolved.rglob("*.py")
        for candidate in candidates:
            relative_parts = candidate.relative_to(root).parts
            if candidate.suffix == ".py" and not any(part in SKIPPED_DIRECTORIES for part in relative_parts):
                files.add(candidate)
    return sorted(files), errors


def configured_targets(arguments: list[str]) -> list[str]:
    if arguments:
        return arguments
    configured = os.environ.get("GROOVEMAP_DATABASE_FIXTURE_PATHS", "tests")
    return [line.strip() for line in configured.splitlines() if line.strip()]


def main(arguments: list[str] | None = None) -> int:
    arguments = list(sys.argv[1:] if arguments is None else arguments)
    root = Path(arguments.pop(0) if arguments else ".").resolve()
    if not root.is_dir():
        print(f"ERROR repository root is not a directory: {root}", file=sys.stderr)
        return 2

    targets = configured_targets(arguments)
    if not targets:
        print("ERROR at least one repository-relative scan path is required", file=sys.stderr)
        return 2
    paths, errors = discover(root, targets)
    findings: list[Finding] = []
    for path in paths:
        try:
            findings.extend(validate_file(path))
        except (OSError, UnicodeError, SyntaxError) as error:
            errors.append(f"{path.relative_to(root).as_posix()}: cannot inspect Python source: {error}")

    for error in errors:
        print(f"ERROR {error}", file=sys.stderr)
    for finding in sorted(findings, key=lambda item: (item.path, item.line, item.column)):
        print(f"ERROR {finding.render(root)}", file=sys.stderr)
    if errors or findings:
        return 1

    print(f"Validated database fixture mocks in {len(paths)} Python file(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
