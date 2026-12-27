#!/usr/bin/env python3
"""Behavior contract for how the reusable workflows download their pinned helper files.

Each `curl` in the reusable workflows must ride out a short GitHub outage: retry transient failures
(429, 5xx, timeouts, refused connections) with growing waits for about two minutes, while a 404 still
fails at once. These tests run the real command lines from the workflow against a local server; only
the pinned HTTPS URL is swapped for the local one, and `--proto` is relaxed because the server is
plain HTTP. The checksum check that follows each download is not touched here.
"""

from __future__ import annotations

import re
import shlex
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github/workflows/reusable-ci.yml"
CURL_LINES = [line.strip() for line in WORKFLOW.read_text().splitlines() if line.strip().startswith("curl ")]


def local_command(line, url, out, retries=None):
    argv = shlex.split(line.replace("${root}", "ROOT"))
    url_index = next(i for i, a in enumerate(argv) if a.startswith("https://"))
    argv[url_index] = url
    argv[argv.index("-o") + 1] = str(out)
    for flag in ("--proto", "--proto-redir"):
        argv[argv.index(flag) + 1] = "=http"
    if retries is not None:
        argv[argv.index("--retry") + 1] = str(retries)
    return argv


class Server:
    def __init__(self, failures, status=503):
        outer = self
        self.hits = 0

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.hits += 1
                if outer.hits <= failures:
                    self.send_response(status)
                    self.end_headers()
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"helper\n")

            def log_message(self, *args):
                pass

        self.httpd = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_port}/helper"

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()


class DownloadRetryTest(unittest.TestCase):
    def test_every_download_is_covered(self):
        self.assertEqual(len(CURL_LINES), 8)
        for line in CURL_LINES:
            self.assertIn("--fail", line)
            self.assertRegex(line, r"--retry 7 --retry-connrefused --retry-max-time 150\b")
            self.assertNotRegex(line, r"--retry-all-errors")
            self.assertIn("raw.githubusercontent.com", line)

    def run_curl(self, server, retries=None):
        with tempfile.TemporaryDirectory() as temp:
            out = Path(temp) / "helper"
            result = subprocess.run(local_command(CURL_LINES[0], server.url, out, retries), capture_output=True, text=True, timeout=120)
            return result, (out.read_bytes() if out.exists() else None)

    def test_outage_then_success(self):
        for status, failures in ((503, 3), (429, 2)):
            with self.subTest(status=status), Server(failures, status) as server:
                result, out = self.run_curl(server)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(out, b"helper\n")
                self.assertEqual(server.hits, failures + 1)

    def test_permanent_outage_fails_after_retrying(self):
        with Server(10**6) as server:
            result, out = self.run_curl(server, retries=2)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(server.hits, 3)
            self.assertNotEqual(out, b"helper\n")

    def test_missing_file_fails_at_once(self):
        with Server(10**6, 404) as server:
            result, _ = self.run_curl(server)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(server.hits, 1)

    def test_refused_connection_is_retried_then_fails(self):
        with Server(0) as server:
            url = server.url
        with tempfile.TemporaryDirectory() as temp:
            result = subprocess.run(local_command(CURL_LINES[0], url, Path(temp) / "h", 1), capture_output=True, text=True, timeout=60)
        self.assertNotEqual(result.returncode, 0)

    def test_total_wait_is_about_two_minutes(self):
        line = CURL_LINES[0]
        retries = int(re.search(r"--retry (\d+)", line).group(1))
        waits = sum(2**i for i in range(retries))  # curl doubles the wait from one second
        self.assertTrue(100 <= waits <= int(re.search(r"--retry-max-time (\d+)", line).group(1)), waits)


if __name__ == "__main__":
    unittest.main()
