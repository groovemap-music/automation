#!/usr/bin/env python3
"""Behavior tests for the reusable database-fixture validator."""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
VALIDATOR = ROOT / ".github/actions/validate-database-fixtures/validate.py"
FIXTURES = ROOT / "fixtures/database-fixtures"
ACTION = ROOT / ".github/actions/validate-database-fixtures/action.yml"


def run(name: str, paths: str | None = None) -> subprocess.CompletedProcess[str]:
    environment = os.environ.copy()
    if paths is not None:
        environment["GROOVEMAP_DATABASE_FIXTURE_PATHS"] = paths
    return subprocess.run(
        ["python3", str(VALIDATOR), str(FIXTURES / name)],
        check=False,
        capture_output=True,
        env=environment,
        text=True,
    )


action = ACTION.read_text(encoding="utf-8")
assert "paths:" in action
assert "GROOVEMAP_DATABASE_FIXTURE_PATHS: ${{ inputs.paths }}" in action
assert '"${GITHUB_WORKSPACE}"' in action

valid = run("valid", "tests/conftest.py")
assert valid.returncode == 0, valid.stderr
assert valid.stderr == ""
assert "Validated database fixture mocks in 1 Python file(s)." in valid.stdout

invalid = run("invalid")
assert invalid.returncode == 1, invalid.stdout
assert invalid.stdout == ""
assert "tests/conftest.py:8:12: unspecced MagicMock" in invalid.stderr
assert "database-boundary fixture 'mock_neo4j_driver'" in invalid.stderr
assert "tests/conftest.py:14:12: unspecced AsyncMock" in invalid.stderr
assert "database-boundary fixture 'postgresql_connection'" in invalid.stderr
assert "fixtures/database-fixtures" not in invalid.stderr

