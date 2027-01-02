import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  parseJustfileRecipes,
  parseWorkflowDefinition,
  renderCiContract,
  renderReleaseContract,
  validateDependabotActionDirectories,
  validateDependabotLabels,
  validateWorkflowSource,
} from "./workflow-contract.mjs";
import {
  docsIndexIssues,
  documentedCallerIssues,
  documentedPinIssues,
  interfaceTableIssues,
  minimalCallerIssues,
} from "./interface-docs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MIT_SHA256 = "38b811191c91cc9577669a398064070bfed40c462bd084b789de409144f1b129";
const ALLOWED_EXTERNAL_HOSTS = new Set(["github.com", "groovemap.music"]);
const ACTIONS_ALLOWLIST_PATH = "policy/actions-allowlist.json";
// GitHub counts an action as GitHub-owned when it lives under one of these two owners.
const GITHUB_OWNED_OWNERS = new Set(["actions", "github"]);
const REQUIRED_FILES = [
  ".github/CODEOWNERS",
  ".github/actions/validate-database-fixtures/action.yml",
  ".github/actions/validate-database-fixtures/validate.py",
  ".github/actions/validate-python-policy/action.yml",
  ".github/actions/validate-python-policy/validate.py",
  ".github/dependabot.yml",
  ".github/workflows/ci.yml",
  ".github/workflows/reusable-ci.yml",
  ".github/workflows/reusable-release.yml",
  ".gitignore",
  ".mise.toml",
  ".publication-hygiene-allowlist",
  "AGENTS.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "Justfile",
  "LICENSE",
  "NOTICE",
  "README.md",
  "SECURITY.md",
  "docs/README.md",
  "docs/architecture.md",
  "docs/governance.md",
  "docs/interfaces.md",
  "docs/justfile-contract.md",
  "docs/readiness.md",
  "docs/signed-codecov-cli.md",
  "docs/validation.md",
  "fixtures/contracts/container-ci.json",
  "fixtures/contracts/container-ci-arm64.json",
  "fixtures/contracts/container-release.json",
  "fixtures/contracts/container-release-arm64.json",
  "fixtures/contracts/browser-ci.json",
  "fixtures/contracts/browser-e2e-matrix-ci.json",
  "fixtures/contracts/node-ci.json",
  "fixtures/contracts/python-ci.json",
  "fixtures/contracts/rust-ci.json",
  "fixtures/database-fixtures/invalid/tests/conftest.py",
  "fixtures/database-fixtures/valid/tests/conftest.py",
  "policy/actions-allowlist.json",
  "scripts/publication-hygiene.py",
  "scripts/bump-keeping-release-notes.test.py",
  "scripts/bump_keeping_release_notes.py",
  "scripts/caller-permissions.py",
  "scripts/caller-permissions.test.py",
  "scripts/changelog.py",
  "scripts/guide-callers.py",
  "scripts/guide-callers.test.py",
  "scripts/changelog.test.py",
  ".changelog-start",
  "scripts/interface-docs.mjs",
  "scripts/publication-hygiene.test.py",
  "scripts/shared-scripts.test.py",
  "scripts/validate-database-fixtures.test.py",
  "scripts/validate-python-policy.test.py",
  "scripts/validate.mjs",
  "scripts/validate.test.mjs",
  "scripts/workflow-contract.mjs",
];
const HYGIENE_STEP = "Reject committed bytecode and local home paths";
const PERMISSIONS_STEP = "Check caller permissions against the pinned workflows";
const RUST_COMPILER_CACHE_MODES = ["auto", "on", "off"];
const RUST_COMPILER_CACHE_CONDITION =
  "(inputs.language == 'rust' && inputs.rust-compiler-cache != 'off')"
  + " || (inputs.language == 'mixed' && inputs.rust-compiler-cache == 'on')";
const MANIFEST_ECOSYSTEMS = [
  ["package.json", "npm"],
  ["pyproject.toml", "uv"],
  ["uv.lock", "uv"],
  ["Cargo.toml", "cargo"],
  ["Dockerfile", "docker"],
];
const EXPOSURE_PATTERNS = [
  ["host-local-path", /(?:\/Users\/|\/var\/folders\/|[A-Z]:\\Users\\)/],
  ["private-ip-url", /https?:\/\/(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/],
  ["private-hostname", /https?:\/\/[^\s)>]*(?:\.internal|\.corp|\.lan|\.local)(?::\d+)?/i],
  ["private-key", new RegExp(["-----BEGIN", "(?:[A-Z ]+ )?PRIVATE", "KEY-----"].join(" "))],
  ["github-token", /\b(?:ghp|github_pat)_[A-Za-z0-9_]{12,}\b/],
  ["credential-assignment", /\b(?:password|secret|token|api[_-]?key)\s*[:=]\s*["'][^"']{8,}["']/i],
  ["customer-record", /\bcustomer[_ -]?id\s*[:=]\s*[A-Za-z0-9-]+/i],
  ["incident-record", /\b(?:INC|SEV|CASE)-\d{3,}\b/i],
  ["private-runbook-path", /\brunbooks?\//i],
  ["private-planning-path", /(?:\.planning\/|docs\/superpowers\/)/i],
];

const SKIPPED_DIRECTORIES = new Set([".git", ".build", "node_modules"]);

function isSkippedRelativePath(relativePath) {
  return relativePath.split("/").some((segment) => SKIPPED_DIRECTORIES.has(segment));
}

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

// Match Git's tracked and unignored file boundary; use the same skip list without Git.
function listGitFiles(root) {
  const output = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return output
    .split("\0")
    .filter(Boolean)
    .filter((relativePath) => !isSkippedRelativePath(relativePath))
    .map((relativePath) => resolve(root, relativePath))
    .filter((path) => {
      try {
        return lstatSync(path).isFile();
      } catch {
        return false;
      }
    });
}

function enumerateFiles(root) {
  try {
    return listGitFiles(root);
  } catch {
    return walk(root);
  }
}

export function extractLinks(markdown) {
  return [...markdown.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)].map((match) => match[1]);
}

export function findExposureIssues(content) {
  return EXPOSURE_PATTERNS.filter(([, pattern]) => pattern.test(content)).map(([name]) => name);
}

export function validateActionReference(reference) {
  if (reference.startsWith("./")) return null;
  if (/^docker:\/\/[^@\s]+@sha256:[a-f0-9]{64}$/.test(reference)) return null;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[a-f0-9]{40}$/.test(reference)) return null;
  return `action reference must use a local path or immutable digest: ${reference}`;
}

