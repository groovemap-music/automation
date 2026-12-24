#!/usr/bin/env python3
"""Read truthful checked-out Git and GitHub event metadata for explicit CLI options."""
import os
from pathlib import Path
import re
import subprocess


def commit_to_report(env, cwd):
    """The commit Codecov should attach coverage to.

    A pull_request checkout is a temporary merge commit the pull request never shows, so report
    the pull request's head commit, after proving it is a parent of the checked-out merge commit.
    Every other event reports the checked-out HEAD.
    """
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=cwd, text=True).strip()
    if not re.fullmatch(r"[0-9a-f]{40}", head):
        raise ValueError("invalid actual checkout SHA")
    if env.get("GITHUB_EVENT_NAME") != "pull_request":
        return head
    pr_head = env.get("CODECOV_EVENT_HEAD_SHA", "")
    if not re.fullmatch(r"[0-9a-f]{40}", pr_head):
        raise ValueError("::error::pull_request event is missing a valid head SHA")
    parents = subprocess.check_output(["git", "rev-parse", "HEAD^@"], cwd=cwd, text=True).split()
    if pr_head not in parents:
        raise ValueError(f"::error::pull request head {pr_head} is not a parent of the checked-out merge commit {head}")
    return pr_head


def fork_qualified_branch(env, branch, slug):
    """Codecov's tokenless-upload convention names a fork's branch owner:branch.

    A pull request whose head repository differs from the base repository comes from a fork, and
    its branch name alone would collide with a same-named branch of the base repository.
    """
    head_repo = env.get("CODECOV_EVENT_HEAD_REPO", "")
    if env.get("GITHUB_EVENT_NAME") != "pull_request" or not head_repo or head_repo == slug:
        return branch
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", head_repo):
        raise ValueError("invalid pull request head repository metadata")
    return f"{head_repo.split('/')[0]}:{branch}"


def metadata(env, cwd):
    sha = commit_to_report(env, cwd)
    branch = env.get("GITHUB_HEAD_REF") or env["GITHUB_REF_NAME"]
    if any(c in branch for c in "\r\n"):
        raise ValueError("invalid branch metadata")
    subprocess.run(["git", "check-ref-format", "--branch", branch], cwd=cwd, check=True, stdout=subprocess.DEVNULL)
    slug = env["GITHUB_REPOSITORY"]
    if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", slug):
        raise ValueError("invalid repository metadata")
    branch = fork_qualified_branch(env, branch, slug)
    run = env["GITHUB_RUN_ID"]
    pr = env.get("CODECOV_EVENT_PR", "")
    if not run.isdecimal() or (pr and not pr.isdecimal()):
        raise ValueError("invalid run or PR metadata")
    if env["GITHUB_SERVER_URL"] != "https://github.com":
        raise ValueError("supported public GitHub server required")
    return {"sha": sha, "branch": branch, "slug": slug, "git-service": "github",
            "build": run, "build-url": f"https://github.com/{slug}/actions/runs/{run}", "pr": pr}


if __name__ == "__main__":
    try:
        values = metadata(os.environ, Path.cwd())
    except ValueError as error:
        raise SystemExit(str(error) if str(error).startswith("::error::") else f"::error::{error}")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as output:
        for key, value in values.items():
            output.write(f"{key}={value}\n")