HEADER = "import pytest\nimport pytest_asyncio\nimport unittest.mock as um\n"
MOCK_IMPORT = "from unittest.mock import MagicMock, patch\nfrom unittest import mock\n"
PROBES = {
    # name: (source, must_fail)
    "bare": ("@pytest.fixture\ndef neo4j_session():\n    return MagicMock()\n", True),
    "attribute": ("@pytest.fixture\ndef neo4j_session():\n    return mock.MagicMock()\n", True),
    "renamed import": (
        "from unittest.mock import MagicMock as MM\n\n@pytest.fixture\ndef neo4j_session():\n    return MM()\n",
        True,
    ),
    "pytest_asyncio": (
        "@pytest_asyncio.fixture\nasync def neo4j_session():\n    return MagicMock()\n",
        True,
    ),
    "module alias": (
        "Fake = MagicMock\n\n@pytest.fixture\ndef neo4j_session():\n    return Fake()\n",
        True,
    ),
    "same-file helper": (
        "def build():\n    return MagicMock()\n\n"
        "@pytest.fixture\ndef neo4j_session():\n    return build()\n",
        True,
    ),
    "db-named fixture": ("@pytest.fixture\ndef db_session():\n    return MagicMock()\n", True),
    "unspecced patch": (
        "@pytest.fixture\ndef session():\n    with patch('neo4j.GraphDatabase.driver') as driver:\n"
        "        yield driver\n",
        True,
    ),
    "specced patch": (
        "@pytest.fixture\ndef session():\n"
        "    with patch('neo4j.GraphDatabase.driver', autospec=True) as driver:\n        yield driver\n",
        False,
    ),
    "unrelated helper": (
        "def build():\n    return MagicMock()\n\n@pytest.fixture\ndef http_client():\n    return build()\n",
        False,
    ),
    "unspecced patch.object": (
        "import neo4j\n\n@pytest.fixture\ndef graph_driver():\n"
        "    with patch.object(neo4j.GraphDatabase, 'driver') as driver:\n        yield driver\n",
        True,
    ),
    "patch.object with a replacement": (
        "import neo4j\n\n@pytest.fixture\ndef graph_driver(fake):\n"
        "    with patch.object(neo4j.GraphDatabase, 'driver', fake) as driver:\n        yield driver\n",
        False,
    ),
    # The 2026-12-26 re-judge's surviving probes (F7): pytest-mock, and a fixture named only `session`.
    "pytest-mock constructor": ("@pytest.fixture\ndef neo4j_driver(mocker):\n    return mocker.MagicMock()\n", True),
    "pytest-mock patch": ("@pytest.fixture\ndef pg(mocker):\n    return mocker.patch('psycopg.connect')\n", True),
    "session-named fixture": ("@pytest.fixture\ndef session():\n    return MagicMock()\n", True),
    "pytest-mock patch.object": (
        "import neo4j\n\n@pytest.fixture\ndef graph(mocker):\n"
        "    return mocker.patch.object(neo4j.GraphDatabase, 'driver')\n",
        True,
    ),
    "pytest-mock with a return value only": (
        "@pytest.fixture\ndef pg(mocker):\n    return mocker.patch('psycopg.connect', return_value=None)\n",
        True,
    ),
    "scoped pytest-mock fixture": (
        "@pytest.fixture(scope='module')\ndef neo4j_driver(module_mocker):\n    return module_mocker.AsyncMock()\n",
        True,
    ),
    "MockerFixture-typed helper": (
        "def build(m: 'MockerFixture'):\n    return m.AsyncMock()\n\n"
        "@pytest.fixture\ndef neo4j_session(mocker):\n    return build(mocker)\n",
        True,
    ),
    "pool-named fixture with a mock prefix": ("@pytest.fixture\ndef mock_pool(mocker):\n    return mocker.Mock()\n", True),
    "connection-named fixture": ("@pytest.fixture\ndef _connection():\n    return mock.AsyncMock()\n", True),
    "pytest-mock specced constructor": (
        "@pytest.fixture\ndef neo4j_driver(mocker):\n    return mocker.MagicMock(spec=Driver)\n",
        False,
    ),
    "pytest-mock autospec patch": (
        "@pytest.fixture\ndef pg(mocker):\n    return mocker.patch('psycopg.connect', autospec=True)\n",
        False,
    ),
    "pytest-mock autospec constructor": (
        "@pytest.fixture\ndef neo4j_driver(mocker):\n    return mocker.create_autospec(Driver, instance=True)\n",
        False,
    ),
    "pytest-mock outside a database fixture": ("@pytest.fixture\ndef http_client(mocker):\n    return mocker.MagicMock()\n", False),
    "qualified session name": ("@pytest.fixture\ndef http_session():\n    return MagicMock()\n", False),
    "qualified connection name": ("@pytest.fixture\ndef amqp_connection():\n    return MagicMock()\n", False),
    "connection named for another transport": (
        "@pytest.fixture\ndef mock_connection():\n    \"\"\"A RabbitMQ blocking connection.\"\"\"\n    return MagicMock()\n",
        False,
    ),
    "specced session": ("@pytest.fixture\ndef session():\n    return MagicMock(spec=Session)\n", False),
}


def probe(source: str) -> subprocess.CompletedProcess[str]:
    with tempfile.TemporaryDirectory() as directory:
        tests = Path(directory) / "tests"
        tests.mkdir()
        (tests / "conftest.py").write_text(HEADER + MOCK_IMPORT + "\n" + source, encoding="utf-8")
        return subprocess.run(
            ["python3", str(VALIDATOR), directory, "tests"],
            check=False,
            capture_output=True,
            text=True,
        )


for label, (source, must_fail) in PROBES.items():
    outcome = probe(source)
    if must_fail:
        assert outcome.returncode == 1, f"{label}: expected rejection\n{outcome.stdout}{outcome.stderr}"
        assert "tests/conftest.py:" in outcome.stderr, label
    else:
        assert outcome.returncode == 0, f"{label}: expected acceptance\n{outcome.stderr}"

helper_probe = probe(PROBES["same-file helper"][0])
assert "through helper 'build'" in helper_probe.stderr
assert "patch without autospec or spec" in probe(PROBES["unspecced patch"][0]).stderr
mocker_probe = probe(PROBES["pytest-mock constructor"][0])
assert "unspecced MagicMock in database-boundary fixture 'neo4j_driver'" in mocker_probe.stderr, mocker_probe.stderr
assert "patch without autospec or spec in database-boundary fixture 'pg'" in probe(PROBES["pytest-mock patch"][0]).stderr

print("Validated database-fixture checker contract fixtures.")