// The single `uses:` line matcher every action policy check reads its reference from.
export function parseActionUses(line) {
  const match = line.match(/^\s*(?:-\s*)?uses:\s*([^\s#]+)(.*)$/);
  if (!match) return null;
  const [, reference, remainder] = match;
  return { reference, remainder };
}

export function validateActionPin(line) {
  const parsed = parseActionUses(line);
  if (!parsed) return null;
  const { reference, remainder } = parsed;
  const referenceIssue = validateActionReference(reference);
  if (referenceIssue) return referenceIssue;
  if (reference.startsWith("./")) return null;
  if (!/^\s+#\s*v[0-9]+(?:\.[0-9]+)*(?:[-+][0-9A-Za-z.]+)?\s*$/.test(remainder)) {
    return `pinned action must record its released version in a trailing comment: ${reference}`;
  }
  return null;
}

// Split `owner/repo[/path]@ref` the way GitHub does: the ref is whatever follows the final `@`.
function splitActionReference(value) {
  const separator = value.lastIndexOf("@");
  if (separator < 0) return { name: value, ref: "" };
  return { name: value.slice(0, separator), ref: value.slice(separator + 1) };
}

function globToRegExp(pattern, wildcard) {
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(wildcard);
  return new RegExp(`^${source}$`);
}

// GitHub allowlist semantics: `*` never crosses a path separator in the owner/repo/path half, so
// `owner/repo@*` admits any ref of that repository without admitting its sub-path workflows, while
// `owner/repo/path@*` and an exact `owner/repo@<sha>` admit exactly what they spell.
export function matchesActionPattern(reference, pattern) {
  const target = splitActionReference(reference);
  const allowed = splitActionReference(pattern);
  return globToRegExp(allowed.name, "[^/]*").test(target.name)
    && globToRegExp(allowed.ref || "*", ".*").test(target.ref);
}

export function allowlistSnapshotIssues(snapshot) {
  const issues = [];
  for (const field of ["github_owned_allowed", "verified_allowed"]) {
    if (typeof snapshot?.[field] !== "boolean") issues.push(`${field} must be a boolean`);
  }
  const patterns = snapshot?.patterns_allowed;
  if (!Array.isArray(patterns) || patterns.some((pattern) => typeof pattern !== "string" || pattern === "")) {
    issues.push("patterns_allowed must be an array of nonempty strings");
  }
  return issues;
}

// Pure policy decision against the recorded organization snapshot; it makes no network call.
// `verified_allowed` is recorded but never grants a reference, because creator verification cannot
// be established offline — a verified creator's action still needs its own recorded pattern.
export function validateActionAllowlist(reference, snapshot) {
  if (reference.startsWith("./")) return null;
  if (reference.startsWith("docker://")) return null;
  const { name } = splitActionReference(reference);
  if (snapshot?.github_owned_allowed && GITHUB_OWNED_OWNERS.has(name.split("/")[0])) return null;
  const patterns = Array.isArray(snapshot?.patterns_allowed) ? snapshot.patterns_allowed : [];
  if (patterns.some((pattern) => matchesActionPattern(reference, pattern))) return null;
  return `action is not in the organization Actions allowlist: ${reference}`;
}

export function validateActionAllowlistLine(line, snapshot) {
  const parsed = parseActionUses(line);
  return parsed ? validateActionAllowlist(parsed.reference, snapshot) : null;
}

// Dependabot moves every use of one action repository to one revision in one pull request, so a
// repository pinned at two revisions means some file is outside Dependabot's reach (as composite
// actions were while it only scanned `directory: /`) or a pin was hand-edited. Sub-path actions of
// one repository (`github/codeql-action/init`, `.../analyze`) share its revision. `sources` is an
// iterable of `[displayPath, content]`.
export function actionPinDriftIssues(sources) {
  const pins = new Map();
  for (const [path, content] of sources) {
    for (const [index, line] of content.split("\n").entries()) {
      const parsed = parseActionUses(line);
      if (!parsed || parsed.reference.startsWith("./") || parsed.reference.startsWith("docker://")) continue;
      const { name, ref } = splitActionReference(parsed.reference);
      const repository = name.split("/").slice(0, 2).join("/");
      const version = parsed.remainder.match(/#\s*(\S+)/)?.[1];
      const location = `${path}:${index + 1}`;
      if (!pins.has(repository)) pins.set(repository, new Map());
      const revisions = pins.get(repository);
      if (!revisions.has(ref)) revisions.set(ref, { version, locations: [] });
      revisions.get(ref).locations.push(location);
    }
  }
  const issues = [];
  for (const [repository, revisions] of [...pins].sort(([a], [b]) => a.localeCompare(b))) {
    if (revisions.size < 2) continue;
    const listed = [...revisions].map(([ref, { version, locations }]) => `${ref}${version ? ` (${version})` : ""} at ${locations.join(", ")}`);
    issues.push(`${repository} is pinned at ${revisions.size} revisions; pin every use to one: ${listed.join("; ")}`);
  }
  return issues;
}

function dependabotDirectoryMatches(pattern, directory) {
  const normalize = (value) => (value.length > 1 ? value.replace(/\/+$/, "") : value);
  const source = normalize(pattern)
    .split(/(\*\*|\*)/)
    .map((part) => (part === "**" ? ".*" : part === "*" ? "[^/]*" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  return new RegExp(`^${source}$`).test(normalize(directory));
}

// The directories each `github-actions` update entry scans: a `directory:` value, an inline
// `directories: [...]` list, or a block `directories:` list.
export function dependabotActionsDirectories(content) {
  const unquote = (value) => value.trim().replace(/^['"]|['"]$/g, "");
  const starts = [...content.matchAll(/^  - package-ecosystem:\s*([^\s#]+)/gm)];
  const directories = [];
  for (const [index, start] of starts.entries()) {
    if (unquote(start[1]) !== "github-actions") continue;
    const block = content.slice(start.index, starts[index + 1]?.index ?? content.length);
    for (const match of block.matchAll(/^    directory:\s*([^\s#]+)/gm)) directories.push(unquote(match[1]));
    for (const match of block.matchAll(/^    directories:\s*\[([^\]]*)\]/gm)) {
      directories.push(...match[1].split(",").map(unquote).filter(Boolean));
    }
    for (const match of block.matchAll(/^    directories:\s*(?:#.*)?\n((?:      - [^\n]*\n?)+)/gm)) {
      directories.push(...[...match[1].matchAll(/^      - ([^\s#]+)/gm)].map((item) => unquote(item[1])));
    }
  }
  return directories;
}

// Dependabot's `directory: /` reads `.github/workflows` and a root `action.yml` only, so every
// composite action directory must be listed (or globbed) under a `github-actions` entry, or its
// pins never get an update pull request.
export function dependabotActionCoverageIssues(content, actionDirectories) {
  const covered = dependabotActionsDirectories(content);
  return ["/", ...actionDirectories]
    .filter((directory) => !covered.some((pattern) => dependabotDirectoryMatches(pattern, directory)))
    .map((directory) => `Dependabot github-actions updates do not cover ${directory}; list it (or /.github/actions/*) under directories`);
}

export function readActionsAllowlist(root = ROOT) {
  return JSON.parse(readFileSync(resolve(root, ACTIONS_ALLOWLIST_PATH), "utf8"));
}

function requireMarkers(errors, path, content, markers) {
  for (const marker of markers) {
    if (!content.includes(marker)) errors.push(`${path}: required contract marker is missing: ${marker}`);
  }
}

function stepBlock(content, name) {
  const marker = `      - name: ${name}`;
  const start = content.indexOf(marker);
  if (start < 0) return "";
  const next = content.indexOf("\n      - name: ", start + marker.length);
  return content.slice(start, next < 0 ? content.length : next);
}

function jobBlock(content, id) {
  const start = content.search(new RegExp(`^  ${id}:\\s*$`, "m"));
  if (start < 0) return "";
  const rest = content.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return content.slice(start, next < 0 ? content.length : start + 1 + next);
}

// Compare the parsed condition, so appending `&& false` to a required condition is a drift too.
function requireStepCondition(errors, path, content, name, condition, jobId = "validate") {
  const job = parseWorkflowDefinition(content).jobs.find((candidate) => candidate.id === jobId);
  const step = job?.steps.find((candidate) => candidate.name === name);
  if (step?.condition !== condition) errors.push(`${path}: ${name} must run with exactly ${condition}`);
}

// A caller-configured gate runs the caller's command verbatim, unconditionally, under the fail-fast
// `bash` shell (`-eo pipefail`). Anything else lets an edit switch the gate off while it reads green.
const INPUT_GATE_STEPS = {
  "reusable-ci.yml": {
    validate: [
      ["Install locked dependencies", "setup-command"],
      ["Run format, lint, type, test, and contract checks", "check-command"],
      ["Generate coverage evidence", "coverage-command"],
      ["Run dependency audit", "audit-command"],
      ["Validate locked dependency licenses", "license-command"],
      ["Scan repository and history for secrets", "secret-scan-command"],
      ["Build package or application artifact", "package-command"],
      ["Install and smoke-test built artifact", "install-command"],
    ],
    "browser-e2e": [
      ["Install locked dependencies", "setup-command"],
      ["Run browser end-to-end tests", "e2e-command"],
    ],
    "image-arm64": [
      ["Install locked dependencies", "setup-command"],
      ["Build and inspect local container", "image-command"],
    ],
  },
  "reusable-release.yml": {
    build: [
      ["Install locked dependencies", "setup-command"],
      ["Validate tagged source", "check-command"],
      ["Generate release artifacts from locked dependencies", "release-command"],
    ],
    image: [["Install locked dependencies", "setup-command"]],
  },
};

// Guard and evidence steps that must run for every caller. Behavior tests run their programs.
const UNCONDITIONAL_STEPS = {
  "reusable-ci.yml": {
    validate: [
      "Check out repository",
      "Set up pinned repository tools",
      "Validate interface and fail closed",
      "Validate extra test-artifact paths",
      "Verify Beadhive-compatible command interface",
      "Require the fleet uv version",
      HYGIENE_STEP,
      PERMISSIONS_STEP,
    ],
    "browser-e2e": ["Resolve browser project evidence", "Check out repository", "Set up pinned repository tools"],
    "browser-codecov": ["Restore workspace-relative coverage evidence", "Prepare publisher-verified Codecov CLI"],
    "image-arm64": ["Verify native arm64 runner", "Check out repository", "Set up pinned repository tools"],
    result: ["Enforce complete validation result"],
  },
  "reusable-release.yml": {
    identity: ["Enforce version-tag trigger and repository identity", "Require workspace-relative release paths"],
    build: [
      "Check out tagged source",
      "Require the tagged commit to be on the default branch",
      "Set up pinned repository tools",
      "Verify checksums, notices, SBOM, and artifact set",
      "Mark the release handoff root",
      "Hand off unattested release files",
    ],
    publish: [
      "Download unattested release files",
      "Verify the release handoff",
      "Verify checksums, notices, SBOM, and artifact set",
      "Record the attested file set digest",
      "Attest release artifacts",
      "Retain repository-named release artifact",
    ],
    // The job itself is opt-in and tag-gated; once it runs, every guard before the upload must run too.
    "github-release": [
      "Download unattested release files",
      "Verify the release handoff",
      "Re-verify checksums, notices, SBOM, and artifact set",
      "Bind the files to what publish attested",
      "Collect the verified release files",
      "Create the GitHub Release if missing and upload the verified files",
    ],
    "publish-image": [
      "Download the unpublished image",
      "Set up Docker Buildx",
      "Verify image layout",
      "Log in to GHCR",
      "Generate version-only image metadata",
      "Publish and verify versioned image",
      "Attest published image",
    ],
    image: [
      "Verify native image runner",
      "Check out tagged source",
      "Set up pinned repository tools",
      "Build platform image as an OCI layout",
      "Verify image layout",
      "Hand off the unpublished platform image",
    ],
    "image-index": [
      "Download the unpublished linux/amd64 image",
      "Download the unpublished linux/arm64 image",
      "Verify linux/amd64 image layout",
      "Verify linux/arm64 image layout",
      "Create and verify multi-platform image index",
      "Attest linux/amd64 image manifest",
      "Attest linux/arm64 image manifest",
      "Attest published image index",
    ],
  },
};

// Every job's exact condition and dependencies. `result` must run after any failure, or a failed
// `validate` leaves the required check skipped, which branch protection reads as passing.
const JOB_SHAPES = {
  "reusable-ci.yml": {
    validate: { condition: "", needs: "" },
    "browser-e2e": { condition: "inputs.e2e-matrix && inputs.browser-coverage-mapping != ''", needs: "" },
    "browser-codecov": {
      condition: "always() && inputs.upload-codecov && inputs.browser-coverage-mapping != ''"
        + " && needs.validate.outputs.browser-mapping-valid == 'true'",
      needs: "[validate, browser-e2e]",
    },
    "image-arm64": {
      condition: "inputs.platforms == 'linux/amd64,linux/arm64' && inputs.image-command != ''",
      needs: "",
    },
    result: { condition: "always()", needs: "[validate, browser-e2e, browser-codecov, image-arm64]" },
  },
  "reusable-release.yml": {
    identity: { condition: "", needs: "" },
    build: { condition: "", needs: "identity" },
    publish: { condition: "", needs: "[identity, build]" },
    "github-release": {
      condition: "inputs.publish-github-release && startsWith(github.ref, 'refs/tags/')",
      needs: "[identity, publish]",
    },
    "publish-image": { condition: "inputs.publish-image && inputs.platforms == 'linux/amd64'", needs: "[identity, publish]" },
    image: { condition: "inputs.publish-image && inputs.platforms != 'linux/amd64'", needs: "[identity, build]" },
    "image-index": { condition: "inputs.publish-image && inputs.platforms != 'linux/amd64'", needs: "[identity, publish, image]" },
  },
};

const CODECOV_UPLOAD_STEPS = [["validate", "Upload coverage to Codecov"], ["browser-codecov", "Upload browser coverage to Codecov"]];
// A fork pull request has no CODECOV_TOKEN, so an upload there may not fail the check; every other run
// must. Only these exact expressions are accepted, so the opt-out cannot widen past forks.
const CODECOV_FAIL_CI = {
  validate: "${{ steps.interface.outputs.fork-pull-request != 'true' }}",
  "browser-codecov": "${{ needs.validate.outputs.fork-pull-request != 'true' }}",
};

// The one command allowed to swallow its failure: best-effort credential cleanup, which runs after
// the gates have already reported and has nothing to remove when the token was never minted.
const CLEANUP_STEP = "Remove private Git credentials";
const CLEANUP_RUN = 'if git config --global --get-regexp insteadof >/dev/null; then git config --global --remove-section "url.https://x-access-token:${APP_TOKEN}@github.com/groovemap-music/python-libraries"; fi';
const SWALLOWED_FAILURE = /\|\|\s*(?:true|:|exit\s+0)(?=[\s;)]|$)|\bset\s+\+e\b/;
// zizmor findings this repository accepts by design, each as a comment line directly above the
// line it covers. Any other suppression is drift.
const ZIZMOR_SUPPRESSIONS = [
  // The reusable interface runs caller-owned commands; callers pass code, not event data.
  ["template-injection", /^        run: \$\{\{ inputs\.[a-z0-9-]+-command \}\}$/],
  // The opt-in BuildKit cache mounts exist to restore this cache in the tag-only release.
  ["cache-poisoning", /^        uses: actions\/cache@[0-9a-f]{40} # v[0-9.]+$/],
];

function isDeclaredZizmorSuppression(line, next = "") {
  const rule = line.match(/^        # zizmor: ignore\[([a-z-]+)\] \S/)?.[1];
  return ZIZMOR_SUPPRESSIONS.some(([name, covered]) => name === rule && covered.test(next));
}

// Whether line `index` is the `run:` line of the declared credential-cleanup step.
function isDeclaredCleanup(lines, index) {
  let start = index;
  while (start >= 0 && !/^      - name: /.test(lines[start])) start -= 1;
  if (start < 0) return false;
  let end = index + 1;
  while (end < lines.length && !/^      - name: /.test(lines[end]) && !/^  \S/.test(lines[end])) end += 1;
  const [step] = parseWorkflowDefinition(`jobs:\n  step:\n    steps:\n${lines.slice(start, end).join("\n")}\n`).jobs[0].steps;
  return step.name === CLEANUP_STEP
    && step.condition === "always() && inputs.requires-private-library"
    && step.run === CLEANUP_RUN
    && lines[index] === `        run: ${CLEANUP_RUN}`;
}

// File-wide: no step or job may continue past a failure, and no command may swallow one.
export function failureSwallowingIssues(path, content) {
  const issues = [];
  const lines = content.split("\n");
  for (const [index, line] of lines.entries()) {
    if (/^\s*(?:-\s*)?continue-on-error:/.test(line)) {
      issues.push(`${path}:${index + 1}: continue-on-error is prohibited; a failed gate must fail its job`);
    }
    if (SWALLOWED_FAILURE.test(line) && !isDeclaredCleanup(lines, index)) {
      issues.push(`${path}:${index + 1}: a gate must not swallow a failure: ${line.trim()}`);
    }
    if (line.includes("zizmor: ignore") && !isDeclaredZizmorSuppression(line, lines[index + 1])) {
      issues.push(`${path}:${index + 1}: undeclared zizmor suppression: ${line.trim()}`);
    }
  }
  return issues;
}

// Parsed-step structure of the shipped gates, independent of any marker text.
export function gateStructureIssues(path, content) {
  const name = path.split("/").at(-1);
  const issues = [];
  const jobs = new Map(parseWorkflowDefinition(content).jobs.map((job) => [job.id, job]));
  for (const [id, shape] of Object.entries(JOB_SHAPES[name] ?? {})) {
    const job = jobs.get(id);
    if (!job) {
      issues.push(`${path}: required job is missing: ${id}`);
      continue;
    }
    if (job.condition !== shape.condition) {
      issues.push(`${path}: job ${id} must run with exactly ${shape.condition ? `if: ${shape.condition}` : "no condition"}`);
    }
    if (job.needs !== shape.needs) issues.push(`${path}: job ${id} must need exactly ${shape.needs || "nothing"}`);
    if (job.continueOnError) issues.push(`${path}: job ${id} must not continue on error`);
  }
  const step = (jobId, stepName) => jobs.get(jobId)?.steps.find((candidate) => candidate.name === stepName);
  for (const [jobId, gates] of Object.entries(INPUT_GATE_STEPS[name] ?? {})) {
    for (const [stepName, input] of gates) {
      const gate = step(jobId, stepName);
      if (!gate) {
        issues.push(`${path}: ${jobId} is missing the required gate step: ${stepName}`);
        continue;
      }
      if (gate.run !== `\${{ inputs.${input} }}`) {
        issues.push(`${path}: ${jobId} ${stepName} must run exactly \${{ inputs.${input} }}`);
      }
      if (gate.shell !== "bash") issues.push(`${path}: ${jobId} ${stepName} must use shell: bash`);
      if (gate.condition) issues.push(`${path}: ${jobId} ${stepName} must run without a condition`);
      if (gate.continueOnError) issues.push(`${path}: ${jobId} ${stepName} must not continue on error`);
    }
  }
  for (const [jobId, names] of Object.entries(UNCONDITIONAL_STEPS[name] ?? {})) {
    for (const stepName of names) {
      const guard = step(jobId, stepName);
      if (!guard) issues.push(`${path}: ${jobId} is missing the required step: ${stepName}`);
      else if (guard.condition) issues.push(`${path}: ${jobId} ${stepName} must run without a condition`);
    }
  }
  if (name === "reusable-ci.yml") {
    for (const [jobId, stepName] of CODECOV_UPLOAD_STEPS) {
      const failCi = step(jobId, stepName)?.with.fail_ci_if_error;
      if (failCi !== true && failCi !== CODECOV_FAIL_CI[jobId]) {
        issues.push(`${path}: ${jobId} ${stepName} must set fail_ci_if_error: true (or, for forks only, ${CODECOV_FAIL_CI[jobId]})`);
      }
    }
  }
  return issues;
}

function requireStepMarkers(errors, path, content, name, markers) {
  const block = stepBlock(content, name);
  for (const marker of markers) {
    if (!block.includes(marker)) errors.push(`${path}: ${name} must contain ${marker}`);
  }
}

const VALIDATE_E2E_STEPS = [
  ["Install browser dependencies", "inputs.e2e-command != '' && inputs.e2e-setup-command != '' && !inputs.e2e-matrix"],
  ["Instrument browser JavaScript", "inputs.e2e-command != '' && inputs.e2e-instrument-command != '' && !inputs.e2e-matrix"],
  ["Run browser end-to-end tests", "inputs.e2e-command != '' && !inputs.e2e-matrix"],
  ["Run E2E post-processing and teardown", "always() && inputs.e2e-post-command != '' && !inputs.e2e-matrix"],
];
const BROWSER_E2E_STEPS = [
  ["Run E2E post-processing and teardown", "always() && inputs.e2e-post-command != ''"],
  ["Stage workspace-relative coverage evidence", "always() && steps.project-evidence.outcome == 'success'"],
  ["Retain browser project evidence", "always() && steps.stage-coverage.outcome == 'success'"],
  [
    "Require declared coverage reports",
    "always() && steps.e2e-tests.outcome == 'success' && steps.e2e-post.outcome == 'success'",
  ],
];
const BROWSER_CODECOV_DOWNLOADS = [
  ["Download retained coverage evidence", "success() && !inputs.e2e-matrix"],
  ["Download browser project evidence", "success() && inputs.e2e-matrix"],
];
const STAGE_COVERAGE_STEP = "Stage workspace-relative coverage evidence";
const REQUIRE_REPORTS_STEP = "Require declared coverage reports";
// The report check reads these outcomes. A renamed or dropped id reads as never successful, which
// would skip the check without failing anything.
const REPORT_PRODUCER_IDS = [
  ["validate", "Generate coverage evidence", "coverage"],
  ["validate", "Run browser end-to-end tests", "e2e-tests"],
  ["validate", "Run E2E post-processing and teardown", "e2e-post"],
  ["browser-e2e", "Run browser end-to-end tests", "e2e-tests"],
  ["browser-e2e", "Run E2E post-processing and teardown", "e2e-post"],
];

function coverageReportContractIssues(path, content) {
  const errors = [];
  const jobs = parseWorkflowDefinition(content).jobs;
  const job = (jobId) => jobs.find((candidate) => candidate.id === jobId);
  for (const [jobId, stepName, id] of REPORT_PRODUCER_IDS) {
    if (job(jobId)?.steps.find((candidate) => candidate.name === stepName)?.id !== id) {
      errors.push(`${path}: ${jobId} ${stepName} must keep id: ${id}`);
    }
  }
  requireStepCondition(errors, path, content, REQUIRE_REPORTS_STEP, "always() && steps.coverage.outcome == 'success'");
  const validate = stepBlock(jobBlock(content, "validate"), REQUIRE_REPORTS_STEP);
  const matrix = stepBlock(jobBlock(content, "browser-e2e"), REQUIRE_REPORTS_STEP);
  requireMarkers(errors, `${path} validate ${REQUIRE_REPORTS_STEP}`, validate, [
    "REQUIRED_REPORTS: ${{ steps.interface.outputs.codecov-files }}",
    "BROWSER_REPORTS_DUE: ${{ steps.e2e-tests.outcome == 'success' && steps.e2e-post.outcome == 'success' }}",
    "BROWSER_COVERAGE_MAPPING: ${{ inputs.browser-coverage-mapping }}",
  ]);
  requireMarkers(errors, `${path} browser-e2e ${REQUIRE_REPORTS_STEP}`, matrix, [
    "REQUIRED_REPORTS: ${{ matrix.browser.lcov }}",
  ]);
  if (!inlineProgram(validate) || inlineProgram(validate) !== inlineProgram(matrix)) {
    errors.push(`${path}: browser-e2e must require reports with the same program as validate`);
  }
  return errors;
}

// The opt-in linux/arm64 image job repeats validate's setup on a native runner. Its shared steps stay
// identical to validate's, so it never holds more credentials and never builds from other inputs.
const ARM64_SHARED_STEPS = [
  "Check out repository",
  "Set up pinned repository tools",
  "Mint private-library token",
  "Check out pinned private library",
  "Authorize private Git dependencies",
  "Install the Rust compiler cache",
  "Wrap cargo with the Rust compiler cache",
  "Install locked dependencies",
  CLEANUP_STEP,
];

function arm64ImageContractIssues(path, content) {
  const errors = [];
  const jobs = parseWorkflowDefinition(content).jobs;
  const arm64 = jobs.find((job) => job.id === "image-arm64");
  const validate = jobs.find((job) => job.id === "validate");
  if (!arm64 || !validate) return errors;
  requireMarkers(errors, `${path} image-arm64`, arm64.raw, [
    "    runs-on: ${{ inputs.arm64-runner }}\n",
    "RUNNER_ARCHITECTURE: ${{ runner.arch }}",
    '"${RUNNER_ARCHITECTURE}" != "ARM64"',
  ]);
  if (arm64.steps[0]?.name !== "Verify native arm64 runner") {
    errors.push(`${path}: image-arm64 must verify its native runner before any other step`);
  }
  for (const name of ARM64_SHARED_STEPS) {
    const text = (job) => job.steps.find((step) => step.name === name)?.raw.trimEnd();
    if (!text(arm64) || text(arm64) !== text(validate)) {
      errors.push(`${path}: image-arm64 ${name} must be identical to the validate step`);
    }
  }
  if (arm64.permissions !== null) errors.push(`${path}: image-arm64 must keep the workflow's contents: read permissions`);
  if (/qemu|binfmt|docker\/login-action|docker push|--push\b/i.test(arm64.raw)) {
    errors.push(`${path}: image-arm64 must not emulate, log in to a registry, or push`);
  }
  return errors;
}

function requireExactStepConditions(errors, path, block, steps) {
  for (const [name, condition] of steps) {
    if (!stepBlock(block, name).includes(`\n        if: ${condition}\n`)) {
      errors.push(`${path}: ${name} must run with exactly ${condition}`);
    }
  }
}

function inlineProgram(block) {
  return block.match(/          python3 - <<'PY'\n([\s\S]*?)\n          PY/)?.[1] ?? "";
}

// The jobs that run caller commands take their limit from the timeout-minutes input, clamped to
// 1..120 (45 otherwise); the first validate step rejects any other value. Other jobs stay fixed.
const CALLER_TIMEOUT_JOBS = ["validate", "browser-e2e", "image-arm64"];
const CALLER_TIMEOUT_EXPRESSION = "${{ inputs.timeout-minutes >= 1 && inputs.timeout-minutes <= 120 && inputs.timeout-minutes || 45 }}";

// The opt-in e2e-matrix mode moves the E2E lifecycle out of Required validation into one job per
// browser project; the default mode keeps it in validate. Every job's timeout stays explicit.
function e2eMatrixContractIssues(path, content) {
  const errors = [];
  const jobsStart = content.search(/^jobs:\s*$/m);
  const jobIds = jobsStart < 0
    ? []
    : [...content.slice(jobsStart).matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)].map((match) => match[1]);
  for (const id of jobIds) {
    const block = jobBlock(content, id);
    if (CALLER_TIMEOUT_JOBS.includes(id)) {
      if (!block.includes(`\n    timeout-minutes: ${CALLER_TIMEOUT_EXPRESSION}\n`)) {
        errors.push(`${path}: job ${id} must take its timeout from the timeout-minutes input`);
      }
    } else if (!/^    timeout-minutes: [1-9][0-9]*$/m.test(block)) {
      errors.push(`${path}: job ${id} must declare an explicit timeout-minutes`);
    }
  }
  if (!/^      timeout-minutes:\n(?:        .*\n)*?        default: 45\n        type: number$/m.test(content)) {
    errors.push(`${path}: the timeout-minutes input must be a number defaulting to 45`);
  }

  const validate = jobBlock(content, "validate");
  requireExactStepConditions(errors, `${path} validate`, validate, VALIDATE_E2E_STEPS);

  const matrix = jobBlock(content, "browser-e2e");
  if (!matrix) {
    errors.push(`${path}: the e2e-matrix mode needs the browser-e2e job`);
    return errors;
  }
  requireMarkers(errors, `${path} browser-e2e`, matrix, [
    "    if: inputs.e2e-matrix && inputs.browser-coverage-mapping != ''",
    "      fail-fast: false",
    "        browser: ${{ fromJSON(inputs.browser-coverage-mapping) }}",
    "      E2E_PROJECT: ${{ matrix.browser.project }}",
    "BROWSER_LCOV_PATH: ${{ matrix.browser.lcov }}",
    "BROWSER_ARTIFACT_PATHS_JSON: ${{ toJSON(matrix.browser.artifacts) }}",
    "run: ${{ inputs.setup-command }}",
    "run: ${{ inputs.e2e-command }}",
    "name: ${{ github.event.repository.name }}-e2e-${{ matrix.browser.project }}-${{ github.run_id }}",
    "if-no-files-found: error",
  ]);
  if (/^    needs:/m.test(matrix)) errors.push(`${path}: browser-e2e must not wait for another job`);
  if (/^\s+uses:\s+codecov\/codecov-action@/m.test(matrix)) {
    errors.push(`${path}: browser-e2e must leave Codecov upload to the browser-codecov job`);
  }
  requireExactStepConditions(errors, `${path} browser-e2e`, matrix, BROWSER_E2E_STEPS);
  const stagedByValidate = inlineProgram(stepBlock(validate, STAGE_COVERAGE_STEP));
  if (!stagedByValidate || stagedByValidate !== inlineProgram(stepBlock(matrix, STAGE_COVERAGE_STEP))) {
    errors.push(`${path}: browser-e2e must stage evidence with the same program as validate`);
  }

  const upload = jobBlock(content, "browser-codecov");
  requireExactStepConditions(errors, `${path} browser-codecov`, upload, BROWSER_CODECOV_DOWNLOADS);
  requireStepMarkers(errors, `${path} browser-codecov`, upload, "Download browser project evidence", [
    "name: ${{ github.event.repository.name }}-e2e-${{ matrix.upload.project }}-${{ github.run_id }}",
    "path: ${{ runner.temp }}/groovemap-coverage-download",
  ]);
  return errors;
}

// The opt-in GitHub Release attachment: off by default, gated on a tag ref, and the only job that
// holds contents: write. It takes its token from the job's own github.token, never from an input.
export function githubReleaseIssues(path, content) {
  const issues = [];
  const definition = parseWorkflowDefinition(content);
  const input = definition.inputs.get("publish-github-release");
  if (!input || input.type !== "boolean" || input.default !== false || input.required) {
    issues.push(`${path}: publish-github-release must be an optional boolean input defaulting to false`);
  }
  const job = definition.jobs.find((candidate) => candidate.id === "github-release");
  if (!job) return [...issues, `${path}: required job is missing: github-release`];
  if (!job.condition.startsWith("inputs.publish-github-release && startsWith(github.ref, 'refs/tags/')")) {
    issues.push(`${path}: github-release must be gated on publish-github-release and a tag ref`);
  }
  const writes = Object.entries(job.permissions && typeof job.permissions === "object" ? job.permissions : {});
  if (writes.length !== 1 || writes[0][0] !== "contents" || writes[0][1] !== "write") {
    issues.push(`${path}: github-release must hold exactly contents: write`);
  }
  for (const other of definition.jobs.filter((candidate) => candidate.id !== "github-release")) {
    if (other.permissions && typeof other.permissions === "object" && other.permissions.contents === "write") {
      issues.push(`${path}: only github-release may hold contents: write, not ${other.id}`);
    }
  }
  if (/GH_TOKEN:\s*\$\{\{\s*(?:inputs|secrets)\./.test(job.raw)) {
    issues.push(`${path}: github-release must use the job's own github.token, never a token passed in`);
  }
  if (/uses:\s*actions\/checkout@/.test(job.raw)) issues.push(`${path}: github-release must not check out source`);
  // The upload is only as good as the checks before it: the same handoff and checksum programs the
  // attesting publish job runs, and a digest bound to the file set publish recorded.
  const publish = definition.jobs.find((candidate) => candidate.id === "publish");
  const step = (owner, name) => owner?.steps.find((candidate) => candidate.name === name);
  for (const [published, released] of [
    ["Verify the release handoff", "Verify the release handoff"],
    ["Verify checksums, notices, SBOM, and artifact set", "Re-verify checksums, notices, SBOM, and artifact set"],
  ]) {
    const program = step(publish, published)?.run;
    if (!program || step(job, released)?.run !== program) {
      issues.push(`${path}: github-release ${released} must run the same program as publish ${published}`);
    }
  }
  const recorded = step(publish, "Record the attested file set digest");
  const binding = step(job, "Bind the files to what publish attested");
  if (
    recorded?.id !== "fileset"
    || !/^      fileset-digest: \$\{\{ steps\.fileset\.outputs\.digest \}\}$/m.test(publish?.raw ?? "")
    || !binding?.raw.includes("          ATTESTED_DIGEST: ${{ needs.publish.outputs.fileset-digest }}\n")
  ) {
    issues.push(`${path}: github-release must bind its files to the fileset digest the publish job records`);
  }
  return issues;
}

export function workflowContractIssues(path, content) {
  const errors = [];
  if (!content.includes("workflow_call:")) errors.push(`${path}: reusable interface must use workflow_call`);
  if (/^\s*schedule:/m.test(content)) errors.push(`${path}: reusable interfaces must not schedule work`);
  if (content.includes("pull_request_target")) errors.push(`${path}: pull_request_target is prohibited`);
  if (/^\s*if:.*(?:github\.actor|dependabot\[bot\])/im.test(content)) {
    errors.push(`${path}: actor-specific job graphs are prohibited`);
  }
  if (/fallback-command|source-only gate/i.test(content)) errors.push(`${path}: reduced validation fallbacks are prohibited`);
  if (content.includes(".automation/python-libraries")) {
    errors.push(`${path}: python-libraries must use the caller's established root exclusion path`);
  }
  if (content.includes("repository: groovemap-music/python-libraries")) {
    requireMarkers(errors, path, content, [
      "path: python-libraries",
      "GROOVEMAP_RUNTIME_REPO=${GITHUB_WORKSPACE}/python-libraries",
      "GROOVEMAP_LIBRARIES_REPO=${GITHUB_WORKSPACE}/python-libraries",
    ]);
  }

  errors.push(...gateStructureIssues(path, content));
  errors.push(...failureSwallowingIssues(path, content));
  errors.push(...privilegeIssues(path, content, { requireJobPermissions: path.endsWith("reusable-release.yml") }));
  if (path.endsWith("reusable-release.yml")) errors.push(...githubReleaseIssues(path, content));

  if (path.endsWith("reusable-ci.yml")) {
    requireMarkers(errors, path, content, [
      "language:",
      "check-command:",
      "coverage-command:",
      "audit-command:",
      "license-command:",
      "secret-scan-command:",
      "package-command:",
      "install-command:",
      "coverage-files:",
      "artifact-paths:",
      "Validate extra test-artifact paths",
      "Stage extra test artifacts",
      "Retain extra test artifacts",
      "browser-coverage-mapping:",
      "e2e-setup-command:",
      "e2e-instrument-command:",
      "e2e-command:",
      "e2e-post-command:",
      "requires-private-library:",
      "private-library-revision:",
      "Require the fleet uv version",
      "Run format, lint, type, test, and contract checks",
      "Generate coverage evidence",
      "Run dependency audit",
      "Validate locked dependency licenses",
      "Scan repository and history for secrets",
      HYGIENE_STEP,
      "Build package or application artifact",
      "Install and smoke-test built artifact",
      "Stage workspace-relative coverage evidence",
      "Restore workspace-relative coverage evidence",
      "if-no-files-found: error",
      "include-hidden-files: true",
      "e2e-matrix:",
      "E2E_MATRIX: ${{ inputs.e2e-matrix }}",
      "browser-coverage-mapping is required when e2e-matrix is enabled",
      "needs: [validate, browser-e2e]",
      "needs: [validate, browser-e2e, browser-codecov, image-arm64]",
      "test \"${VALIDATION_RESULT}\" = success",
      "test \"${BROWSER_E2E_RESULT}\" = success",
      "test \"${BROWSER_E2E_RESULT}\" = skipped",
      "platforms must be linux/amd64 or linux/amd64,linux/arm64",
      "image-command is required when platforms includes linux/arm64",
      "IMAGE_ARM64_RESULT: ${{ needs.image-arm64.result }}",
      "test \"${IMAGE_ARM64_RESULT}\" = success",
      "test \"${IMAGE_ARM64_RESULT}\" = skipped",
      "^[0-9a-f]{40}$",
      "no reduced gate is available",
      "upload: ${{ fromJSON(inputs.browser-coverage-mapping) }}",
      "files: ${{ matrix.upload.lcov }}",
      "flags: e2e-${{ matrix.upload.project }}",
      "retained-coverage-paths-json",
      "steps.stage-coverage.outputs.artifact-root",
      "groovemap-coverage-artifact",
      "groovemap-coverage-download",
      "browser LCOV was not restored at its requested path",
      "browser-mapping-valid",
      "codecov-files",
      "files: ${{ steps.interface.outputs.codecov-files }}",
      "steps.interface.outcome == 'success'",
      "needs.validate.outputs.browser-mapping-valid == 'true'",
      "rust-compiler-cache:",
      "sccache-gha-version:",
      "mozilla-actions/sccache-action@",
      "RUSTC_WRAPPER=sccache",
      "SCCACHE_GHA_ENABLED=true",
      "sccache --show-stats",
      `rust-compiler-cache must be ${RUST_COMPILER_CACHE_MODES.slice(0, -1).join(", ")}, or ${RUST_COMPILER_CACHE_MODES.at(-1)}`,
      `${RUST_COMPILER_CACHE_MODES.join("|")}) ;;`,
      "RUST_COMPILER_CACHE: ${{ inputs.rust-compiler-cache }}",
      "default: auto",
    ]);
    if (/^        if:/m.test(stepBlock(content, HYGIENE_STEP))) {
      errors.push(`${path}: ${HYGIENE_STEP} must run for every caller without a condition`);
    }
    if (stepBlock(content, HYGIENE_STEP).includes("(--history)")) {
      errors.push(`${path}: ${HYGIENE_STEP} must not scan full history for an event without a commit range`);
    }
    requireStepMarkers(errors, path, content, HYGIENE_STEP, [
      "github.event.before",
      "github.event.after",
      "github.event.pull_request.base.sha",
      "github.event.pull_request.head.sha",
      "--allowlist-base \"${HYGIENE_PR_BASE}\"",
      "hygiene_range=()",
      "HYGIENE_SOURCE_REPOSITORY: ${{ job.workflow_repository }}",
      "HYGIENE_SOURCE_SHA: ${{ job.workflow_sha }}",
      "show \"${HYGIENE_SOURCE_SHA}:scripts/publication-hygiene.py\"",
    ]);
    if (/^        if:/m.test(stepBlock(content, PERMISSIONS_STEP))) {
      errors.push(`${path}: ${PERMISSIONS_STEP} must run for every caller without a condition`);
    }
    requireStepMarkers(errors, path, content, PERMISSIONS_STEP, [
      "PERMISSIONS_SOURCE_REPOSITORY: ${{ job.workflow_repository }}",
      "PERMISSIONS_SOURCE_SHA: ${{ job.workflow_sha }}",
      "show \"${PERMISSIONS_SOURCE_SHA}:scripts/caller-permissions.py\"",
      "python3 -I -B \"${permissions_source}/caller-permissions.py\"",
    ]);
    if (stepBlock(content, HYGIENE_STEP).includes("<<")) {
      errors.push(`${path}: ${HYGIENE_STEP} must run the fetched script, not an inline copy`);
    }
    const codecovUploads = [...content.matchAll(/^\s+uses:\s+codecov\/codecov-action@/gm)];
    if (codecovUploads.length !== 2) {
      errors.push(`${path}: exactly the generic and per-browser explicit Codecov uploads are allowed`);
    }
    requireStepMarkers(errors, path, content, "Upload coverage to Codecov", [
      "files: ${{ steps.interface.outputs.codecov-files }}",
      "flags: ${{ inputs.coverage-flags }}",
      "disable_search: true",
    ]);
    requireStepMarkers(errors, path, content, "Upload browser coverage to Codecov", [
      "files: ${{ matrix.upload.lcov }}",
      "flags: e2e-${{ matrix.upload.project }}",
      "disable_search: true",
    ]);
    for (const name of ["Install the Rust compiler cache", "Wrap cargo with the Rust compiler cache"]) {
      requireStepCondition(errors, path, content, name, RUST_COMPILER_CACHE_CONDITION);
    }
    requireStepMarkers(errors, path, content, "Wrap cargo with the Rust compiler cache", [
      "RUSTC_WRAPPER=sccache",
      "SCCACHE_GHA_ENABLED=true",
      "SCCACHE_GHA_VERSION: ${{ inputs.sccache-gha-version }}",
      "SCCACHE_GHA_VERSION=${SCCACHE_GHA_VERSION}",
    ]);
    requireStepCondition(
      errors,
      path,
      content,
      "Report Rust compiler cache statistics",
      `always() && (${RUST_COMPILER_CACHE_CONDITION})`,
    );
    requireStepMarkers(errors, path, content, "Report Rust compiler cache statistics", ["sccache --show-stats"]);
    requireStepCondition(
      errors,
      path,
      content,
      "Run E2E post-processing and teardown",
      "always() && inputs.e2e-post-command != '' && !inputs.e2e-matrix",
    );
    errors.push(...e2eMatrixContractIssues(path, content));
    errors.push(...arm64ImageContractIssues(path, content));
    errors.push(...coverageReportContractIssues(path, content));
    requireStepCondition(
      errors,
      path,
      content,
      "Stage workspace-relative coverage evidence",
      "always() && steps.interface.outcome == 'success'",
    );
    requireStepCondition(
      errors,
      path,
      content,
      "Retain coverage evidence",
      "always() && steps.stage-coverage.outcome == 'success'",
    );
    requireStepCondition(
      errors,
      path,
      content,
      "Stage extra test artifacts",
      "always() && steps.artifact-paths.outcome == 'success' && inputs.artifact-paths != ''",
    );
    requireStepCondition(
      errors,
      path,
      content,
      "Retain extra test artifacts",
      "always() && steps.stage-artifacts.outcome == 'success'",
    );
    requireStepMarkers(errors, path, content, "Retain extra test artifacts", [
      "name: ${{ github.event.repository.name }}-artifacts-${{ github.run_id }}",
      "path: ${{ steps.stage-artifacts.outputs.artifact-root }}",
      "retention-days: 14",
    ]);
    requireStepCondition(
      errors,
      path,
      content,
      "Upload coverage to Codecov",
      "always() && inputs.upload-codecov && steps.interface.outcome == 'success'"
        + " && steps.signed-codecov.outcome == 'success'",
    );
    // Codecov must be told the pull request's head commit, not the temporary merge commit. The
    // head SHA reaches metadata.py only through an env var, never interpolated into the script.
    const codecovPrepare = stepBlock(content, "Prepare publisher-verified Codecov CLI");
    for (const marker of [
      "CODECOV_EVENT_HEAD_SHA: ${{ github.event.pull_request.head.sha || '' }}",
      "CODECOV_EVENT_PR: ${{ github.event.pull_request.number || '' }}",
    ]) {
      if (!codecovPrepare.includes(marker)) {
        errors.push(`${path}: Prepare publisher-verified Codecov CLI must contain ${marker}`);
      }
    }
    const codecovScript = codecovPrepare.split(/^\s+run: \|$/m)[1] ?? "";
    if (codecovScript.includes("${{")) {
      errors.push(`${path}: Prepare publisher-verified Codecov CLI must pass event values through env, not interpolate them into the script`);
    }
  }

  if (path.endsWith("reusable-release.yml")) {
    requireMarkers(errors, path, content, [
      "attestations: write",
      "id-token: write",
      "packages: write",
      "github.event_name",
      "^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.]+)?$",
      "git merge-base --is-ancestor",
      "github.event.repository.name",
      "SHA256SUMS",
      "THIRD_PARTY_NOTICES.json",
      "sbom.json",
      "sha256sum --check",
      "actions/attest-build-provenance@",
      "actions/upload-artifact@",
      "actions/download-artifact@",
      "artifact-variant:",
      "artifact-name=${artifact_name}",
      "name: ${{ needs.identity.outputs.artifact-name }}",
      "type=ref,event=tag",
      "provenance: mode=max",
      "sbom: true",
      "subject-digest: ${{ steps.image.outputs.digest }}",
      "buildkit-cache-mounts:",
      "Resolve BuildKit cache mounts",
      "Restore BuildKit cache mounts",
      "Inject BuildKit cache mounts",
      "reproducible-containers/buildkit-cache-dance@",
      "hashFiles(inputs.dockerfile)",
      "builder: ${{ steps.buildx.outputs.name }}",
      "cache-map: ${{ steps.buildkit-cache.outputs.cache-map }}",
      "skip-extraction: ${{ steps.buildkit-cache-restore.outputs.cache-hit }}",
      "platforms:",
      "arm64-runner:",
      "image-test-command:",
      "platform-list=${platform_list}",
      "outputs: type=oci,dest=${{ runner.temp }}/image-layout,tar=false",
      "subject-digest: ${{ steps.index.outputs.linux-amd64-digest }}",
      "subject-digest: ${{ steps.index.outputs.linux-arm64-digest }}",
      "subject-digest: ${{ steps.index.outputs.digest }}",
    ]);
    errors.push(...releasePlatformContractIssues(path, content));
    errors.push(...releaseHandoffIssues(path, content));
    if (/type=(?:raw|sha)[^\n]*(?:latest|main)|flavor:\s*[\s\S]*latest=true/i.test(content)) {
      errors.push(`${path}: floating or unversioned image tags are prohibited`);
    }
  }

  return errors;
}

const RELEASE_CACHE_STEPS = ["Resolve BuildKit cache mounts", "Restore BuildKit cache mounts", "Inject BuildKit cache mounts"];
const SINGLE_PLATFORM_GATE = "inputs.publish-image && inputs.platforms == 'linux/amd64'";
const MULTI_PLATFORM_GATE = "inputs.publish-image && inputs.platforms != 'linux/amd64'";

// The default linux/amd64 value builds the image in the build job and publishes it from the
// publish-image job; the multi-platform value builds one image per native runner in the image job and
// publishes one index from the image-index job. Exactly one path may publish, so the single-platform
// steps and job carry the single-platform gate and the two multi-platform jobs the opposite one.
const SINGLE_IMAGE_BUILD_STEPS = [
  "Generate version-only image metadata",
  "Set up Docker Buildx",
  "Read reproducible build metadata",
  "Build versioned image as an OCI layout",
  "Verify image layout",
  "Hand off the unpublished image",
];

function releasePlatformContractIssues(path, content) {
  const errors = [];
  const build = jobBlock(content, "build");
  const publishImage = jobBlock(content, "publish-image");
  const image = jobBlock(content, "image");
  const index = jobBlock(content, "image-index");
  for (const step of RELEASE_CACHE_STEPS) {
    if (!stepBlock(build, step).includes(`\n        if: ${SINGLE_PLATFORM_GATE} && inputs.buildkit-cache-mounts != ''\n`)) {
      errors.push(`${path}: build ${step} must be gated on publish-image, linux/amd64, and a nonempty buildkit-cache-mounts`);
    }
    if (!stepBlock(image, step).includes("\n        if: inputs.buildkit-cache-mounts != ''\n")) {
      errors.push(`${path}: image ${step} must be gated on a nonempty buildkit-cache-mounts`);
    }
  }
  for (const step of SINGLE_IMAGE_BUILD_STEPS) {
    if (!stepBlock(build, step).includes(`\n        if: ${SINGLE_PLATFORM_GATE}\n`)) {
      errors.push(`${path}: build image steps must be gated on ${SINGLE_PLATFORM_GATE}: ${step}`);
    }
  }
  for (const condition of build.matchAll(/^        if: (.*inputs\.publish-image.*)$/gm)) {
    if (!condition[1].startsWith(SINGLE_PLATFORM_GATE)) {
      errors.push(`${path}: build image steps must be gated on ${SINGLE_PLATFORM_GATE}: ${condition[1]}`);
    }
  }
  for (const [id, block, gate] of [
    ["publish-image", publishImage, SINGLE_PLATFORM_GATE],
    ["image", image, MULTI_PLATFORM_GATE],
    ["image-index", index, MULTI_PLATFORM_GATE],
  ]) {
    if (!block) {
      errors.push(`${path}: the image publication needs the ${id} job`);
      continue;
    }
    if (!block.includes(`\n    if: ${gate}\n`)) errors.push(`${path}: ${id} must run with exactly ${gate}`);
  }
  for (const id of ["identity", "build", "publish", "github-release", "publish-image", "image", "image-index"]) {
    const block = jobBlock(content, id);
    if (block && !/^    timeout-minutes: [1-9][0-9]*$/m.test(block)) errors.push(`${path}: job ${id} must declare an explicit timeout-minutes`);
  }
  requireMarkers(errors, `${path} image`, image, [
    "    needs: [identity, build]\n",
    "    runs-on: ${{ matrix.platform == 'linux/arm64' && inputs.arm64-runner || inputs.runner }}\n",
    "        platform: ${{ fromJSON(needs.identity.outputs.platform-list) }}\n",
    "BUILDKIT_CACHE_RUNNER: ${{ matrix.platform == 'linux/arm64' && inputs.arm64-runner || inputs.runner }}",
    "platforms: ${{ matrix.platform }}",
    "outputs: type=oci,dest=${{ runner.temp }}/image-layout,tar=false",
    "provenance: mode=max",
    "sbom: true",
    "PLATFORM: ${{ matrix.platform }}",
    "name: ${{ needs.identity.outputs.artifact-name }}-image-${{ steps.platform.outputs.slug }}",
    "if-no-files-found: error",
  ]);
  if (/^\s+(?:-\s*)?uses:\s+docker\/setup-qemu-action@/m.test(content) || content.includes("tonistiigi/binfmt")) {
    errors.push(`${path}: image platforms must build on native runners, not under emulation`);
  }
  requireMarkers(errors, `${path} image-index`, index, [
    "    needs: [identity, publish, image]\n",
    "name: ${{ needs.identity.outputs.artifact-name }}-image-linux-amd64\n",
    "path: ${{ runner.temp }}/image-layouts/linux-amd64\n",
    "name: ${{ needs.identity.outputs.artifact-name }}-image-linux-arm64\n",
    "path: ${{ runner.temp }}/image-layouts/linux-arm64\n",
    "LAYOUT_DIRECTORY: ${{ runner.temp }}/image-layouts\n",
  ]);
  const testGate = { build: `${SINGLE_PLATFORM_GATE} && inputs.image-test-command != ''`, image: "inputs.image-test-command != ''" };
  for (const [id, block] of [["build", build], ["image", image]]) {
    for (const step of ["Load image for testing", "Test image before publication"]) {
      const text = stepBlock(block, step);
      if (!text.includes(`\n        if: ${testGate[id]}\n`)) errors.push(`${path}: ${id} ${step} must run with exactly ${testGate[id]}`);
      if (/continue-on-error/.test(text)) errors.push(`${path}: ${id} ${step} must fail the release, not continue on error`);
    }
    if (!/^        run: \$\{\{ inputs\.image-test-command \}\}$/m.test(stepBlock(block, "Test image before publication"))) {
      errors.push(`${path}: ${id} must run the caller's image-test-command verbatim`);
    }
  }
  const loadProgram = (block) => stepBlock(block, "Load image for testing").split("        run: |\n")[1] ?? "";
  if (!loadProgram(build) || loadProgram(build) !== loadProgram(image)) {
    errors.push(`${path}: the build and image jobs must load the image for testing with one program`);
  }
  if (inlineProgram(stepBlock(build, "Resolve BuildKit cache mounts")) !== inlineProgram(stepBlock(image, "Resolve BuildKit cache mounts"))) {
    errors.push(`${path}: the build and image jobs must share one BuildKit cache-mount resolver`);
  }
  return errors;
}

const HANDOFF_MARKER = "groovemap-release-handoff.txt";
const LAYOUT_VERIFIERS = [
  ["build", "Verify image layout"],
  ["publish-image", "Verify image layout"],
  ["image", "Verify image layout"],
  ["image-index", "Verify linux/amd64 image layout"],
  ["image-index", "Verify linux/arm64 image layout"],
];

// The build jobs hand their output to the publishing jobs as artifacts. Each side must verify it with
// the same program, and the publishing side must restore it where the declared inputs point.
export function releaseHandoffIssues(path, content) {
  const errors = [];
  const jobs = new Map(parseWorkflowDefinition(content).jobs.map((job) => [job.id, job]));
  const step = (jobId, name) => jobs.get(jobId)?.steps.find((candidate) => candidate.name === name);

  const checksumRuns = ["build", "publish"].map((jobId) => step(jobId, "Verify checksums, notices, SBOM, and artifact set")?.run);
  if (!checksumRuns[0] || checksumRuns[0] !== checksumRuns[1]) {
    errors.push(`${path}: the build and publish jobs must verify release files with the same program`);
  }
  const mark = step("build", "Mark the release handoff root");
  const upload = step("build", "Hand off unattested release files");
  const download = step("publish", "Download unattested release files");
  const handoff = step("publish", "Verify the release handoff");
  const handoffName = "${{ needs.identity.outputs.artifact-name }}-unattested";
  if (
    !mark?.run?.includes(`> ${HANDOFF_MARKER}`)
    || !upload?.raw.includes(`          path: |\n            ${HANDOFF_MARKER}\n`)
    || upload?.with.name !== handoffName
    || upload?.with["retention-days"] !== "1"
  ) {
    errors.push(`${path}: the build job must hand off its release files under the ${HANDOFF_MARKER} root`);
  }
  for (const input of ["artifact-path", "checksums-path", "notices-path", "sbom-path"]) {
    if (!upload?.raw.includes(`            \${{ inputs.${input} }}\n`)) {
      errors.push(`${path}: the build job must hand off every file in inputs.${input}`);
    }
  }
  if (download?.with.name !== handoffName || download?.with.path !== "${{ github.workspace }}") {
    errors.push(`${path}: the publish job must restore the handed-off release files into the workspace`);
  }
  if (!handoff?.run?.includes(HANDOFF_MARKER) || !/!= "\$\{expected\}"/.test(handoff.run)) {
    errors.push(`${path}: the publish job must check the release handoff marker before attesting`);
  }

  const programs = LAYOUT_VERIFIERS.map(([jobId, name]) => {
    const verifier = step(jobId, name);
    if (!verifier) errors.push(`${path}: ${jobId} is missing the image layout check: ${name}`);
    return inlineProgram(verifier?.raw ?? "");
  });
  if (!programs[0] || programs.some((program) => program !== programs[0])) {
    errors.push(`${path}: every image layout check must run the same program`);
  }
  const imageUpload = step("build", "Hand off the unpublished image");
  const imageDownload = step("publish-image", "Download the unpublished image");
  if (
    imageUpload?.with.name !== "${{ needs.identity.outputs.artifact-name }}-image"
    || imageDownload?.with.name !== imageUpload?.with.name
    || imageUpload?.with.path !== "${{ runner.temp }}/image-layout"
    || imageDownload?.with.path !== imageUpload?.with.path
  ) {
    errors.push(`${path}: the publish-image job must download the image layout the build job handed off`);
  }
  const published = step("publish-image", "Publish and verify versioned image");
  if (
    published?.id !== "image"
    || !published.raw.includes("SOURCE: ${{ steps.layout.outputs.source }}")
    || !published.raw.includes("BUILD_DIGEST: ${{ steps.layout.outputs.build-digest }}")
    || !published.raw.includes("if digest != build_digest:")
    || step("publish-image", "Verify image layout")?.id !== "layout"
  ) {
    errors.push(`${path}: the publish-image job must push exactly the verified image layout`);
  }
  return errors;
}

// Steps that run code the caller or its dependencies control, or restore state such code wrote.
const UNTRUSTED_EXECUTION = [
  /^actions\/checkout@/,
  /^jdx\/mise-action@/,
  /^docker\/build-push-action@/,
  /^actions\/cache@/,
  /^reproducible-containers\/buildkit-cache-dance@/,
];

function grantedWrites(permissions) {
  if (permissions === "write-all") return ["write-all"];
  if (permissions === null || typeof permissions !== "object") return [];
  return Object.entries(permissions).filter(([, access]) => access === "write").map(([scope]) => scope).sort();
}

// A caller command runs every dependency the caller installs, so the job that runs it must hold no
// write scope (no attestations, id-token, or packages write), and a job that holds one must run no
// caller or dependency code and must not trust an output that such a job computed.
export function privilegeIssues(path, content, { requireJobPermissions = false } = {}) {
  const issues = [];
  const definition = parseWorkflowDefinition(content);
  const runsCallerCode = (job) => job.steps.some((step) => /\binputs\.[a-z0-9-]+-command\b/.test(step.run ?? ""));
  const callerJobs = new Set(definition.jobs.filter(runsCallerCode).map((job) => job.id));
  if (requireJobPermissions) {
    const top = definition.permissions;
    if (top === null || typeof top !== "object" || Object.keys(top).length > 0) {
      issues.push(`${path}: the workflow must default to permissions: {} so every job states its own`);
    }
  }
  for (const job of definition.jobs) {
    if (requireJobPermissions && job.permissions === null) issues.push(`${path}: job ${job.id} must declare its own permissions`);
    const effective = job.permissions ?? definition.permissions;
    const writes = grantedWrites(effective);
    if (callerJobs.has(job.id)) {
      if (effective === null) {
        issues.push(`${path}: job ${job.id} runs caller commands and must declare read-only permissions`);
      } else if (writes.length > 0) {
        issues.push(`${path}: job ${job.id} runs caller commands, so it must not hold write access: ${writes.join(", ")}`);
      }
      continue;
    }
    if (writes.length === 0) continue;
    for (const step of job.steps) {
      if (UNTRUSTED_EXECUTION.some((pattern) => pattern.test(step.uses))) {
        issues.push(`${path}: job ${job.id} holds write access, so it must not run ${step.uses.split("@")[0]}: ${step.name}`);
      }
    }
    for (const [, source] of job.raw.matchAll(/\bneeds\.([A-Za-z0-9_-]+)\.outputs\./g)) {
      if (callerJobs.has(source)) {
        issues.push(`${path}: job ${job.id} holds write access, so it must not trust outputs of ${source}, which runs caller commands`);
      }
    }
  }
  return [...new Set(issues)];
}

// A checkout that persists the job token leaves it in .git/config for every later step to read.
export function checkoutCredentialIssues(path, content) {
  const issues = [];
  const steps = parseWorkflowDefinition(content).jobs.flatMap((job) => job.steps);
  const checkouts = steps.filter((step) => step.uses.startsWith("actions/checkout@"));
  for (const step of checkouts) {
    if (step.with["persist-credentials"] !== false) {
      issues.push(`${path}: ${step.name} must set persist-credentials: false`);
    }
  }
  const declared = [...content.matchAll(/^\s+(?:-\s+)?uses:\s+actions\/checkout@/gm)].length;
  if (declared !== checkouts.length) issues.push(`${path}: every actions/checkout step must be a named step`);
  return issues;
}

export function detectEcosystems(root, files, workflowText) {
  const ecosystems = new Set();
  if (/^\s*(?:-\s*)?uses:\s*\S+/m.test(workflowText)) ecosystems.add("github-actions");
  for (const [manifest, ecosystem] of MANIFEST_ECOSYSTEMS) {
    if (files.some((path) => relative(root, path) === manifest)) ecosystems.add(ecosystem);
  }
  if (files.some((path) => path.endsWith(".tf"))) ecosystems.add("opentofu");
  return ecosystems;
}

function checkRequiredFiles(errors) {
  for (const path of REQUIRED_FILES) {
    if (!existsSync(resolve(ROOT, path))) errors.push(`${path}: required file is missing`);
  }
}

function checkMarkdown(errors) {
  for (const path of enumerateFiles(ROOT).filter((file) => file.endsWith(".md"))) {
    const display = relative(ROOT, path);
    const content = readFileSync(path, "utf8");
    if (!content.endsWith("\n")) errors.push(`${display}: missing final newline`);
    if (content.split("\n").some((line) => /[ \t]+$/.test(line))) errors.push(`${display}: trailing whitespace`);
    if (/```(?:plantuml|dot|graphviz|ascii)\b/i.test(content)) errors.push(`${display}: conceptual diagrams must use Mermaid`);

    for (const link of extractLinks(content)) {
      if (link.startsWith("#")) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) {
        try {
          const url = new URL(link);
          if (url.protocol !== "https:") errors.push(`${display}: external link must use HTTPS: ${link}`);
          else if (!ALLOWED_EXTERNAL_HOSTS.has(url.hostname)) errors.push(`${display}: external host is not allowlisted: ${url.hostname}`);
        } catch {
          errors.push(`${display}: malformed external link`);
        }
        continue;
      }
      const local = decodeURIComponent(link.split("#", 1)[0]);
      if (!local) continue;
      const target = resolve(dirname(path), local);
      if (!target.startsWith(`${ROOT}/`) || !existsSync(target)) errors.push(`${display}: broken or escaping local link: ${link}`);
    }
  }

  const architecture = readFileSync(resolve(ROOT, "docs/architecture.md"), "utf8");
  if (!architecture.includes("```mermaid")) errors.push("docs/architecture.md: Mermaid architecture diagram is required");
  checkInterfaceDocumentation(errors);
}

// The interface guide's tables, minimal callers and pins, and the documentation index, against the code.
function checkInterfaceDocumentation(errors) {
  const read = (path) => readFileSync(resolve(ROOT, path), "utf8");
  const interfaces = read("docs/interfaces.md");
  const workflowSources = Object.fromEntries(["reusable-ci.yml", "reusable-release.yml"]
    .map((workflow) => [workflow, read(`.github/workflows/${workflow}`)]));
  for (const [workflow, source] of Object.entries(workflowSources)) {
    for (const issue of interfaceTableIssues(interfaces, workflow, source)) errors.push(`docs/interfaces.md: ${issue}`);
  }
  for (const issue of minimalCallerIssues(interfaces, workflowSources["reusable-ci.yml"], read("CHANGELOG.md")).issues) {
    errors.push(`docs/interfaces.md: ${issue}`);
  }
  for (const path of enumerateFiles(ROOT).filter((file) => file.endsWith(".md"))) {
    const display = relative(ROOT, path);
    const content = readFileSync(path, "utf8");
    errors.push(...documentedPinIssues(display, content));
    errors.push(...documentedCallerIssues(display, content, workflowSources));
  }
  const docNames = readdirSync(resolve(ROOT, "docs")).filter((name) => name.endsWith(".md")).sort();
  errors.push(...docsIndexIssues(read("docs/README.md"), docNames, extractLinks));
}

function checkLegalBoundary(errors) {
  const license = readFileSync(resolve(ROOT, "LICENSE"));
  const actual = createHash("sha256").update(license).digest("hex");
  if (actual !== MIT_SHA256) errors.push("LICENSE: expected the approved unmodified MIT text");
  const notice = readFileSync(resolve(ROOT, "NOTICE"), "utf8");
  for (const phrase of ["GrooveMap automation", "MIT License", "not licensed", "Third-party actions"]) {
    if (!notice.includes(phrase)) errors.push(`NOTICE: required metadata is missing: ${phrase}`);
  }
}

// The commands a workflow step runs, one per non-blank, non-comment line of its `run:` value.
function stepRunCommands(raw) {
  const lines = raw.split("\n");
  const start = lines.findIndex((line) => /^        run:/.test(line));
  if (start < 0) return [];
  const inline = lines[start].replace(/^        run:\s*/, "").trim();
  const body = [];
  if (!/^[|>][-+]?$/.test(inline)) body.push(inline);
  else {
    for (const line of lines.slice(start + 1)) {
      if (line.trim() !== "" && !/^          /.test(line)) break;
      body.push(line);
    }
  }
  return body.map((line) => line.trim()).filter((line) => line !== "" && !line.startsWith("#"));
}

// This repository's own CI must run the gate contributors run locally, on the toolchain .mise.toml
// pins. A hand-copied list of test commands drifts from the Justfile: on 2026-12-14 it skipped two of
// the six test files, so both shared validators could be made no-ops while CI stayed green.
export function selfCiIssues(ciSource, justfileSource) {
  const issues = [];
  const recipes = parseJustfileRecipes(justfileSource);
  const steps = parseWorkflowDefinition(ciSource).jobs.flatMap((job) => job.steps);
  const miseIndex = steps.findIndex((step) => step.uses.startsWith("jdx/mise-action@"));
  const checkIndex = steps.findIndex((step) => stepRunCommands(step.raw).includes("just check"));

  if (miseIndex < 0) {
    issues.push("CI must install the .mise.toml toolchain with the pinned jdx/mise-action");
  } else if (steps[miseIndex].with.install !== true) {
    issues.push("CI's jdx/mise-action step must set install: true");
  }
  if (checkIndex < 0) {
    issues.push("CI must run `just check`");
  } else {
    if (miseIndex > checkIndex) issues.push("CI must install the .mise.toml toolchain before it runs `just check`");
    if (steps[checkIndex].condition) issues.push("CI's `just check` step must not be conditional");
  }
  if (/^\s*continue-on-error:\s*true\b/m.test(ciSource)) issues.push("CI must not continue past a failed step");
  // The release's image-test load needs a real Docker daemon of the kind callers release on, which
  // `just check` cannot assume, so CI runs it as its own unconditional step on ubuntu-24.04.
  const imageLoad = parseWorkflowDefinition(ciSource).jobs.flatMap((job) =>
    job.steps.filter((step) => stepRunCommands(step.raw).includes("just image-load-test")).map((step) => ({ job, step })),
  );
  if (imageLoad.length === 0) {
    issues.push("CI must run `just image-load-test`, the release image-test load on a real Docker daemon");
  }
  for (const { job, step } of imageLoad) {
    if (step.condition || job.condition) issues.push("CI's `just image-load-test` step must not be conditional");
    if (!/^    runs-on: ubuntu-24\.04$/m.test(jobBlock(ciSource, job.id))) {
      issues.push("CI must run `just image-load-test` on ubuntu-24.04, the Docker 28 runner callers release on");
    }
  }
  for (const step of steps) {
    for (const command of stepRunCommands(step.raw)) {
      const recipe = command.match(/^just\s+([A-Za-z0-9][A-Za-z0-9_-]*)(?:\s|$)/)?.[1];
      if (!recipe) {
        issues.push(`CI step "${step.name}" must run a Justfile recipe, not a hand-copied command: ${command}`);
      } else if (!recipes.has(recipe)) {
        issues.push(`CI step "${step.name}" runs a recipe the Justfile does not define: ${recipe}`);
      }
    }
  }
  return issues;
}

// A Justfile recipe's dependencies and its body lines, trimmed; `null` when the recipe is absent.
function justRecipe(justfileSource, name) {
  const lines = justfileSource.split("\n");
  const header = lines.findIndex((line) => new RegExp(`^${name}(?:\\s[^:]*)?:(?!=)`).test(line));
  if (header < 0) return null;
  const dependencies = lines[header].split(":").slice(1).join(":").trim().split(/\s+/).filter(Boolean);
  const body = [];
  for (const line of lines.slice(header + 1)) {
    if (line.trim() !== "" && !/^\s/.test(line)) break;
    if (line.trim() !== "") body.push(line.trim());
  }
  return { dependencies, body };
}

// Every behavior test under scripts/ must be reachable from `just check`, which CI runs.
export function justfileTestCoverageIssues(justfileSource, testFiles) {
  const issues = [];
  if (!justRecipe(justfileSource, "check")?.dependencies.includes("test")) {
    issues.push("Justfile: the check recipe must depend on test");
  }
  const words = new Set((justRecipe(justfileSource, "test")?.body ?? []).join("\n").split(/\s+/));
  for (const file of testFiles) {
    if (!words.has(file)) issues.push(`Justfile: the test recipe does not run ${file}`);
  }
  return issues;
}

const WORKFLOW_LINTERS = ["actionlint", "shellcheck", "zizmor"];
const WORKFLOW_LINT_COMMANDS = [
  `for tool in ${WORKFLOW_LINTERS.join(" ")}; do command -v "$tool" >/dev/null || { echo "$tool is required; run just setup" >&2; exit 1; }; done`,
  'actionlint -shellcheck="$(command -v shellcheck)" -pyflakes=',
  "zizmor --offline --no-progress .github",
];

// `just check` lints every workflow and composite action offline with pinned linters. actionlint
// silently drops its shell checks without shellcheck, so the recipe refuses to run without it.
export function workflowLintIssues(justfileSource, miseSource) {
  const issues = [];
  if (!justRecipe(justfileSource, "check")?.dependencies.includes("lint")) {
    issues.push("Justfile: the check recipe must depend on lint");
  }
  const body = justRecipe(justfileSource, "lint")?.body ?? [];
  if (body.join("\n") !== WORKFLOW_LINT_COMMANDS.join("\n")) {
    issues.push(`Justfile: the lint recipe must run exactly:\n${WORKFLOW_LINT_COMMANDS.join("\n")}`);
  }
  for (const tool of WORKFLOW_LINTERS) {
    if (!new RegExp(`^${tool} = "[0-9]+\\.[0-9]+\\.[0-9]+"$`, "m").test(miseSource)) {
      issues.push(`.mise.toml: ${tool} must be pinned to an exact version`);
    }
  }
  return issues;
}

function loadAllowlistSnapshot(errors) {
  let snapshot;
  try {
    snapshot = readActionsAllowlist();
  } catch {
    errors.push(`${ACTIONS_ALLOWLIST_PATH}: allowlist snapshot is missing or is not valid JSON`);
    return null;
  }
  const issues = allowlistSnapshotIssues(snapshot);
  for (const issue of issues) errors.push(`${ACTIONS_ALLOWLIST_PATH}: ${issue}`);
  return issues.length > 0 ? null : snapshot;
}

function checkAutomationPolicy(errors, files) {
  const workflowPaths = files.filter((path) => path.includes(`${resolve(ROOT, ".github/workflows")}/`) && /\.ya?ml$/.test(path));
  const actionPaths = files.filter((path) => path.includes(`${resolve(ROOT, ".github/actions")}/`) && /action\.ya?ml$/.test(path));
  const sources = new Map([...workflowPaths, ...actionPaths].map((path) => [path, readFileSync(path, "utf8")]));
  const workflows = workflowPaths.map((path) => sources.get(path)).join("\n");
  const allowlist = loadAllowlistSnapshot(errors);
  for (const [path, content] of sources) {
    const lines = content.split("\n");
    for (const [index, line] of lines.entries()) {
      const issue = validateActionPin(line);
      if (issue) errors.push(`${relative(ROOT, path)}: ${issue}`);
      const allowlistIssue = allowlist && validateActionAllowlistLine(line, allowlist);
      if (allowlistIssue) errors.push(`${relative(ROOT, path)}:${index + 1}: ${allowlistIssue}`);
    }
    if (workflowPaths.includes(path)) {
      errors.push(...validateWorkflowSource(content).map((issue) => `${relative(ROOT, path)}: ${issue}`));
      errors.push(...checkoutCredentialIssues(relative(ROOT, path), content));
    }
    if (!/reusable-[^/]+\.ya?ml$/.test(path)) errors.push(...failureSwallowingIssues(relative(ROOT, path), content));
  }

  for (const path of workflowPaths.filter((path) => path.includes("reusable-"))) {
    errors.push(...workflowContractIssues(relative(ROOT, path), sources.get(path)));
  }

  const ci = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
  if (!ci.includes("permissions:\n  contents: read")) errors.push(".github/workflows/ci.yml: read-only contents permission is required");
  if (ci.includes("secrets.") || ci.includes("secrets: inherit")) errors.push(".github/workflows/ci.yml: repository validation must not use secrets");
  const justfile = readFileSync(resolve(ROOT, "Justfile"), "utf8");
  errors.push(...selfCiIssues(ci, justfile).map((issue) => `.github/workflows/ci.yml: ${issue}`));
  const testFiles = readdirSync(resolve(ROOT, "scripts"))
    .filter((name) => /\.test\.(?:mjs|py)$/.test(name))
    .sort()
    .map((name) => `scripts/${name}`);
  errors.push(...justfileTestCoverageIssues(justfile, testFiles));
  errors.push(...workflowLintIssues(justfile, readFileSync(resolve(ROOT, ".mise.toml"), "utf8")));

  const dependabot = readFileSync(resolve(ROOT, ".github/dependabot.yml"), "utf8");
  const ecosystems = detectEcosystems(ROOT, files, workflows);
  for (const ecosystem of ecosystems) {
    if (!dependabot.includes(`package-ecosystem: ${ecosystem}`)) errors.push(`.github/dependabot.yml: missing ${ecosystem} ecosystem`);
  }
  errors.push(...validateDependabotLabels(dependabot, ["dependencies", "github-actions"]).map((issue) => `.github/dependabot.yml: ${issue}`));
  const actionDirectories = actionPaths.map((path) => `/${relative(ROOT, dirname(path))}`).sort();
  errors.push(...dependabotActionCoverageIssues(dependabot, actionDirectories).map((issue) => `.github/dependabot.yml: ${issue}`));
  errors.push(...actionPinDriftIssues([...sources].map(([path, content]) => [relative(ROOT, path), content])));
  errors.push(...validateDependabotActionDirectories(dependabot).map((issue) => `.github/dependabot.yml: ${issue}`));
}

function checkContractFixtures(errors) {
  const ci = readFileSync(resolve(ROOT, ".github/workflows/reusable-ci.yml"), "utf8");
  const release = readFileSync(resolve(ROOT, ".github/workflows/reusable-release.yml"), "utf8");
  const fixtureRoot = resolve(ROOT, "fixtures/contracts");
  const fixturePaths = readdirSync(fixtureRoot).filter((name) => name.endsWith(".json")).sort();
  const capabilities = new Set();

  for (const name of fixturePaths) {
    const display = `fixtures/contracts/${name}`;
    let fixture;
    try {
      fixture = JSON.parse(readFileSync(resolve(fixtureRoot, name), "utf8"));
    } catch {
      errors.push(`${display}: invalid JSON fixture`);
      continue;
    }
    capabilities.add(fixture.capability);

    if (fixture.kind === "ci") {
      const ordinary = renderCiContract(ci, fixture);
      const dependencyUpdate = renderCiContract(ci, { ...fixture, actor: "dependabot[bot]" });
      for (const issue of ordinary.issues) errors.push(`${display}: ${issue}`);
      for (const issue of dependencyUpdate.issues) errors.push(`${display}: Dependabot: ${issue}`);
      if (JSON.stringify(ordinary.jobs) !== JSON.stringify(dependencyUpdate.jobs)) {
        errors.push(`${display}: Dependabot must render the identical job and step graph`);
      }
      if (!ordinary.jobs.some((job) => job.id === "result" && job.needs.includes("validate"))) {
        errors.push(`${display}: rendered CI contract must contain the fail-closed result job`);
      }
      if (fixture.capability === "container") {
        const steps = ordinary.jobs.flatMap((job) => job.steps);
        if (!steps.includes("Build and inspect local container")) errors.push(`${display}: container image validation is missing`);
      }
      if (ordinary.jobs.some((job) => job.id === "image-arm64") !== (fixture.capability === "container-multi-platform")) {
        errors.push(`${display}: only a caller that asks for linux/arm64 may run the image-arm64 job`);
      }
    } else if (fixture.kind === "release") {
      const rendered = renderReleaseContract(release, fixture);
      for (const issue of rendered.issues) errors.push(`${display}: ${issue}`);
    } else {
      errors.push(`${display}: kind must be ci or release`);
    }
  }

  for (const capability of ["python", "rust", "node", "container", "container-multi-platform", "browser", "browser-e2e-matrix", "tag-release", "tag-release-multi-platform"]) {
    if (!capabilities.has(capability)) errors.push(`fixtures/contracts: missing representative ${capability} fixture`);
  }
}

function checkExposure(errors, files) {
  for (const path of files) {
    const display = relative(ROOT, path);
    const content = readFileSync(path, "utf8");
    for (const issue of findExposureIssues(content)) errors.push(`${display}: exposure rule matched: ${issue}`);
  }
}

export function validate() {
  const errors = [];
  const files = enumerateFiles(ROOT);
  checkRequiredFiles(errors);
  checkMarkdown(errors);
  checkLegalBoundary(errors);
  checkAutomationPolicy(errors, files);
  checkContractFixtures(errors);
  checkExposure(errors, files);
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const errors = validate();
  if (errors.length > 0) {
    for (const error of errors) console.error(`ERROR ${error}`);
    process.exit(1);
  }
  console.log("validated repository");
}
