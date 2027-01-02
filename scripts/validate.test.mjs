import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  actionPinDriftIssues,
  allowlistSnapshotIssues,
  checkoutCredentialIssues,
  dependabotActionCoverageIssues,
  dependabotActionsDirectories,
  detectEcosystems,
  extractLinks,
  failureSwallowingIssues,
  findExposureIssues,
  gateStructureIssues,
  justfileTestCoverageIssues,
  matchesActionPattern,
  privilegeIssues,
  githubReleaseIssues,
  readActionsAllowlist,
  releaseHandoffIssues,
  selfCiIssues,
  validate,
  validateActionAllowlist,
  validateActionAllowlistLine,
  validateActionPin,
  validateActionReference,
  workflowContractIssues,
  workflowLintIssues,
} from "./validate.mjs";
import {
  parseWorkflowDefinition,
  stepRunProgram,
  JUSTFILE_CAPABILITIES,
  parseJustfileRecipes,
  referencedJustRecipes,
  renderCiContract,
  renderReleaseContract,
  validateBrowserCoverageMapping,
  validateBuildkitCacheMounts,
  validateCoverageFiles,
  validateDependabotActionDirectories,
  validateDependabotLabels,
  validateWorkflowCall,
  validateWorkflowSource,
  validateJustfileProvider,
} from "./workflow-contract.mjs";
import {
  docsIndexIssues,
  documentedCallerIssues,
  documentedPinIssues,
  interfaceTableIssues,
  minimalCallerIssues,
  parseCallerInputs,
} from "./interface-docs.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REUSABLE_CI = readFileSync(resolve(ROOT, ".github/workflows/reusable-ci.yml"), "utf8");
const REUSABLE_RELEASE = readFileSync(resolve(ROOT, ".github/workflows/reusable-release.yml"), "utf8");
const DEPENDABOT = readFileSync(resolve(ROOT, ".github/dependabot.yml"), "utf8");
const FIXTURE_ROOT = resolve(ROOT, "fixtures/contracts");
const fixture = (name) => JSON.parse(readFileSync(resolve(FIXTURE_ROOT, name), "utf8"));

// GitHub runs a `shell: bash` step as `bash --noprofile --norc -eo pipefail {0}`; runtime cases match it.
const GITHUB_BASH = ["--noprofile", "--norc", "-eo", "pipefail", "-c"];

const justfileFixture = (name) => readFileSync(resolve(ROOT, "fixtures/justfiles", name), "utf8");

test("defines the documented Justfile capability vocabulary", () => {
  assert.deepEqual(Object.keys(JUSTFILE_CAPABILITIES), [
    "default", "setup", "check", "format", "format-check", "lint", "typecheck", "test",
    "coverage", "audit", "license-check", "secret-scan", "build", "install-check", "image",
    "bump-preview", "bump", "release-dry-run",
  ]);
  const documentation = readFileSync(resolve(ROOT, "docs/justfile-contract.md"), "utf8");
  for (const [recipe, semantics] of Object.entries(JUSTFILE_CAPABILITIES)) {
    assert.ok(documentation.includes(`| \`${recipe}\` | ${semantics} |`), recipe);
  }
});

test("accepts full and documented no-setup provider fixtures", () => {
  assert.deepEqual(validateJustfileProvider(justfileFixture("full.just"), [
    "just setup", "just check", "just coverage", "just release-dry-run",
  ]), []);
  assert.deepEqual(validateJustfileProvider(justfileFixture("static.just"), ["just check"], {
    setupMeaningful: false,
  }), []);
  assert.deepEqual([...parseJustfileRecipes(justfileFixture("static.just"))], ["default", "check"]);
});

test("accepts explicitly declared repository-specific provider extensions", () => {
  assert.deepEqual(validateJustfileProvider(
    justfileFixture("domain.just"),
    ["just check", "just catalog-check", "just serve-local"],
    { extensions: ["catalog-check", "serve-local"] },
  ), []);
});

test("rejects unresolved workflow recipe references and undocumented interface drift", () => {
  const provider = justfileFixture("static.just");
  assert.deepEqual(referencedJustRecipes("just check && just audit\njust build"), ["check", "audit", "build"]);
  assert.deepEqual(validateJustfileProvider(provider, ["just missing"], { setupMeaningful: false }), [
    "workflow command references missing Justfile recipe: missing",
  ]);
  assert.deepEqual(validateJustfileProvider(`${provider}\ncustom-gate:\n    true\n`, [], {
    setupMeaningful: false,
  }), ["provider Justfile exposes undocumented recipe: custom-gate"]);
  assert.deepEqual(validateJustfileProvider(provider, [], {
    setupMeaningful: false,
    extensions: ["missing-extension", "check", "Bad_Name", "missing-extension"],
  }), [
    "provider extension duplicates shared capability: check",
    "provider extension must be a lowercase hyphenated recipe: Bad_Name",
    "provider extension is declared more than once: missing-extension",
    "declared provider extension is not implemented: missing-extension",
  ]);
});

test("documents every reusable workflow input, secret, permission, and output boundary", () => {
  const documentation = readFileSync(resolve(ROOT, "docs/interfaces.md"), "utf8");
  for (const source of [REUSABLE_CI, REUSABLE_RELEASE]) {
    const definition = parseWorkflowDefinition(source);
    for (const name of [...definition.inputs.keys(), ...definition.secrets.keys()]) {
      assert.ok(documentation.includes(`\`${name}\``), name);
    }
    const permissions = source.match(/^permissions:\n((?:  [^\n]+\n)+)/m)?.[1] ?? "";
    for (const match of permissions.matchAll(/^  ([a-z-]+): (read|write|none)$/gm)) {
      assert.ok(documentation.includes(`\`${match[1]}: ${match[2]}\``), match[0]);
    }
  }
  assert.match(documentation, /no caller-visible outputs/);
});

test("records public automation ownership and retained private-library compatibility", () => {
  const readiness = readFileSync(resolve(ROOT, "docs/readiness.md"), "utf8");
  assert.match(
    readiness,
    /public `groovemap-music\/automation` repository is the sole shared workflow and composite-action\s+owner/,
  );
  assert.match(readiness, /## Completed public-library cutover/);
  assert.match(readiness, /all active\s+callers consume its interfaces through reviewed forty-character commit revisions/);
  assert.doesNotMatch(readiness, /remains\s+private/);
  for (const marker of [
    "`requires-private-library`",
    "`private-library-client-id`",
    "`private-library-revision`",
    "`PRIVATE_LIBRARY_PRIVATE_KEY`",
  ]) {
    assert.ok(readiness.includes(marker), marker);
  }
});

function runInterfaceRuntime({
  browserMapping = "",
  coverageFiles = "coverage.xml",
} = {}) {
  const match = REUSABLE_CI.match(/          python3 - <<'PY'\n([\s\S]*?)\n          PY/);
  assert.ok(match, "inline browser mapping validator must be present");
  const script = match[1].split("\n").map((line) => line.slice(10)).join("\n");
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-browser-contract-"));
  const output = resolve(directory, "github-output");
  try {
    const result = spawnSync("python3", ["-c", script], {
      encoding: "utf8",
      env: {
        ...process.env,
        BROWSER_COVERAGE_MAPPING: browserMapping,
        COVERAGE_FILES: coverageFiles,
        GITHUB_OUTPUT: output,
      },
    });
    return { ...result, output: result.status === 0 ? readFileSync(output, "utf8") : "" };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const runBrowserMappingRuntime = (browserMapping) => runInterfaceRuntime({ browserMapping });

function inlinePythonForStep(stepName, workflow = REUSABLE_CI) {
  const jobs = parseWorkflowDefinition(workflow).jobs;
  const step = jobs.flatMap((job) => job.steps).find((candidate) => candidate.name === stepName);
  assert.ok(step, `${stepName} must be present`);
  const match = step.raw.match(/          python3 - <<'PY'\n([\s\S]*?)\n          PY/);
  assert.ok(match, `${stepName} must contain one inline Python program`);
  return match[1].split("\n").map((line) => line.slice(10)).join("\n");
}

function runWorkflowPythonStep(stepName, environment) {
  return spawnSync("python3", ["-c", inlinePythonForStep(stepName)], {
    encoding: "utf8",
    env: { ...process.env, ...environment },
  });
}

// Replace `from` inside one job of a workflow, so a mutation lands where the case says it does.
function replaceInJob(workflow, jobId, from, to) {
  const start = workflow.search(new RegExp(`^  ${jobId}:\\s*$`, "m"));
  assert.ok(start >= 0, `job ${jobId} must exist`);
  const rest = workflow.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  const end = next < 0 ? workflow.length : start + 1 + next;
  const block = workflow.slice(start, end);
  assert.ok(block.includes(from), `${jobId} must contain ${from}`);
  return workflow.slice(0, start) + block.replace(from, to) + workflow.slice(end);
}

function runReleaseIdentityRuntime({ artifactVariant = "", platforms = "linux/amd64", publishImage = "true" } = {}) {
  const jobs = parseWorkflowDefinition(REUSABLE_RELEASE).jobs;
  const step = jobs
    .flatMap((job) => job.steps)
    .find((candidate) => candidate.name === "Enforce version-tag trigger and repository identity");
  assert.ok(step, "release identity step must be present");
  const match = step.raw.match(/        run: \|\n([\s\S]*)/);
  assert.ok(match, "release identity step must contain one inline Bash program");
  const script = match[1].split("\n").map((line) => line.slice(10)).join("\n");
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-release-identity-"));
  const output = resolve(directory, "github-output");
  try {
    const result = spawnSync("bash", [...GITHUB_BASH, script], {
      encoding: "utf8",
      env: {
        ...process.env,
        EVENT_NAME: "push",
        REF: "refs/tags/v1.2.3",
        REPOSITORY_NAME: "fixture-container",
        ACTUAL_REPOSITORY_NAME: "fixture-container",
        REVISION: "0123456789abcdef0123456789abcdef01234567",
        IMAGE_VARIANT: "worker",
        ARTIFACT_VARIANT: artifactVariant,
        TAG_NAME: "v1.2.3",
        PUBLISH_IMAGE: publishImage,
        PLATFORMS: platforms,
        GITHUB_OUTPUT: output,
      },
    });
    return {
      ...result,
      output: result.status === 0 ? readFileSync(output, "utf8") : "",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function runBuildkitCacheRuntime(mapping, { imageName = "fixture-container-worker", runner = "ubuntu-24.04" } = {}) {
  const script = inlinePythonForStep("Resolve BuildKit cache mounts", REUSABLE_RELEASE);
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-buildkit-cache-"));
  const output = resolve(directory, "github-output");
  try {
    const result = spawnSync("python3", ["-c", script], {
      encoding: "utf8",
      cwd: directory,
      env: {
        ...process.env,
        BUILDKIT_CACHE_MOUNTS: mapping,
        BUILDKIT_CACHE_IMAGE_NAME: imageName,
        BUILDKIT_CACHE_RUNNER: runner,
        GITHUB_OUTPUT: output,
      },
    });
    return {
      ...result,
      directory,
      output: existsSync(output) ? readFileSync(output, "utf8") : "",
      created: (name) => existsSync(resolve(directory, ".buildkit-cache", name)),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function jsonOutput(output, name) {
  const match = output.match(new RegExp(`^${name}=(.*)$`, "m"));
  assert.ok(match, `${name} JSON output must be present`);
  return JSON.parse(match[1]);
}

const UV_STEP = "Require the fleet uv version";

function fleetUvEnvironment(name) {
  const match = jobStep("validate", UV_STEP).raw.match(new RegExp(`^          ${name}: "([^"]+)"$`, "m"));
  assert.ok(match, `${UV_STEP} must declare ${name}`);
  return match[1];
}

// Run the step against a synthetic caller repository with a stub `uv` first on PATH.
function runFleetUvStep({ installed, locks = {}, untracked = {} } = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-fleet-uv-"));
  const tools = mkdtempSync(resolve(tmpdir(), "groovemap-fleet-uv-tools-"));
  try {
    assert.equal(spawnSync("git", ["init", "-q"], { cwd: directory }).status, 0);
    for (const [files, tracked] of [[locks, true], [untracked, false]]) {
      for (const [path, content] of Object.entries(files)) {
        mkdirSync(dirname(resolve(directory, path)), { recursive: true });
        writeFileSync(resolve(directory, path), content);
        if (tracked) assert.equal(spawnSync("git", ["add", "--", path], { cwd: directory }).status, 0);
      }
    }
    const body = installed === undefined ? "exit 127" : `echo 'uv ${installed} (0000000 2026-01-01 synthetic)'`;
    writeFileSync(resolve(tools, "uv"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return spawnSync("python3", ["-c", inlinePythonForStep(UV_STEP)], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${tools}:${process.env.PATH}`,
        FLEET_UV_VERSION: fleetUvEnvironment("FLEET_UV_VERSION"),
        FLEET_UV_LOCK_REVISION: fleetUvEnvironment("FLEET_UV_LOCK_REVISION"),
      },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(tools, { recursive: true, force: true });
  }
}

const uvLock = (revision) =>
  `version = 1\n${revision === undefined ? "" : `revision = ${revision}\n`}requires-python = "==3.14.*"\n`;

test("callers with a uv lock must run the fleet uv and commit its lock revision", () => {
  const version = fleetUvEnvironment("FLEET_UV_VERSION");
  const revision = Number(fleetUvEnvironment("FLEET_UV_LOCK_REVISION"));

  const aligned = runFleetUvStep({ installed: version, locks: { "uv.lock": uvLock(revision) } });
  assert.equal(aligned.status, 0, aligned.stderr);

  for (const installed of ["0.12.5", "0.13.10", `${version}0`]) {
    const result = runFleetUvStep({ installed, locks: { "uv.lock": uvLock(revision) } });
    assert.notEqual(result.status, 0, installed);
    assert.ok(result.stderr.includes(`fleet uv is ${version}, but this job runs uv ${installed}`), result.stderr);
  }

  const missing = runFleetUvStep({ locks: { "uv.lock": uvLock(revision) } });
  assert.notEqual(missing.status, 0);
  assert.ok(missing.stderr.includes("pin uv in .mise.toml"), missing.stderr);

  for (const other of [3, revision + 1, undefined]) {
    const result = runFleetUvStep({
      installed: version,
      locks: { "uv.lock": uvLock(revision), "tools/nested/uv.lock": uvLock(other) },
    });
    assert.notEqual(result.status, 0, String(other));
    assert.ok(result.stderr.includes(`tools/nested/uv.lock has lock revision ${other ?? "none"}`), result.stderr);
  }
});

test("callers without a tracked uv lock are unaffected by the fleet uv requirement", () => {
  for (const scenario of [{}, { installed: "0.12.5", untracked: { "python-libraries/uv.lock": uvLock(3) } }]) {
    const result = runFleetUvStep(scenario);
    assert.equal(result.status, 0, result.stderr);
  }
});

test("the fleet uv requirement gates every caller before locked installation and matches its documentation", () => {
  for (const name of ["python-ci.json", "rust-ci.json", "node-ci.json", "container-ci.json"]) {
    const steps = renderCiContract(REUSABLE_CI, fixture(name)).jobs.find((job) => job.id === "validate").steps;
    assert.ok(steps.indexOf(UV_STEP) > steps.indexOf("Set up pinned repository tools"), name);
    assert.ok(steps.indexOf(UV_STEP) < steps.indexOf("Install locked dependencies"), name);
  }
  const interfaces = readFileSync(resolve(ROOT, "docs/interfaces.md"), "utf8");
  const version = fleetUvEnvironment("FLEET_UV_VERSION");
  for (const marker of [
    `uv = "${version}"`,
    `pip install --no-cache-dir uv==${version}`,
    `\`revision = ${fleetUvEnvironment("FLEET_UV_LOCK_REVISION")}\``,
    "uv lock --refresh",
  ]) {
    assert.ok(interfaces.includes(marker), marker);
  }
});

test("extracts local and external Markdown links", () => {
  const markdown = "[docs](docs/README.md)\n[site](https://groovemap.music)\n";
  assert.deepEqual(extractLinks(markdown), ["docs/README.md", "https://groovemap.music"]);
});

test("accepts local and full-revision action references only", () => {
  assert.equal(validateActionReference("./.github/actions/setup"), null);
  assert.equal(validateActionReference("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1"), null);
  assert.match(validateActionReference("actions/checkout@main"), /immutable digest/);
  assert.match(validateActionReference("actions/checkout@v7"), /immutable digest/);
});

const ALLOWLIST = readActionsAllowlist();
const REVISION = "a".repeat(40);

test("records the organization selected-actions snapshot in its API response shape", () => {
  assert.deepEqual(allowlistSnapshotIssues(ALLOWLIST), []);
  assert.deepEqual(Object.keys(ALLOWLIST), ["github_owned_allowed", "verified_allowed", "patterns_allowed"]);
  assert.equal(ALLOWLIST.github_owned_allowed, true);
  assert.equal(ALLOWLIST.verified_allowed, false);
  assert.ok(ALLOWLIST.patterns_allowed.includes("mozilla-actions/sccache-action@*"));

  assert.deepEqual(allowlistSnapshotIssues({ verified_allowed: false, patterns_allowed: [] }), [
    "github_owned_allowed must be a boolean",
  ]);
  assert.deepEqual(allowlistSnapshotIssues({ github_owned_allowed: true, verified_allowed: false }), [
    "patterns_allowed must be an array of nonempty strings",
  ]);
});

test("applies GitHub allowlist pattern semantics to repository, sub-path, and exact-revision entries", () => {
  assert.ok(matchesActionPattern(`jdx/mise-action@${REVISION}`, "jdx/mise-action@*"));
  assert.ok(!matchesActionPattern(`jdx/mise-action-fork@${REVISION}`, "jdx/mise-action@*"));
  assert.ok(matchesActionPattern(
    `groovemap-music/automation/.github/workflows/reusable-ci.yml@${REVISION}`,
    "groovemap-music/automation/.github/workflows/*.yml@*",
  ));
  assert.ok(!matchesActionPattern(`groovemap-music/automation/scripts/release@${REVISION}`, "groovemap-music/automation@*"));
  const dance = "reproducible-containers/buildkit-cache-dance";
  assert.ok(matchesActionPattern(`${dance}@5422eac04292c961a382e0f584ea0f03ad9da723`, `${dance}@5422eac04292c961a382e0f584ea0f03ad9da723`));
  assert.ok(!matchesActionPattern(`${dance}@${REVISION}`, `${dance}@5422eac04292c961a382e0f584ea0f03ad9da723`));
});

test("admits only references the organization allowlist snapshot permits", () => {
  assert.equal(validateActionAllowlist(`jdx/mise-action@${REVISION}`, ALLOWLIST), null);
  assert.equal(validateActionAllowlist(`actions/checkout@${REVISION}`, ALLOWLIST), null);
  assert.equal(validateActionAllowlist(`github/codeql-action/analyze@${REVISION}`, ALLOWLIST), null);
  assert.equal(validateActionAllowlist(`groovemap-music/automation/.github/workflows/reusable-ci.yml@${REVISION}`, ALLOWLIST), null);
  assert.equal(validateActionAllowlist(`groovemap-music/.github/.github/workflows/stale.yml@${REVISION}`, ALLOWLIST), null);
  assert.equal(validateActionAllowlist("./.github/actions/validate-python-policy", ALLOWLIST), null);
  assert.equal(validateActionAllowlist(`docker://ghcr.io/example/tool@sha256:${"b".repeat(64)}`, ALLOWLIST), null);
  assert.match(validateActionAllowlist(`unknown-owner/exfiltrate@${REVISION}`, ALLOWLIST), /not in the organization Actions allowlist/);

  const withoutGithubOwned = { ...ALLOWLIST, github_owned_allowed: false };
  assert.match(validateActionAllowlist(`actions/checkout@${REVISION}`, withoutGithubOwned), /not in the organization Actions allowlist/);
});

test("rejects the compiler-cache action that the 2026-09-05 allowlist gap blocked in caller CI", () => {
  const line = REUSABLE_CI.split("\n").find((candidate) => candidate.includes("uses: mozilla-actions/sccache-action@"));
  assert.ok(line, "the compiler-cache action reference must be present");
  assert.equal(validateActionAllowlistLine(line, ALLOWLIST), null);

  const beforeTheFix = {
    ...ALLOWLIST,
    patterns_allowed: ALLOWLIST.patterns_allowed.filter((pattern) => !pattern.startsWith("mozilla-actions/")),
  };
  assert.match(validateActionAllowlistLine(line, beforeTheFix), /mozilla-actions\/sccache-action@[a-f0-9]{40}/);
  assert.equal(validateActionAllowlistLine("      - name: Install the Rust compiler cache", beforeTheFix), null);
});

test("every reusable workflow and composite action reference is allowlisted", () => {
  const sources = [
    REUSABLE_CI,
    REUSABLE_RELEASE,
    readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ...readdirSync(resolve(ROOT, ".github/actions"))
      .filter((name) => existsSync(resolve(ROOT, ".github/actions", name, "action.yml")))
      .map((name) => readFileSync(resolve(ROOT, ".github/actions", name, "action.yml"), "utf8")),
  ];
  const references = sources.flatMap((source) => source.split("\n")).filter((line) => line.includes("uses:"));
  assert.ok(references.length > 0, "the workflows must declare action references");
  for (const line of references) assert.equal(validateActionAllowlistLine(line, ALLOWLIST), null, line.trim());
});

test("representative Python, Rust, Node, and container calls render complete actor-invariant CI graphs", () => {
  for (const name of ["python-ci.json", "rust-ci.json", "node-ci.json", "container-ci.json"]) {
    const scenario = fixture(name);
    const ordinary = renderCiContract(REUSABLE_CI, scenario);
    const dependencyUpdate = renderCiContract(REUSABLE_CI, { ...scenario, actor: "dependabot[bot]" });
    assert.deepEqual(ordinary.issues, [], name);
    assert.deepEqual(dependencyUpdate.issues, [], name);
    assert.deepEqual(dependencyUpdate.jobs, ordinary.jobs, name);
    assert.ok(ordinary.jobs.some((job) => job.id === "validate"), name);
    assert.ok(ordinary.jobs.some((job) => job.id === "result" && job.needs.includes("validate")), name);
    assert.equal(ordinary.codecovFiles, scenario.inputs["coverage-files"].replaceAll("\n", ","), name);
  }
});

test("renders newline-separated artifact paths as deterministic explicit Codecov files", () => {
  const coverageFiles = "coverage.xml\nfrontend/coverage/lcov.info\ncoverage/e2e/lcov.info";
  const validated = validateCoverageFiles(coverageFiles);
  assert.deepEqual(validated.issues, []);
  assert.deepEqual(validated.paths, [
    "coverage.xml",
    "frontend/coverage/lcov.info",
    "coverage/e2e/lcov.info",
  ]);
  assert.equal(validated.codecovFiles, "coverage.xml,frontend/coverage/lcov.info,coverage/e2e/lcov.info");

  const runtime = runInterfaceRuntime({ coverageFiles });
  assert.equal(runtime.status, 0, runtime.stderr);
  assert.match(
    runtime.output,
    /^codecov-files=coverage\.xml,frontend\/coverage\/lcov\.info,coverage\/e2e\/lcov\.info$/m,
  );

  const validateJob = parseWorkflowDefinition(REUSABLE_CI).jobs.find((job) => job.id === "validate");
  const staged = validateJob.steps.find((step) => step.name === "Stage workspace-relative coverage evidence");
  const retained = validateJob.steps.find((step) => step.name === "Retain coverage evidence");
  const uploaded = validateJob.steps.find((step) => step.name === "Upload coverage to Codecov");
  assert.match(
    staged.raw,
    /RETAINED_COVERAGE_PATHS_JSON: \$\{\{ steps\.interface\.outputs\.retained-coverage-paths-json \}\}/,
  );
  assert.match(retained.raw, /^          path: \$\{\{ steps\.stage-coverage\.outputs\.artifact-root \}\}$/m);
  assert.doesNotMatch(retained.raw, /\$\{\{ inputs\.coverage-files \}\}/);
  assert.match(uploaded.raw, /^          files: \$\{\{ steps\.interface\.outputs\.codecov-files \}\}$/m);
  assert.match(uploaded.raw, /^          disable_search: true$/m);
  assert.doesNotMatch(uploaded.raw, /^          files: \$\{\{ inputs\.coverage-files \}\}$/m);

  const crlf = runInterfaceRuntime({ coverageFiles: "coverage.xml\r\ncoverage/lcov.info\r\n" });
  assert.equal(crlf.status, 0, crlf.stderr);
  assert.match(crlf.output, /^codecov-files=coverage\.xml,coverage\/lcov\.info$/m);
});

test("rejects malformed generic coverage paths before artifact retention or Codecov upload", () => {
  const cases = [
    "",
    "   ",
    "coverage.xml\n\ncoverage/lcov.info",
    "coverage/*.xml",
    "coverage.xml,coverage/lcov.info",
    "/tmp/coverage.xml",
    "./coverage.xml",
    "coverage/../coverage.xml",
    "coverage//lcov.info",
    "coverage/./lcov.info",
    "coverage\\lcov.info",
    "coverage.xml\rcoverage/lcov.info",
    "coverage.xml\ncoverage.xml",
    "!coverage.xml",
    " !coverage.xml",
    "\t!coverage.xml",
    "!coverage.xml ",
  ];
  for (const coverageFiles of cases) {
    assert.ok(validateCoverageFiles(coverageFiles).issues.length > 0, JSON.stringify(coverageFiles));
    assert.notEqual(runInterfaceRuntime({ coverageFiles }).status, 0, JSON.stringify(coverageFiles));
  }
});

test("model and runtime reject directory-like generic coverage paths with the same contract error", () => {
  const invalid = "coverage/";
  const expected = "coverage-files entry 0 is not an explicit repository-relative path";
  assert.deepEqual(validateCoverageFiles(invalid).issues, [expected]);

  const runtime = runInterfaceRuntime({ coverageFiles: invalid });
  assert.notEqual(runtime.status, 0);
  assert.equal(runtime.stderr.trim(), expected);

  const nearbyFile = "coverage/report.xml";
  assert.deepEqual(validateCoverageFiles(nearbyFile).issues, []);
  assert.equal(runInterfaceRuntime({ coverageFiles: nearbyFile }).status, 0);
});

test("accepts canonical literal paths containing non-leading exclamation marks", () => {
  const coverageFiles = "coverage/!literal.xml";
  assert.deepEqual(validateCoverageFiles(coverageFiles).issues, []);
  assert.equal(runInterfaceRuntime({ coverageFiles }).status, 0);

  const browserMapping = JSON.stringify([
    {
      project: "chromium",
      lcov: "coverage/e2e/!literal.lcov",
      artifacts: ["test-results/!literal"],
    },
  ]);
  assert.deepEqual(validateBrowserCoverageMapping(browserMapping).issues, []);
  assert.equal(runBrowserMappingRuntime(browserMapping).status, 0);
});

test("renders five isolated Graph Explorer browser uploads with retained project evidence", () => {
  const scenario = fixture("browser-ci.json");
  const ordinary = renderCiContract(REUSABLE_CI, scenario);
  const dependencyUpdate = renderCiContract(REUSABLE_CI, { ...scenario, actor: "dependabot[bot]" });
  assert.deepEqual(ordinary.issues, []);
  assert.deepEqual(dependencyUpdate.jobs, ordinary.jobs);
  assert.deepEqual(ordinary.browserUploads, [
    { project: "chromium", lcov: "coverage/e2e/chromium/lcov.info", flag: "e2e-chromium" },
    { project: "firefox", lcov: "coverage/e2e/firefox/lcov.info", flag: "e2e-firefox" },
    { project: "webkit", lcov: "coverage/e2e/webkit/lcov.info", flag: "e2e-webkit" },
    { project: "iphone", lcov: "coverage/e2e/iphone/lcov.info", flag: "e2e-iphone" },
    { project: "ipad", lcov: "coverage/e2e/ipad/lcov.info", flag: "e2e-ipad" },
  ]);
  const expectedLcov = ordinary.browserUploads.map(({ lcov }) => lcov);
  assert.deepEqual(ordinary.browserLcovPaths, expectedLcov);
  assert.equal(ordinary.browserArtifactPaths.length, 10);
  assert.equal(ordinary.retainedCoveragePaths.length, 18);
  for (const { lcov } of ordinary.browserUploads) {
    assert.ok(ordinary.retainedCoveragePaths.includes(lcov), `${lcov} must be retained before matrix upload`);
  }
  for (const path of ordinary.browserArtifactPaths) {
    assert.ok(ordinary.retainedCoveragePaths.includes(path), `${path} must be retained as failure evidence`);
  }
  assert.deepEqual(ordinary.codecovUploads, [
    {
      scope: "generic",
      files: ["coverage.xml", "explore/coverage/lcov.info", "coverage/e2e/lcov.info"],
      flags: "python,javascript,e2e,explorer",
      disableSearch: true,
    },
    ...ordinary.browserUploads.map(({ project, lcov, flag }) => ({
      scope: project,
      files: [lcov],
      flags: flag,
      disableSearch: true,
    })),
  ]);
  assert.ok(ordinary.jobs.some((job) => job.id === "browser-codecov"));

  const validateJob = parseWorkflowDefinition(REUSABLE_CI).jobs.find((job) => job.id === "validate");
  const retained = validateJob.steps.find((step) => step.name === "Retain coverage evidence");
  const browserJob = parseWorkflowDefinition(REUSABLE_CI).jobs.find((job) => job.id === "browser-codecov");
  const download = browserJob.steps.find((step) => step.name === "Download retained coverage evidence");
  const restore = browserJob.steps.find((step) => step.name === "Restore workspace-relative coverage evidence");
  const upload = browserJob.steps.find((step) => step.name === "Upload browser coverage to Codecov");
  assert.match(retained.raw, /name: \$\{\{ github\.event\.repository\.name \}\}-coverage-\$\{\{ github\.run_id \}\}/);
  assert.match(download.raw, /name: \$\{\{ github\.event\.repository\.name \}\}-coverage-\$\{\{ github\.run_id \}\}/);
  assert.match(restore.raw, /BROWSER_LCOV_PATH: \$\{\{ matrix\.upload\.lcov \}\}/);
  assert.match(restore.raw, /browser LCOV was not restored at its requested path/);
  assert.match(upload.raw, /^          files: \$\{\{ matrix\.upload\.lcov \}\}$/m);
  assert.match(upload.raw, /^          flags: e2e-\$\{\{ matrix\.upload\.project \}\}$/m);
  assert.match(upload.raw, /^          disable_search: true$/m);
  assert.doesNotMatch(upload.raw, /inputs\.coverage-(?:files|flags)/);
});

test("restoring every retained report cannot broaden an explicit Codecov upload", () => {
  const scenario = fixture("browser-ci.json");
  const rendered = renderCiContract(REUSABLE_CI, scenario);
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-codecov-isolation-"));
  const sourceWorkspace = resolve(directory, "source-workspace");
  const restoredWorkspace = resolve(directory, "restored-workspace");
  const runnerTemp = resolve(directory, "runner-temp");
  try {
    mkdirSync(sourceWorkspace, { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    for (const retainedPath of rendered.retainedCoveragePaths) {
      const destination = resolve(sourceWorkspace, retainedPath);
      if (retainedPath.includes("test-results/") || retainedPath.includes("coverage/e2e/raw/")) {
        mkdirSync(destination, { recursive: true });
        writeFileSync(resolve(destination, "evidence.txt"), `${retainedPath}\n`);
      } else {
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, `${retainedPath}\n`);
      }
    }

    const staged = runWorkflowPythonStep("Stage workspace-relative coverage evidence", {
      GITHUB_OUTPUT: resolve(directory, "github-output"),
      GITHUB_WORKSPACE: sourceWorkspace,
      RETAINED_COVERAGE_PATHS_JSON: JSON.stringify(rendered.retainedCoveragePaths),
      RUNNER_TEMP: runnerTemp,
    });
    assert.equal(staged.status, 0, staged.stderr);
    const stagingRoot = resolve(runnerTemp, "groovemap-coverage-artifact");
    const downloadRoot = resolve(runnerTemp, "groovemap-coverage-download");
    mkdirSync(downloadRoot, { recursive: true });
    cpSync(resolve(stagingRoot, "manifest.json"), resolve(downloadRoot, "manifest.json"));
    cpSync(resolve(stagingRoot, "workspace"), resolve(downloadRoot, "workspace"), { recursive: true });
    mkdirSync(restoredWorkspace, { recursive: true });

    const restored = runWorkflowPythonStep("Restore workspace-relative coverage evidence", {
      BROWSER_LCOV_PATH: "coverage/e2e/chromium/lcov.info",
      GITHUB_WORKSPACE: restoredWorkspace,
      RUNNER_TEMP: runnerTemp,
    });
    assert.equal(restored.status, 0, restored.stderr);
    for (const retainedPath of rendered.retainedCoveragePaths) {
      assert.equal(existsSync(resolve(restoredWorkspace, retainedPath)), true, retainedPath);
    }

    assert.deepEqual(rendered.codecovUploads[0].files, [
      "coverage.xml",
      "explore/coverage/lcov.info",
      "coverage/e2e/lcov.info",
    ]);
    assert.equal(rendered.codecovUploads[0].disableSearch, true);
    for (const upload of rendered.codecovUploads.slice(1)) {
      assert.deepEqual(upload.files, [`coverage/e2e/${upload.scope}/lcov.info`]);
      assert.equal(upload.flags, `e2e-${upload.scope}`);
      assert.equal(upload.disableSearch, true);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("nested-only artifact roundtrip restores the browser LCOV at its exact requested path", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-coverage-roundtrip-"));
  const sourceWorkspace = resolve(directory, "source-workspace");
  const restoredWorkspace = resolve(directory, "restored-workspace");
  const runnerTemp = resolve(directory, "runner-temp");
  const output = resolve(directory, "github-output");
  const retainedPaths = [
    "coverage/unit.xml",
    "coverage/e2e/chromium/lcov.info",
    "coverage/e2e/chromium/results",
  ];
  try {
    mkdirSync(resolve(sourceWorkspace, "coverage/e2e/chromium/results"), { recursive: true });
    writeFileSync(resolve(sourceWorkspace, "coverage/unit.xml"), "<coverage/>\n");
    writeFileSync(resolve(sourceWorkspace, "coverage/e2e/chromium/lcov.info"), "TN:\n");
    writeFileSync(resolve(sourceWorkspace, "coverage/e2e/chromium/results/trace.txt"), "trace\n");
    mkdirSync(runnerTemp, { recursive: true });

    const staged = runWorkflowPythonStep("Stage workspace-relative coverage evidence", {
      GITHUB_OUTPUT: output,
      GITHUB_WORKSPACE: sourceWorkspace,
      RETAINED_COVERAGE_PATHS_JSON: JSON.stringify(retainedPaths),
      RUNNER_TEMP: runnerTemp,
    });
    assert.equal(staged.status, 0, staged.stderr);
    const stagingRoot = resolve(runnerTemp, "groovemap-coverage-artifact");
    const manifest = JSON.parse(readFileSync(resolve(stagingRoot, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.retained_paths, retainedPaths);
    assert.deepEqual(manifest.archived_paths, retainedPaths);

    const downloadRoot = resolve(runnerTemp, "groovemap-coverage-download");
    mkdirSync(downloadRoot, { recursive: true });
    // upload-artifact archives the contents of its single directory input, not that root itself.
    cpSync(resolve(stagingRoot, "manifest.json"), resolve(downloadRoot, "manifest.json"));
    cpSync(resolve(stagingRoot, "workspace"), resolve(downloadRoot, "workspace"), { recursive: true });
    mkdirSync(restoredWorkspace, { recursive: true });

    const restored = runWorkflowPythonStep("Restore workspace-relative coverage evidence", {
      BROWSER_LCOV_PATH: "coverage/e2e/chromium/lcov.info",
      GITHUB_WORKSPACE: restoredWorkspace,
      RUNNER_TEMP: runnerTemp,
    });
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(readFileSync(resolve(restoredWorkspace, "coverage/e2e/chromium/lcov.info"), "utf8"), "TN:\n");
    assert.equal(readFileSync(resolve(restoredWorkspace, "coverage/unit.xml"), "utf8"), "<coverage/>\n");
    assert.equal(
      readFileSync(resolve(restoredWorkspace, "coverage/e2e/chromium/results/trace.txt"), "utf8"),
      "trace\n",
    );
    assert.equal(existsSync(resolve(restoredWorkspace, "e2e/chromium/lcov.info")), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("coverage artifact staging and restore fail closed on symlink traversal and collisions", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-coverage-safety-"));
  const sourceWorkspace = resolve(directory, "source-workspace");
  const restoredWorkspace = resolve(directory, "restored-workspace");
  const runnerTemp = resolve(directory, "runner-temp");
  try {
    mkdirSync(resolve(sourceWorkspace, "coverage"), { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    writeFileSync(resolve(directory, "outside.info"), "TN:\n");
    symlinkSync(resolve(directory, "outside.info"), resolve(sourceWorkspace, "coverage/lcov.info"));
    const unsafeStage = runWorkflowPythonStep("Stage workspace-relative coverage evidence", {
      GITHUB_OUTPUT: resolve(directory, "unsafe-output"),
      GITHUB_WORKSPACE: sourceWorkspace,
      RETAINED_COVERAGE_PATHS_JSON: JSON.stringify(["coverage/lcov.info"]),
      RUNNER_TEMP: runnerTemp,
    });
    assert.notEqual(unsafeStage.status, 0);
    assert.match(unsafeStage.stderr, /must not traverse symlinks/);

    rmSync(sourceWorkspace, { recursive: true, force: true });
    mkdirSync(resolve(sourceWorkspace, "coverage"), { recursive: true });
    writeFileSync(resolve(sourceWorkspace, "coverage/lcov.info"), "TN:\n");
    const safeStage = runWorkflowPythonStep("Stage workspace-relative coverage evidence", {
      GITHUB_OUTPUT: resolve(directory, "safe-output"),
      GITHUB_WORKSPACE: sourceWorkspace,
      RETAINED_COVERAGE_PATHS_JSON: JSON.stringify(["coverage/lcov.info"]),
      RUNNER_TEMP: runnerTemp,
    });
    assert.equal(safeStage.status, 0, safeStage.stderr);
    const stagingRoot = resolve(runnerTemp, "groovemap-coverage-artifact");
    const downloadRoot = resolve(runnerTemp, "groovemap-coverage-download");
    mkdirSync(downloadRoot, { recursive: true });
    cpSync(resolve(stagingRoot, "manifest.json"), resolve(downloadRoot, "manifest.json"));
    cpSync(resolve(stagingRoot, "workspace"), resolve(downloadRoot, "workspace"), { recursive: true });

    mkdirSync(resolve(restoredWorkspace, "coverage"), { recursive: true });
    const collision = runWorkflowPythonStep("Restore workspace-relative coverage evidence", {
      BROWSER_LCOV_PATH: "coverage/lcov.info",
      GITHUB_WORKSPACE: restoredWorkspace,
      RUNNER_TEMP: runnerTemp,
    });
    assert.notEqual(collision.status, 0);
    assert.match(collision.stderr, /collides with workspace path/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("keeps callers without browser coverage backward compatible", () => {
  for (const name of ["python-ci.json", "rust-ci.json", "node-ci.json", "container-ci.json"]) {
    const rendered = renderCiContract(REUSABLE_CI, fixture(name));
    assert.deepEqual(rendered.issues, [], name);
    assert.deepEqual(rendered.browserUploads, [], name);
    assert.deepEqual(rendered.browserArtifactPaths, [], name);
    assert.deepEqual(rendered.browserLcovPaths, [], name);
    assert.deepEqual(rendered.retainedCoveragePaths, rendered.coverageArtifactPaths, name);
    assert.ok(!rendered.jobs.some((job) => job.id === "browser-codecov"), name);
  }
});

const E2E_STEPS = [
  "Install browser dependencies",
  "Instrument browser JavaScript",
  "Run browser end-to-end tests",
  "Run E2E post-processing and teardown",
];

function jobStep(jobId, stepName) {
  const job = parseWorkflowDefinition(REUSABLE_CI).jobs.find((candidate) => candidate.id === jobId);
  assert.ok(job, `${jobId} must be present`);
  const step = job.steps.find((candidate) => candidate.name === stepName);
  assert.ok(step, `${jobId} must contain ${stepName}`);
  return step;
}

function stepBash(jobId, stepName) {
  const match = jobStep(jobId, stepName).raw.match(/        run: \|\n([\s\S]*)/);
  assert.ok(match, `${stepName} must contain one inline Bash program`);
  return match[1].split("\n").map((line) => line.slice(10)).join("\n");
}

function runStepBash(jobId, stepName, environment) {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-step-bash-"));
  const output = resolve(directory, "github-output");
  try {
    const result = spawnSync("bash", [...GITHUB_BASH, stepBash(jobId, stepName)], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: output, ...environment },
    });
    return { ...result, output: existsSync(output) ? readFileSync(output, "utf8") : "" };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function runRequiredResult(environment) {
  return runStepBash("result", "Enforce complete validation result", {
    VALIDATION_RESULT: "success",
    BROWSER_E2E_RESULT: "skipped",
    BROWSER_CODECOV_RESULT: "skipped",
    IMAGE_ARM64_RESULT: "skipped",
    PLATFORMS: "linux/amd64",
    BROWSER_COVERAGE_MAPPING: "",
    UPLOAD_CODECOV: "false",
    E2E_MATRIX: "false",
    ...environment,
  }).status;
}

function runProjectEvidence(entry, environment = {}) {
  return runStepBash("browser-e2e", "Resolve browser project evidence", {
    E2E_COMMAND: "just e2e-run",
    E2E_POST_COMMAND: "just e2e-post",
    BROWSER_PROJECT: entry.project,
    BROWSER_LCOV_PATH: entry.lcov,
    BROWSER_ARTIFACT_PATHS_JSON: JSON.stringify(entry.artifacts),
    ...environment,
  });
}

test("without e2e-matrix every caller keeps E2E inside Required validation and renders no project jobs", () => {
  for (const name of ["python-ci.json", "rust-ci.json", "node-ci.json", "container-ci.json", "browser-ci.json"]) {
    const rendered = renderCiContract(REUSABLE_CI, fixture(name));
    assert.deepEqual(rendered.issues, [], name);
    assert.equal(rendered.inputs["e2e-matrix"], false, name);
    assert.deepEqual(rendered.browserE2eRuns, [], name);
    assert.ok(!rendered.jobs.some((job) => job.id === "browser-e2e"), name);
  }
  const browser = renderCiContract(REUSABLE_CI, fixture("browser-ci.json"));
  const validateSteps = browser.jobs.find((job) => job.id === "validate").steps;
  for (const step of E2E_STEPS) assert.ok(validateSteps.includes(step), step);
  assert.deepEqual(browser.jobs.find((job) => job.id === "browser-codecov").steps.slice(0, 3), [
    "Require validate commit metadata",
    "Download retained coverage evidence",
    "Restore workspace-relative coverage evidence",
  ]);
});

test("e2e-matrix runs each browser project in its own job and keeps every other gate in Required validation", () => {
  const scenario = fixture("browser-e2e-matrix-ci.json");
  const matrix = renderCiContract(REUSABLE_CI, scenario);
  const dependencyUpdate = renderCiContract(REUSABLE_CI, { ...scenario, actor: "dependabot[bot]" });
  const inline = renderCiContract(REUSABLE_CI, { ...scenario, inputs: { ...scenario.inputs, "e2e-matrix": false } });
  assert.deepEqual(matrix.issues, []);
  assert.deepEqual(dependencyUpdate.jobs, matrix.jobs);

  const steps = (rendered, id) => rendered.jobs.find((job) => job.id === id)?.steps;
  assert.deepEqual(
    steps(matrix, "validate"),
    steps(inline, "validate").filter((step) => !E2E_STEPS.includes(step)),
  );
  assert.ok(steps(matrix, "validate").includes("Reject committed bytecode and local home paths"));
  assert.deepEqual(steps(matrix, "browser-e2e"), [
    "Resolve browser project evidence",
    "Check out repository",
    "Set up pinned repository tools",
    "Install locked dependencies",
    ...E2E_STEPS,
    "Stage workspace-relative coverage evidence",
    "Retain browser project evidence",
    "Require declared coverage reports",
  ]);
  assert.equal(matrix.jobs.find((job) => job.id === "browser-e2e").needs, "");
  assert.deepEqual(steps(matrix, "browser-codecov").slice(0, 3), [
    "Require validate commit metadata",
    "Download browser project evidence",
    "Restore workspace-relative coverage evidence",
  ]);
  assert.equal(matrix.jobs.find((job) => job.id === "browser-codecov").needs, "[validate, browser-e2e]");
  assert.equal(matrix.jobs.find((job) => job.id === "result").needs, "[validate, browser-e2e, browser-codecov, image-arm64]");

  const mapping = JSON.parse(scenario.inputs["browser-coverage-mapping"]);
  assert.deepEqual(
    matrix.browserE2eRuns,
    mapping.map(({ project, lcov, artifacts }) => ({ project, retainedPaths: [lcov, ...artifacts] })),
  );
  assert.deepEqual(matrix.codecovUploads.slice(1), inline.codecovUploads.slice(1));
  assert.deepEqual(matrix.codecovUploads[0].files, ["coverage.xml", "explore/coverage/lcov.info"]);

  const retain = jobStep("browser-e2e", "Retain browser project evidence");
  const download = jobStep("browser-codecov", "Download browser project evidence");
  assert.match(retain.raw, /name: \$\{\{ github\.event\.repository\.name \}\}-e2e-\$\{\{ matrix\.browser\.project \}\}-\$\{\{ github\.run_id \}\}/);
  assert.match(download.raw, /name: \$\{\{ github\.event\.repository\.name \}\}-e2e-\$\{\{ matrix\.upload\.project \}\}-\$\{\{ github\.run_id \}\}/);
  const job = parseWorkflowDefinition(REUSABLE_CI).jobs.find((candidate) => candidate.id === "browser-e2e");
  assert.match(job.raw, /^    timeout-minutes: \$\{\{ inputs\.timeout-minutes /m);
  assert.match(job.raw, /^      fail-fast: false$/m);
  assert.match(job.raw, /^    env:\n      E2E_PROJECT: \$\{\{ matrix\.browser\.project \}\}$/m);
});

test("e2e-matrix fails closed without a browser mapping in the model and the interface runtime", () => {
  const scenario = fixture("browser-e2e-matrix-ci.json");
  const unmapped = { ...scenario.inputs, "browser-coverage-mapping": "" };
  assert.ok(
    renderCiContract(REUSABLE_CI, { ...scenario, inputs: unmapped }).issues.includes(
      "browser-coverage-mapping is required when e2e-matrix is enabled",
    ),
  );

  const environment = {
    LANGUAGE: "mixed",
    RUST_COMPILER_CACHE: "auto",
    SETUP_COMMAND: "just setup",
    CHECK_COMMAND: "just check",
    COVERAGE_COMMAND: "just coverage",
    AUDIT_COMMAND: "just audit",
    LICENSE_COMMAND: "just license-check",
    SECRET_SCAN_COMMAND: "just secret-scan",
    PACKAGE_COMMAND: "just build",
    INSTALL_COMMAND: "just install-check",
    PLATFORMS: "linux/amd64",
    COVERAGE_FILES: "coverage.xml",
    BROWSER_COVERAGE_MAPPING: scenario.inputs["browser-coverage-mapping"],
    E2E_SETUP_COMMAND: "",
    E2E_INSTRUMENT_COMMAND: "",
    E2E_COMMAND: "just e2e-run",
    E2E_POST_COMMAND: "just e2e-post",
    E2E_MATRIX: "true",
    REQUIRES_PRIVATE_LIBRARY: "false",
    EVENT_NAME: "pull_request",
  };
  const interfaceStep = "Validate interface and fail closed";
  assert.equal(runStepBash("validate", interfaceStep, environment).status, 0);
  assert.equal(runStepBash("validate", interfaceStep, { ...environment, E2E_MATRIX: "false" }).status, 0);
  const rejected = runStepBash("validate", interfaceStep, {
    ...environment,
    BROWSER_COVERAGE_MAPPING: "",
    E2E_COMMAND: "",
    E2E_POST_COMMAND: "",
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stdout, /browser-coverage-mapping is required when e2e-matrix is enabled/);
});

test("Required result fails when any browser project job fails and expects no project jobs by default", () => {
  assert.equal(runRequiredResult({}), 0);
  assert.notEqual(runRequiredResult({ BROWSER_E2E_RESULT: "success" }), 0);
  assert.notEqual(runRequiredResult({ VALIDATION_RESULT: "failure" }), 0);

  const matrix = { E2E_MATRIX: "true", BROWSER_E2E_RESULT: "success" };
  assert.equal(runRequiredResult(matrix), 0);
  for (const result of ["failure", "cancelled", "skipped"]) {
    assert.notEqual(runRequiredResult({ ...matrix, BROWSER_E2E_RESULT: result }), 0, result);
  }
  assert.notEqual(runRequiredResult({ ...matrix, VALIDATION_RESULT: "failure" }), 0);

  const uploaded = {
    ...matrix,
    UPLOAD_CODECOV: "true",
    BROWSER_COVERAGE_MAPPING: fixture("browser-e2e-matrix-ci.json").inputs["browser-coverage-mapping"],
  };
  assert.equal(runRequiredResult({ ...uploaded, BROWSER_CODECOV_RESULT: "success" }), 0);
  assert.notEqual(runRequiredResult({ ...uploaded, BROWSER_CODECOV_RESULT: "failure" }), 0);
});

test("platforms adds a native arm64 image job beside validate only for a caller that asks for it", () => {
  for (const name of readdirSync(FIXTURE_ROOT).filter((file) => file.endsWith("-ci.json"))) {
    const rendered = renderCiContract(REUSABLE_CI, fixture(name));
    assert.equal(rendered.inputs.platforms, "linux/amd64", name);
    assert.ok(!rendered.jobs.some((job) => job.id === "image-arm64"), name);
  }
  const scenario = fixture("container-ci-arm64.json");
  const rendered = renderCiContract(REUSABLE_CI, scenario);
  assert.deepEqual(rendered.issues, []);
  const job = (id, from = rendered) => from.jobs.find((candidate) => candidate.id === id);
  assert.equal(job("image-arm64").needs, "");
  assert.deepEqual(job("image-arm64").steps, [
    "Verify native arm64 runner",
    "Check out repository",
    "Set up pinned repository tools",
    "Install locked dependencies",
    "Build and inspect local container",
  ]);
  assert.equal(job("result").needs, "[validate, browser-e2e, browser-codecov, image-arm64]");
  assert.deepEqual(job("validate"), job("validate", renderCiContract(REUSABLE_CI, fixture("container-ci.json"))));
  assert.equal(job("validate").name, "Required validation");
  assert.equal(job("result").name, "Required result");

  const credentialed = renderCiContract(REUSABLE_CI, {
    ...scenario,
    inputs: { ...scenario.inputs, "requires-private-library": true, "private-library-revision": "0".repeat(40) },
  });
  assert.deepEqual(job("image-arm64", credentialed).steps.filter((step) => /private/i.test(step)), [
    "Mint private-library token",
    "Check out pinned private library",
    "Authorize private Git dependencies",
    "Remove private Git credentials",
  ]);
  assert.match(REUSABLE_CI, /^      arm64-runner:\n(?:        .*\n)*?        default: ubuntu-24\.04-arm\n/m);
});

test("reusable CI accepts only the two platforms values and needs an image-command for arm64", () => {
  const scenario = fixture("container-ci-arm64.json");
  const both = "linux/amd64,linux/arm64";
  assert.equal(runInterface({ PLATFORMS: both, IMAGE_COMMAND: "just image" }).status, 0);
  assert.equal(runInterface({ PLATFORMS: "linux/amd64", IMAGE_COMMAND: "" }).status, 0);
  const cases = [
    ...["", "linux/arm64", "linux/arm64,linux/amd64", "linux/amd64, linux/arm64", "linux/amd64,linux/riscv64"].map(
      (platforms) => [platforms, "just image", "platforms must be linux/amd64 or linux/amd64,linux/arm64"],
    ),
    [both, "", "image-command is required when platforms includes linux/arm64"],
    [both, " \n", "image-command is required when platforms includes linux/arm64"],
  ];
  for (const [platforms, command, message] of cases) {
    const label = JSON.stringify([platforms, command]);
    const rejected = runInterface({ PLATFORMS: platforms, IMAGE_COMMAND: command });
    assert.notEqual(rejected.status, 0, label);
    assert.ok(rejected.stdout.includes(`::error::${message}`), label);
    const inputs = { ...scenario.inputs, platforms, "image-command": command };
    assert.ok(renderCiContract(REUSABLE_CI, { ...scenario, inputs }).issues.includes(message), label);
  }
});

test("Required result needs the arm64 image build exactly when the caller asked for it", () => {
  const asked = { PLATFORMS: "linux/amd64,linux/arm64" };
  assert.equal(runRequiredResult({ ...asked, IMAGE_ARM64_RESULT: "success" }), 0);
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    assert.notEqual(runRequiredResult({ ...asked, IMAGE_ARM64_RESULT: result }), 0, result);
  }
  assert.notEqual(runRequiredResult({ ...asked, IMAGE_ARM64_RESULT: "success", VALIDATION_RESULT: "failure" }), 0);
  assert.equal(runRequiredResult({ IMAGE_ARM64_RESULT: "skipped" }), 0);
  for (const result of ["success", "failure", "cancelled"]) {
    assert.notEqual(runRequiredResult({ IMAGE_ARM64_RESULT: result }), 0, result);
  }
});

test("the arm64 image job refuses any runner but native Linux ARM64", () => {
  const run = (os, arch) => runStepBash("image-arm64", "Verify native arm64 runner", {
    RUNNER_OPERATING_SYSTEM: os,
    RUNNER_ARCHITECTURE: arch,
  });
  assert.equal(run("Linux", "ARM64").status, 0);
  for (const [os, arch] of [["Linux", "X64"], ["macOS", "ARM64"], ["Linux", ""]]) {
    const rejected = run(os, arch);
    assert.notEqual(rejected.status, 0, `${os} ${arch}`);
    assert.match(rejected.stdout, /::error::linux\/arm64 must build on a native Linux ARM64 runner/);
  }
});

test("rejects an arm64 image job that emulates, publishes, waits, or drifts from validate", () => {
  const path = ".github/workflows/reusable-ci.yml";
  const start = REUSABLE_CI.indexOf("  image-arm64:\n");
  const end = REUSABLE_CI.indexOf("  browser-codecov:\n");
  const inJob = (from, to) => REUSABLE_CI.slice(0, start) + REUSABLE_CI.slice(start, end).replace(from, to) + REUSABLE_CI.slice(end);
  const runsOn = "    runs-on: ${{ inputs.arm64-runner }}\n";
  for (const [source, expected] of [
    [inJob(runsOn, "    runs-on: ${{ inputs.runner }}\n"), "inputs.arm64-runner"],
    [inJob(runsOn, `    needs: validate\n${runsOn}`), "job image-arm64 must need exactly nothing"],
    [inJob(runsOn, `    permissions:\n      packages: write\n${runsOn}`), "must keep the workflow's contents: read permissions"],
    [inJob(" && inputs.image-command != ''", ""), "job image-arm64 must run with exactly"],
    [inJob(/    timeout-minutes: .*\n/, "    timeout-minutes: 45\n"), "job image-arm64 must take its timeout"],
    [inJob("- name: Verify native arm64 runner", "- name: Look at the runner"), "missing the required step: Verify native arm64 runner"],
    [inJob("- name: Check out repository", "- name: Emulate\n        run: docker run tonistiigi/binfmt\n\n      - name: Check out repository"), "must not emulate"],
    [inJob("persist-credentials: false", "persist-credentials: true"), "Check out repository must be identical to the validate step"],
    [inJob("repositories: python-libraries", "repositories: python-libraries,infra"), "Mint private-library token must be identical"],
    [inJob("run: ${{ inputs.image-command }}", "run: ${{ inputs.image-command }} --push"), "must run exactly ${{ inputs.image-command }}"],
    [REUSABLE_CI.replace(", image-arm64]", "]"), "job result must need exactly"],
    [REUSABLE_CI.replace('test "${IMAGE_ARM64_RESULT}" = success', "true"), "IMAGE_ARM64_RESULT"],
  ]) {
    assert.notEqual(source, REUSABLE_CI, expected);
    assert.ok(workflowContractIssues(path, source).some((issue) => issue.includes(expected)), expected);
  }
});

test("each browser project job retains only its own LCOV and failure paths and rejects unsafe entries", () => {
  const mapping = JSON.parse(fixture("browser-e2e-matrix-ci.json").inputs["browser-coverage-mapping"]);
  const modelled = renderCiContract(REUSABLE_CI, fixture("browser-e2e-matrix-ci.json")).browserE2eRuns;
  for (const [index, entry] of mapping.entries()) {
    const resolved = runProjectEvidence(entry);
    assert.equal(resolved.status, 0, resolved.stderr);
    assert.deepEqual(jsonOutput(resolved.output, "retained-coverage-paths-json"), modelled[index].retainedPaths);
  }
  const overlapping = { ...mapping[0], artifacts: [mapping[0].lcov, "test-results/chromium"] };
  assert.deepEqual(
    jsonOutput(runProjectEvidence(overlapping).output, "retained-coverage-paths-json"),
    [mapping[0].lcov, "test-results/chromium"],
  );

  const valid = mapping[0];
  for (const entry of [
    { ...valid, project: "Chromium" },
    { ...valid, project: "chromium/../firefox" },
    { ...valid, lcov: "coverage/e2e/*/lcov.info" },
    { ...valid, lcov: "/coverage/e2e/chromium/lcov.info" },
    { ...valid, lcov: "coverage/e2e/chromium/lcov.json" },
    { ...valid, artifacts: [] },
    { ...valid, artifacts: ["!test-results/chromium"] },
    { ...valid, artifacts: ["test-results/../firefox"] },
    { ...valid, artifacts: ["test-results/chromium", "test-results/chromium"] },
  ]) {
    assert.notEqual(runProjectEvidence(entry).status, 0, JSON.stringify(entry));
  }
  assert.notEqual(runProjectEvidence(valid, { E2E_COMMAND: " " }).status, 0);
  assert.notEqual(runProjectEvidence(valid, { E2E_POST_COMMAND: "" }).status, 0);
});

test("a browser project artifact roundtrip restores that project's LCOV for its Codecov upload", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-project-roundtrip-"));
  const sourceWorkspace = resolve(directory, "source-workspace");
  const restoredWorkspace = resolve(directory, "restored-workspace");
  const runnerTemp = resolve(directory, "runner-temp");
  const output = resolve(directory, "github-output");
  const entry = JSON.parse(fixture("browser-e2e-matrix-ci.json").inputs["browser-coverage-mapping"])[1];
  try {
    mkdirSync(resolve(sourceWorkspace, "test-results/firefox"), { recursive: true });
    mkdirSync(resolve(sourceWorkspace, "coverage/e2e/firefox"), { recursive: true });
    writeFileSync(resolve(sourceWorkspace, entry.lcov), "TN:\n");
    writeFileSync(resolve(sourceWorkspace, "test-results/firefox/pytest.log"), "passed\n");
    mkdirSync(runnerTemp, { recursive: true });

    const resolved = runProjectEvidence(entry);
    assert.equal(resolved.status, 0, resolved.stderr);
    const stageProgram = jobStep("browser-e2e", "Stage workspace-relative coverage evidence").raw
      .match(/          python3 - <<'PY'\n([\s\S]*?)\n          PY/)[1]
      .split("\n")
      .map((line) => line.slice(10))
      .join("\n");
    assert.equal(stageProgram, inlinePythonForStep("Stage workspace-relative coverage evidence"));
    const staged = spawnSync("python3", ["-c", stageProgram], {
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: output,
        GITHUB_WORKSPACE: sourceWorkspace,
        RETAINED_COVERAGE_PATHS_JSON: JSON.stringify(jsonOutput(resolved.output, "retained-coverage-paths-json")),
        RUNNER_TEMP: runnerTemp,
      },
    });
    assert.equal(staged.status, 0, staged.stderr);
    const stagingRoot = resolve(runnerTemp, "groovemap-coverage-artifact");
    const manifest = JSON.parse(readFileSync(resolve(stagingRoot, "manifest.json"), "utf8"));
    assert.deepEqual(manifest.archived_paths, [entry.lcov, "test-results/firefox"]);

    const downloadRoot = resolve(runnerTemp, "groovemap-coverage-download");
    mkdirSync(downloadRoot, { recursive: true });
    cpSync(resolve(stagingRoot, "manifest.json"), resolve(downloadRoot, "manifest.json"));
    cpSync(resolve(stagingRoot, "workspace"), resolve(downloadRoot, "workspace"), { recursive: true });
    mkdirSync(restoredWorkspace, { recursive: true });
    const restored = runWorkflowPythonStep("Restore workspace-relative coverage evidence", {
      BROWSER_LCOV_PATH: entry.lcov,
      GITHUB_WORKSPACE: restoredWorkspace,
      RUNNER_TEMP: runnerTemp,
    });
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(readFileSync(resolve(restoredWorkspace, entry.lcov), "utf8"), "TN:\n");
    assert.equal(readFileSync(resolve(restoredWorkspace, "test-results/firefox/pytest.log"), "utf8"), "passed\n");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects an e2e-matrix wiring that drops a project, its evidence, or its timeout", () => {
  const path = ".github/workflows/reusable-ci.yml";
  assert.deepEqual(workflowContractIssues(path, REUSABLE_CI), []);
  const matrixStart = REUSABLE_CI.indexOf("  browser-e2e:\n");
  const matrixEnd = REUSABLE_CI.indexOf("  browser-codecov:\n");
  const inMatrix = (from, to) =>
    REUSABLE_CI.slice(0, matrixStart) + REUSABLE_CI.slice(matrixStart, matrixEnd).replace(from, to) + REUSABLE_CI.slice(matrixEnd);
  const cases = [
    [
      REUSABLE_CI.replace(
        "if: inputs.e2e-command != '' && !inputs.e2e-matrix",
        "if: inputs.e2e-command != ''",
      ),
      "Run browser end-to-end tests must run with exactly",
    ],
    [
      inMatrix(
        "if: always() && inputs.e2e-post-command != ''\n",
        "if: always() && inputs.e2e-post-command != '' && !inputs.e2e-matrix\n",
      ),
      "Run E2E post-processing and teardown must run with exactly",
    ],
    [
      inMatrix("if: always() && steps.project-evidence.outcome == 'success'", "if: success()"),
      "Stage workspace-relative coverage evidence must run with exactly",
    ],
    [
      inMatrix(/    timeout-minutes: .*\n/, ""),
      "job browser-e2e must take its timeout from the timeout-minutes input",
    ],
    [
      inMatrix(/    timeout-minutes: .*\n/, "    timeout-minutes: 45\n"),
      "job browser-e2e must take its timeout from the timeout-minutes input",
    ],
    [inMatrix("    runs-on: ${{ inputs.runner }}\n", "    needs: validate\n    runs-on: ${{ inputs.runner }}\n"), "must not wait"],
    [inMatrix("      fail-fast: false\n", ""), "fail-fast: false"],
    [inMatrix("raise SystemExit(\"none of the declared", "raise SystemExit(\"no declared"), "same program as validate"],
    [REUSABLE_CI.replace("test \"${BROWSER_E2E_RESULT}\" = success", "true"), "BROWSER_E2E_RESULT"],
    [REUSABLE_CI.replace("    needs: [validate, browser-e2e]\n", "    needs: validate\n"), "needs: [validate, browser-e2e]"],
    [
      REUSABLE_CI.replace("if: success() && inputs.e2e-matrix", "if: success()"),
      "Download browser project evidence must run with exactly",
    ],
  ];
  for (const [source, expected] of cases) {
    assert.notEqual(source, REUSABLE_CI, expected);
    assert.ok(
      workflowContractIssues(path, source).some((issue) => issue.includes(expected)),
      `${expected}: ${workflowContractIssues(path, source).join("; ")}`,
    );
  }
});

function runRequireReports(files, environment, contents = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-require-reports-"));
  try {
    for (const file of files) {
      mkdirSync(dirname(resolve(directory, file)), { recursive: true });
      writeFileSync(resolve(directory, file), contents[file] ?? (file.endsWith(".xml") ? "<coverage/>\n" : "TN:\nSF:src/app.js\nDA:1,1\nend_of_record\n"));
    }
    return runWorkflowPythonStep("Require declared coverage reports", {
      BROWSER_COVERAGE_MAPPING: "",
      BROWSER_REPORTS_DUE: "false",
      GITHUB_WORKSPACE: directory,
      ...environment,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const missingReports = (result) =>
  [...result.stdout.matchAll(/^::error::declared coverage report was not produced: (.*)$/gm)].map((match) => match[1]);

test("fails when any declared coverage report is absent after a successful coverage command", () => {
  const declared = ["coverage.xml", "coverage/unit.info", "explore/coverage/lcov.info"];
  const interfaceRun = runInterfaceRuntime({ coverageFiles: `${declared.join("\n")}\n` });
  assert.equal(interfaceRun.status, 0, interfaceRun.stderr);
  const REQUIRED_REPORTS = interfaceRun.output.match(/^codecov-files=(.*)$/m)[1];

  const partial = runRequireReports(["coverage/unit.info"], { REQUIRED_REPORTS });
  assert.notEqual(partial.status, 0);
  assert.deepEqual(missingReports(partial), ["coverage.xml", "explore/coverage/lcov.info"]);

  const complete = runRequireReports(declared, { REQUIRED_REPORTS });
  assert.equal(complete.status, 0, complete.stdout + complete.stderr);

  const directory = runRequireReports(["coverage.xml/placeholder"], { REQUIRED_REPORTS: "coverage.xml" });
  assert.deepEqual(missingReports(directory), ["coverage.xml"]);
  assert.notEqual(runRequireReports([], { REQUIRED_REPORTS: "" }).status, 0);
});

test("fails when a declared coverage report is empty or unparseable", () => {
  for (const [label, file, content] of [
    ["empty lcov", "coverage/unit.info", ""],
    ["empty xml", "coverage.xml", ""],
    ["truncated xml", "coverage.xml", "<coverage><packages>"],
    ["whitespace-only lcov", "coverage/unit.info", " \n\n"],
    ["junk lcov", "coverage/unit.info", "<html>502 Bad Gateway</html>\n"],
    ["TN-only lcov", "coverage/unit.info", "TN:\n"],
    ["SF without end_of_record", "coverage/unit.lcov", "TN:\nSF:src/app.js\nDA:1,1\n"],
    ["non-UTF-8 lcov", "coverage/unit.info", Buffer.from([0xff, 0xfe, 0x80, 0x0a])],
  ]) {
    const result = runRequireReports([file], { REQUIRED_REPORTS: file }, { [file]: content });
    assert.notEqual(result.status, 0, label);
    assert.match(result.stdout, /::error::declared coverage report is empty or unparseable/, label);
  }
  for (const [label, file, content] of [
    ["xml", "coverage.xml", "<coverage><packages/></coverage>\n"],
    ["info", "coverage/unit.info", "TN:\nSF:src/a.js\nDA:1,1\nend_of_record\n"],
    ["lcov", "coverage/unit.lcov", "SF:src/a.js\nend_of_record\n"],
    ["other extension", "coverage/report.json", "{}\n"],
  ]) {
    const result = runRequireReports([file], { REQUIRED_REPORTS: file }, { [file]: content });
    assert.equal(result.status, 0, label + result.stdout + result.stderr);
  }
});

test("requires mapped browser LCOVs once their producers succeed, but never failure artifacts", () => {
  const BROWSER_COVERAGE_MAPPING = fixture("browser-ci.json").inputs["browser-coverage-mapping"];
  const lcovs = JSON.parse(BROWSER_COVERAGE_MAPPING).map((entry) => entry.lcov);
  const environment = { REQUIRED_REPORTS: "coverage.xml", BROWSER_COVERAGE_MAPPING, BROWSER_REPORTS_DUE: "true" };

  const partial = runRequireReports(["coverage.xml", lcovs[0]], environment);
  assert.notEqual(partial.status, 0);
  assert.deepEqual(missingReports(partial), lcovs.slice(1));

  const complete = runRequireReports(["coverage.xml", ...lcovs], environment);
  assert.equal(complete.status, 0, complete.stdout + complete.stderr);

  const notDue = runRequireReports(["coverage.xml"], { ...environment, BROWSER_REPORTS_DUE: "false" });
  assert.equal(notDue.status, 0, notDue.stdout + notDue.stderr);
});

test("rejects edits that switch the declared-report check off", () => {
  const path = ".github/workflows/reusable-ci.yml";
  const cases = [
    ["        id: coverage\n", "", "Generate coverage evidence must keep id: coverage"],
    ["        id: e2e-tests\n", "", "must keep id: e2e-tests"],
    ["        id: e2e-post\n", "", "must keep id: e2e-post"],
    [
      "if: always() && steps.coverage.outcome == 'success'",
      "if: success() && steps.coverage.outcome == 'success'",
      "Require declared coverage reports must run with exactly",
    ],
    [
      "REQUIRED_REPORTS: ${{ steps.interface.outputs.codecov-files }}",
      "REQUIRED_REPORTS: coverage.xml",
      "contract marker is missing: REQUIRED_REPORTS",
    ],
    ["REQUIRED_REPORTS: ${{ matrix.browser.lcov }}", "REQUIRED_REPORTS: coverage.xml", "contract marker is missing: REQUIRED_REPORTS"],
    ["              raise SystemExit(1)\n", "              pass\n", "require reports with the same program"],
  ];
  for (const [from, to, expected] of cases) {
    const source = REUSABLE_CI.replace(from, to);
    assert.notEqual(source, REUSABLE_CI, expected);
    assert.ok(
      workflowContractIssues(path, source).some((issue) => issue.includes(expected)),
      `${expected}: ${workflowContractIssues(path, source).join("; ")}`,
    );
  }
});

test("rejects empty, malformed, globbed, and old multi-flag browser mappings", () => {
  const valid = JSON.parse(fixture("browser-ci.json").inputs["browser-coverage-mapping"]);
  const cases = [
    "[]",
    "not-json",
    JSON.stringify([{ ...valid[0], project: "chromium,firefox" }]),
    JSON.stringify([{ ...valid[0], project: "chromium\nfirefox" }]),
    JSON.stringify([{ ...valid[0], lcov: "coverage/e2e/*/lcov.info" }]),
    JSON.stringify([{ ...valid[0], lcov: "coverage/e2e/chromium/lcov.info\ncoverage/e2e/firefox/lcov.info" }]),
    JSON.stringify([{ ...valid[0], artifacts: ["test-results/**/*"] }]),
    JSON.stringify([{ ...valid[0], lcov: "!coverage/e2e/chromium/lcov.info" }]),
    JSON.stringify([{ ...valid[0], lcov: " !coverage/e2e/chromium/lcov.info" }]),
    JSON.stringify([{ ...valid[0], lcov: "!coverage/e2e/chromium/lcov.info " }]),
    JSON.stringify([{ ...valid[0], artifacts: ["!test-results/chromium"] }]),
    JSON.stringify([{ ...valid[0], artifacts: ["\t!test-results/chromium"] }]),
    JSON.stringify([{ ...valid[0], artifacts: ["!test-results/chromium "] }]),
    JSON.stringify([valid[0], { ...valid[0], project: "firefox" }]),
  ];
  for (const mapping of cases) {
    assert.ok(validateBrowserCoverageMapping(mapping).issues.length > 0, mapping);
    assert.notEqual(runBrowserMappingRuntime(mapping).status, 0, mapping);
  }
});

test("model and runtime reject trailing-slash browser artifact paths while accepting canonical paths", () => {
  const base = JSON.parse(fixture("browser-ci.json").inputs["browser-coverage-mapping"])[0];
  const invalid = JSON.stringify([{ ...base, artifacts: ["test-results/chromium/"] }]);
  const expected = "browser-coverage-mapping entry 0 has a non-explicit failure-artifact path";
  assert.deepEqual(validateBrowserCoverageMapping(invalid).issues, [expected]);

  const runtime = runBrowserMappingRuntime(invalid);
  assert.notEqual(runtime.status, 0);
  assert.equal(runtime.stderr.trim(), expected);

  const valid = JSON.stringify([{
    ...base,
    lcov: "coverage/e2e/chromium/lcov.info",
    artifacts: ["test-results/chromium"],
  }]);
  assert.deepEqual(validateBrowserCoverageMapping(valid).issues, []);
  assert.equal(runBrowserMappingRuntime(valid).status, 0);

  const directoryLikeLcov = JSON.stringify([{ ...base, lcov: "coverage/e2e/chromium/lcov.info/" }]);
  assert.deepEqual(validateBrowserCoverageMapping(directoryLikeLcov).issues, [
    "browser-coverage-mapping entry 0 needs one explicit LCOV file",
  ]);
  assert.equal(
    runBrowserMappingRuntime(directoryLikeLcov).stderr.trim(),
    "browser-coverage-mapping entry 0 needs one explicit LCOV file",
  );
});

test("runtime retains generic reports, all five mapped LCOVs, and mapped failure evidence", () => {
  const mapping = fixture("browser-ci.json").inputs["browser-coverage-mapping"];
  const result = runBrowserMappingRuntime(mapping);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /browser-mapping-valid=true/);
  const retainedPaths = jsonOutput(result.output, "retained-coverage-paths-json");
  assert.deepEqual(retainedPaths.slice(0, 1), ["coverage.xml"]);
  for (const project of ["chromium", "firefox", "webkit", "iphone", "ipad"]) {
    assert.ok(retainedPaths.includes(`coverage/e2e/${project}/lcov.info`), `${project} LCOV must be retained`);
    assert.ok(retainedPaths.includes(`test-results/${project}`), `${project} test results must be retained`);
    assert.ok(retainedPaths.includes(`coverage/e2e/raw/${project}`), `${project} raw coverage must be retained`);
  }
  assert.equal(retainedPaths.length, 16);
});

test("retained-path JSON crosses the workflow output boundary when paths equal the former delimiter", () => {
  const browserMapping = JSON.stringify([{
    project: "chromium",
    lcov: "coverage/e2e/chromium/lcov.info",
    artifacts: ["RETAINED_COVERAGE_PATHS"],
  }]);
  const scenarios = [
    {
      name: "generic",
      coverageFiles: "RETAINED_COVERAGE_PATHS\ncoverage.xml",
      browserMapping: "",
    },
    {
      name: "browser",
      coverageFiles: "coverage.xml",
      browserMapping,
    },
  ];

  for (const scenario of scenarios) {
    const fixtureScenario = fixture("browser-ci.json");
    const rendered = renderCiContract(REUSABLE_CI, {
      ...fixtureScenario,
      inputs: {
        ...fixtureScenario.inputs,
        "browser-coverage-mapping": scenario.browserMapping,
        "coverage-files": scenario.coverageFiles,
      },
    });
    assert.deepEqual(rendered.issues, [], scenario.name);
    assert.ok(rendered.retainedCoveragePaths.includes("RETAINED_COVERAGE_PATHS"), scenario.name);

    const runtime = runInterfaceRuntime({
      browserMapping: scenario.browserMapping,
      coverageFiles: scenario.coverageFiles,
    });
    assert.equal(runtime.status, 0, runtime.stderr);
    assert.doesNotMatch(runtime.output, /<<RETAINED_COVERAGE_PATHS/);
    const retainedPaths = jsonOutput(runtime.output, "retained-coverage-paths-json");
    assert.deepEqual(retainedPaths, rendered.retainedCoveragePaths, scenario.name);

    const directory = mkdtempSync(resolve(tmpdir(), `groovemap-output-boundary-${scenario.name}-`));
    const workspace = resolve(directory, "workspace");
    const runnerTemp = resolve(directory, "runner-temp");
    try {
      mkdirSync(workspace, { recursive: true });
      mkdirSync(runnerTemp, { recursive: true });
      for (const retainedPath of retainedPaths) {
        const destination = resolve(workspace, retainedPath);
        mkdirSync(dirname(destination), { recursive: true });
        writeFileSync(destination, `${retainedPath}\n`);
      }
      const staged = runWorkflowPythonStep("Stage workspace-relative coverage evidence", {
        GITHUB_OUTPUT: resolve(directory, "github-output"),
        GITHUB_WORKSPACE: workspace,
        RETAINED_COVERAGE_PATHS_JSON: JSON.stringify(retainedPaths),
        RUNNER_TEMP: runnerTemp,
      });
      assert.equal(staged.status, 0, staged.stderr);
      const manifest = JSON.parse(
        readFileSync(resolve(runnerTemp, "groovemap-coverage-artifact/manifest.json"), "utf8"),
      );
      assert.deepEqual(manifest.retained_paths, rendered.retainedCoveragePaths, scenario.name);
      assert.ok(manifest.archived_paths.includes("RETAINED_COVERAGE_PATHS"), scenario.name);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test("runtime and model deduplicate overlap while preserving deterministic retained-path order", () => {
  const scenario = fixture("browser-ci.json");
  const firstLcov = "coverage/e2e/chromium/lcov.info";
  const coverageFiles = `coverage.xml\n${firstLcov}`;
  const rendered = renderCiContract(REUSABLE_CI, {
    ...scenario,
    inputs: { ...scenario.inputs, "coverage-files": coverageFiles },
  });
  const result = runInterfaceRuntime({
    browserMapping: scenario.inputs["browser-coverage-mapping"],
    coverageFiles,
  });
  assert.equal(result.status, 0, result.stderr);
  const runtimePaths = jsonOutput(result.output, "retained-coverage-paths-json");
  assert.deepEqual(runtimePaths, rendered.retainedCoveragePaths);
  assert.deepEqual(runtimePaths.slice(0, 4), [
    "coverage.xml",
    firstLcov,
    "test-results/chromium",
    "coverage/e2e/raw/chromium",
  ]);
  assert.equal(runtimePaths.filter((path) => path === firstLcov).length, 1);
  for (const { lcov } of rendered.browserUploads) assert.ok(runtimePaths.includes(lcov), lcov);
});

test("representative container tag release renders repository-named evidence", () => {
  const scenario = fixture("container-release.json");
  const rendered = renderReleaseContract(REUSABLE_RELEASE, scenario);
  assert.deepEqual(rendered.issues, []);
  assert.equal(rendered.artifactName, scenario.expectedArtifactName);
  assert.equal(rendered.imageName, scenario.expectedImageName);
  assert.deepEqual(rendered.evidence, [
    "artifact-provenance",
    "checksums",
    "image-registry-attestation",
    "image-sbom-provenance",
    "legal-notices",
    "sbom",
  ]);
});

test("release artifact variants preserve default names and prevent multi-job collisions", () => {
  const scenario = fixture("container-release.json");
  const defaultRelease = renderReleaseContract(REUSABLE_RELEASE, scenario);
  assert.deepEqual(defaultRelease.issues, []);
  assert.equal(defaultRelease.artifactName, "fixture-container-v1.2.3");

  const primary = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    expectedArtifactName: "fixture-container-v1.2.3-primary",
    inputs: { ...scenario.inputs, "artifact-variant": "primary" },
  });
  const performance = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    expectedArtifactName: "fixture-container-v1.2.3-performance",
    inputs: { ...scenario.inputs, "artifact-variant": "performance" },
  });
  assert.deepEqual(primary.issues, []);
  assert.deepEqual(performance.issues, []);
  assert.notEqual(primary.artifactName, performance.artifactName);

  const defaultRuntime = runReleaseIdentityRuntime();
  const primaryRuntime = runReleaseIdentityRuntime({ artifactVariant: "primary" });
  const performanceRuntime = runReleaseIdentityRuntime({ artifactVariant: "performance" });
  assert.equal(defaultRuntime.status, 0, defaultRuntime.stderr);
  assert.equal(primaryRuntime.status, 0, primaryRuntime.stderr);
  assert.equal(performanceRuntime.status, 0, performanceRuntime.stderr);
  assert.match(defaultRuntime.output, /^artifact-name=fixture-container-v1\.2\.3$/m);
  assert.match(primaryRuntime.output, /^artifact-name=fixture-container-v1\.2\.3-primary$/m);
  assert.match(performanceRuntime.output, /^artifact-name=fixture-container-v1\.2\.3-performance$/m);
});

test("release artifact variants fail closed on unsafe or path-like suffixes", () => {
  const scenario = fixture("container-release.json");
  const invalidVariants = [
    " ",
    "Primary",
    "-primary",
    "primary-",
    "primary--performance",
    "primary_performance",
    "primary.performance",
    "primary/performance",
    "../primary",
    "primary\\performance",
  ];
  for (const artifactVariant of invalidVariants) {
    const rendered = renderReleaseContract(REUSABLE_RELEASE, {
      ...scenario,
      inputs: { ...scenario.inputs, "artifact-variant": artifactVariant },
    });
    assert.ok(
      rendered.issues.includes("artifact variant must be a lowercase hyphen-separated slug"),
      JSON.stringify(artifactVariant),
    );
    const runtime = runReleaseIdentityRuntime({ artifactVariant });
    assert.notEqual(runtime.status, 0, JSON.stringify(artifactVariant));
    assert.match(runtime.stdout, /artifact-variant must be a lowercase hyphen-separated slug/);
  }
});

test("detects each supported private-material pattern without echoing content", () => {
  const samples = [
    [["", "Users", "operator", "workspace"].join("/"), "host-local-path"],
    [["https:/", "10.1.2.3", "api"].join("/"), "private-ip-url"],
    [["https:/", "build.ops.internal"].join("/"), "private-hostname"],
    [["ghp", "abcdefghijklmnop"].join("_"), "github-token"],
    [["customer", "id=customer-123"].join("_"), "customer-record"],
    [["SEV", "1234"].join("-"), "incident-record"],
    [["runbooks", "deploy.md"].join("/"), "private-runbook-path"],
  ];
  for (const [sample, expected] of samples) assert.ok(findExposureIssues(sample).includes(expected));
  assert.deepEqual(findExposureIssues("public synthetic fixture"), []);
});

test("detects dependency ecosystems from repository manifests and workflows", () => {
  const root = resolve("/synthetic");
  const files = [resolve(root, "package.json"), resolve(root, "Dockerfile"), resolve(root, "tofu/main.tf")];
  assert.deepEqual([...detectEcosystems(root, files, "steps:\n  - uses: actions/checkout@revision")].sort(), [
    "docker",
    "github-actions",
    "npm",
    "opentofu",
  ]);
});

test("rejects actor-specific or reduced reusable CI gates", () => {
  const unsafe = `
on:
  workflow_call:
jobs:
  validate:
    if: github.actor != 'dependabot[bot]'
    steps:
      - run: fallback-command
`;
  const issues = workflowContractIssues(".github/workflows/reusable-ci.yml", unsafe);
  assert.ok(issues.some((issue) => issue.includes("actor-specific")));
  assert.ok(issues.some((issue) => issue.includes("reduced validation")));

  const scenario = fixture("python-ci.json");
  const reduced = REUSABLE_CI.replace(
    "  validate:\n    name: Required validation",
    "  validate:\n    if: github.actor != 'dependabot[bot]'\n    name: Required validation",
  );
  assert.notEqual(reduced, REUSABLE_CI);
  assert.notDeepEqual(
    renderCiContract(reduced, scenario).jobs,
    renderCiContract(reduced, { ...scenario, actor: "dependabot[bot]" }).jobs,
  );
});

test("rejects missing and extra Dependabot labels", () => {
  assert.deepEqual(validateDependabotLabels(DEPENDABOT, ["dependencies", "github-actions"]), []);
  for (const labels of ["[dependencies]", "[dependencies, github-actions, synthetic-extra]"]) {
    const unsafe = DEPENDABOT.replace("[dependencies, github-actions]", labels);
    assert.ok(validateDependabotLabels(unsafe, ["dependencies", "github-actions"]).length > 0);
  }
});

test("requires Dependabot github-actions to scan the root and every composite action directory", () => {
  assert.deepEqual(validateDependabotActionDirectories(DEPENDABOT), []);
  const single = DEPENDABOT.replace("    directories:\n      - /\n      - /.github/actions/*\n", "    directory: /\n");
  assert.deepEqual(validateDependabotActionDirectories(single), ["Dependabot github-actions must use directories, not directory"]);
  const rootOnly = DEPENDABOT.replace("      - /.github/actions/*\n", "");
  assert.match(validateDependabotActionDirectories(rootOnly).join("\n"), /must include \/\.github\/actions\/\*/);
});

const COMPOSITE_ACTION_DIRECTORIES = readdirSync(resolve(ROOT, ".github/actions"))
  .filter((name) => existsSync(resolve(ROOT, ".github/actions", name, "action.yml")))
  .sort()
  .map((name) => `/.github/actions/${name}`);

test("Dependabot github-actions updates cover every composite action directory", () => {
  assert.ok(COMPOSITE_ACTION_DIRECTORIES.includes("/.github/actions/validate-python-policy"));
  assert.deepEqual(dependabotActionCoverageIssues(DEPENDABOT, COMPOSITE_ACTION_DIRECTORIES), []);

  // The configuration that once left a composite action on mise-action v4.3.0 while every workflow moved to v5.
  const rootOnly = DEPENDABOT.replace(/^    directories:.*$/m, "    directory: /");
  assert.notEqual(rootOnly, DEPENDABOT);
  const issues = dependabotActionCoverageIssues(rootOnly, COMPOSITE_ACTION_DIRECTORIES);
  assert.equal(issues.length, COMPOSITE_ACTION_DIRECTORIES.length);
  assert.ok(issues.some((issue) => issue.includes("/.github/actions/validate-python-policy")));

  const withoutRoot = DEPENDABOT.replace(/^    directories:.*$/m, '    directories: ["/.github/actions/*"]');
  assert.deepEqual(dependabotActionCoverageIssues(withoutRoot, COMPOSITE_ACTION_DIRECTORIES).map((issue) => issue.match(/cover (\S+);/)[1]), ["/"]);
});

test("reads Dependabot directories from directory, inline lists, block lists and globs", () => {
  const config = (body) => `version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /web\n  - package-ecosystem: github-actions\n${body}    schedule:\n      interval: weekly\n`;
  assert.deepEqual(dependabotActionsDirectories(config("    directory: /\n")), ["/"]);
  assert.deepEqual(dependabotActionsDirectories(config("    directories: ['/', \"/.github/actions/*\"]\n")), ["/", "/.github/actions/*"]);
  assert.deepEqual(dependabotActionsDirectories(config("    directories:\n      - /\n      - /.github/actions/validate-database-fixtures # one\n")), ["/", "/.github/actions/validate-database-fixtures"]);

  const directories = ["/.github/actions/validate-database-fixtures", "/.github/actions/validate-python-policy"];
  assert.deepEqual(dependabotActionCoverageIssues(config("    directories: [/, /.github/actions/**]\n"), directories), []);
  assert.deepEqual(dependabotActionCoverageIssues(config("    directories: [/, /.github/actions/*/]\n"), directories), []);
  const one = dependabotActionCoverageIssues(config("    directories:\n      - /\n      - /.github/actions/validate-database-fixtures\n"), directories);
  assert.deepEqual(one.map((issue) => issue.match(/cover (\S+);/)[1]), ["/.github/actions/validate-python-policy"]);
  // `*` does not cross a directory boundary, and another ecosystem's directories do not count.
  assert.equal(dependabotActionCoverageIssues(config("    directories: [/, /.github/*]\n"), directories).length, 2);
  assert.equal(dependabotActionCoverageIssues(config("    directory: /\n").replace("/web", "/.github/actions/*"), directories).length, 2);
});

test("rejects one action repository pinned at two revisions across workflows and composite actions", () => {
  const sources = [
    ".github/workflows/ci.yml",
    ".github/workflows/reusable-ci.yml",
    ".github/workflows/reusable-release.yml",
    ...COMPOSITE_ACTION_DIRECTORIES.map((directory) => `${directory.slice(1)}/action.yml`),
  ].map((path) => [path, readFileSync(resolve(ROOT, path), "utf8")]);
  assert.deepEqual(actionPinDriftIssues(sources), []);

  // The 2026-12-14 review found a composite action's mise pin one major version behind the workflows'.
  const stale = sources.map(([path, content]) => [
    path,
    path.endsWith("reusable-release.yml")
      ? content.replace(/jdx\/mise-action@[a-f0-9]{40} # \S+/, "jdx/mise-action@c2a87611a18de5b3828c5652fe268e992400cb5c # v4.3.0")
      : content,
  ]);
  const [issue, ...rest] = actionPinDriftIssues(stale);
  assert.deepEqual(rest, []);
  assert.match(issue, /^jdx\/mise-action is pinned at 2 revisions/);
  assert.match(issue, /c2a87611a18de5b3828c5652fe268e992400cb5c \(v4\.3\.0\) at \.github\/workflows\/reusable-release\.yml:\d+/);
  assert.match(issue, /\(v5\.\d+\.\d+\) at \.github\/workflows\/ci\.yml:\d+/);

  const a = "a".repeat(40);
  const b = "b".repeat(40);
  const one = (lines) => [["x.yml", lines.join("\n")]];
  // Sub-path actions of one repository share its revision.
  assert.equal(actionPinDriftIssues(one([`uses: github/codeql-action/init@${a} # v4.1.0`, `uses: github/codeql-action/analyze@${b} # v4.2.0`])).length, 1);
  assert.deepEqual(actionPinDriftIssues(one([`uses: github/codeql-action/init@${a} # v4.1.0`, `- uses: github/codeql-action/analyze@${a} # v4.1.0`])), []);
  // Local actions and container digests are not repository pins.
  assert.deepEqual(actionPinDriftIssues(one(["uses: ./.github/actions/validate-database-fixtures", "uses: ./.github/actions/validate-python-policy"])), []);
  assert.deepEqual(actionPinDriftIssues(one([`uses: docker://ghcr.io/x/y@sha256:${"c".repeat(64)}`, `uses: docker://ghcr.io/x/y@sha256:${"d".repeat(64)}`])), []);
});

test("rejects unscoped secret inheritance and undeclared workflow inputs", () => {
  const inherited = REUSABLE_CI.replace("permissions:\n", "secrets: inherit\n\npermissions:\n");
  assert.ok(validateWorkflowSource(inherited).some((issue) => issue.includes("unscoped secret inheritance")));

  const referenced = `${REUSABLE_CI}\n# \${{ inputs.synthetic-undeclared }}\n`;
  assert.ok(validateWorkflowSource(referenced).some((issue) => issue.includes("synthetic-undeclared")));

  const definition = parseWorkflowDefinition(REUSABLE_CI);
  const supplied = { ...fixture("python-ci.json").inputs, "synthetic-undeclared": "value" };
  assert.ok(validateWorkflowCall(definition, supplied).issues.some((issue) => issue.includes("synthetic-undeclared")));
});

test("rejects loss of always-run E2E post-processing", () => {
  const unsafe = REUSABLE_CI.replace(
    "if: always() && inputs.e2e-post-command != ''",
    "if: inputs.e2e-post-command != ''",
  );
  assert.notEqual(unsafe, REUSABLE_CI);
  const issues = workflowContractIssues(".github/workflows/reusable-ci.yml", unsafe);
  assert.ok(issues.some((issue) => issue.includes("E2E post-processing") && issue.includes("always()")));
});

test("rejects loss of always-run coverage retention and upload", () => {
  const withoutRetention = REUSABLE_CI.replace(
    "- name: Retain coverage evidence\n        if: always()",
    "- name: Retain coverage evidence\n        if: success()",
  );
  const withoutUpload = REUSABLE_CI.replace(
    "- name: Upload coverage to Codecov\n        if: always() && inputs.upload-codecov && steps.interface.outcome == 'success'",
    "- name: Upload coverage to Codecov\n        if: inputs.upload-codecov",
  );
  assert.notEqual(withoutRetention, REUSABLE_CI);
  assert.notEqual(withoutUpload, REUSABLE_CI);
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-ci.yml", withoutRetention).some(
      (issue) => issue.includes("Retain coverage evidence") && issue.includes("always()"),
    ),
  );
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-ci.yml", withoutUpload).some(
      (issue) => issue.includes("Upload coverage to Codecov") && issue.includes("always()"),
    ),
  );
});

test("Codecov is told the pull request head SHA, passed through env and never interpolated", () => {
  const noHead = REUSABLE_CI.replace("          CODECOV_EVENT_HEAD_SHA: ${{ github.event.pull_request.head.sha || '' }}\n", "");
  assert.notEqual(noHead, REUSABLE_CI);
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-ci.yml", noHead).some((issue) => issue.includes("CODECOV_EVENT_HEAD_SHA")),
  );
  const interpolated = REUSABLE_CI.replace(
    '/usr/bin/python3.12 "${root}/assets/metadata.py"',
    '/usr/bin/python3.12 "${root}/assets/metadata.py" ${{ github.event.pull_request.head.sha }}',
  );
  assert.notEqual(interpolated, REUSABLE_CI);
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-ci.yml", interpolated).some((issue) => issue.includes("not interpolate")),
  );
  assert.deepEqual(
    workflowContractIssues(".github/workflows/reusable-ci.yml", REUSABLE_CI).filter((issue) => issue.includes("Codecov CLI")),
    [],
  );
});

test("requires the publication-hygiene step for every caller with an event-derived range", () => {
  const step = "Reject committed bytecode and local home paths";
  const conditional = REUSABLE_CI.replace(`- name: ${step}\n        shell: bash`, `- name: ${step}\n        if: inputs.language == 'python'\n        shell: bash`);
  const noRange = REUSABLE_CI.replace("github.event.pull_request.base.sha", "github.event.pull_request.number");
  const removed = REUSABLE_CI.replace(`- name: ${step}`, "- name: Renamed step");
  const fullHistory = REUSABLE_CI.replace("*) hygiene_range=() ;;", "*) hygiene_range=(--history) ;;");
  const mutableSource = REUSABLE_CI.replace("${{ job.workflow_sha }}", "main");
  const inlineCopy = REUSABLE_CI.replace('python3 -I -B "${hygiene_source}/publication-hygiene.py"', "python3 - <<'PY'");
  for (const [source, expected] of [
    [mutableSource, "job.workflow_sha"],
    [inlineCopy, "not an inline copy"],
    [fullHistory, "without a commit range"],
    [conditional, "without a condition"],
    [noRange, "github.event.pull_request.base.sha"],
    [removed, "required contract marker is missing"],
  ]) {
    assert.notEqual(source, REUSABLE_CI);
    assert.ok(workflowContractIssues(".github/workflows/reusable-ci.yml", source).some((issue) => issue.includes(expected)), expected);
  }
  assert.deepEqual(
    workflowContractIssues(".github/workflows/reusable-ci.yml", REUSABLE_CI).filter((issue) => issue.includes(step)),
    [],
  );
});

test("rejects Codecov uploads that can discover reports beyond their validated explicit file list", () => {
  const genericSearchEnabled = REUSABLE_CI.replace(
    "files: ${{ steps.interface.outputs.codecov-files }}\n          flags: ${{ inputs.coverage-flags }}\n          disable_search: true",
    "files: ${{ steps.interface.outputs.codecov-files }}\n          flags: ${{ inputs.coverage-flags }}\n          disable_search: false",
  );
  const browserSearchEnabled = REUSABLE_CI.replace(
    "files: ${{ matrix.upload.lcov }}\n          flags: e2e-${{ matrix.upload.project }}\n          disable_search: true",
    "files: ${{ matrix.upload.lcov }}\n          flags: e2e-${{ matrix.upload.project }}\n          disable_search: false",
  );
  const implicitExtraUpload = REUSABLE_CI.replace(
    "  result:\n",
    "      - name: Upload discovered coverage to Codecov\n"
      + "        uses: codecov/codecov-action@fb8b3582c8e4def4969c97caa2f19720cb33a72f\n\n"
      + "  result:\n",
  );
  for (const source of [genericSearchEnabled, browserSearchEnabled, implicitExtraUpload]) {
    assert.notEqual(source, REUSABLE_CI);
    assert.ok(
      workflowContractIssues(".github/workflows/reusable-ci.yml", source).some(
        (issue) => issue.includes("explicit Codecov uploads") || issue.includes("disable_search: true"),
      ),
    );
  }

  const renderedGeneric = renderCiContract(genericSearchEnabled, fixture("browser-ci.json"));
  const renderedBrowsers = renderCiContract(browserSearchEnabled, fixture("browser-ci.json"));
  assert.equal(renderedGeneric.codecovUploads[0].disableSearch, false);
  assert.ok(renderedBrowsers.codecovUploads.slice(1).every((upload) => !upload.disableSearch));
});

test("rejects a private-library checkout outside the fleet exclusion path", () => {
  for (const [path, workflow] of [
    [".github/workflows/reusable-ci.yml", REUSABLE_CI],
    [".github/workflows/reusable-release.yml", REUSABLE_RELEASE],
  ]) {
    const unsafe = workflow
      .replace("path: python-libraries", "path: .automation/python-libraries")
      .replaceAll("${GITHUB_WORKSPACE}/python-libraries", "${GITHUB_WORKSPACE}/.automation/python-libraries");
    assert.notEqual(unsafe, workflow);
    assert.ok(workflowContractIssues(path, unsafe).some((issue) => issue.includes("root exclusion path")));
  }
});

test("rejects scheduled or floating-tag reusable releases", () => {
  const unsafe = `
on:
  workflow_call:
  schedule:
    - cron: '0 0 * * *'
jobs:
  publish:
    steps:
      - uses: docker/metadata-action@0123456789abcdef0123456789abcdef01234567
        with:
          tags: type=raw,value=latest
`;
  const issues = workflowContractIssues(".github/workflows/reusable-release.yml", unsafe);
  assert.ok(issues.some((issue) => issue.includes("must not schedule")));
  assert.ok(issues.some((issue) => issue.includes("floating or unversioned")));
});

test("rejects repository, artifact, and image identity drift", () => {
  const scenario = fixture("container-release.json");
  const cases = [
    { ...scenario, actualRepositoryName: "fixture-other" },
    { ...scenario, expectedArtifactName: "fixture-other-v1.2.3" },
    { ...scenario, expectedImageName: "fixture-other-worker" },
  ];
  for (const changed of cases) {
    const issues = renderReleaseContract(REUSABLE_RELEASE, changed).issues;
    assert.ok(issues.some((issue) => issue.includes("drift")));
  }

  const sourceCases = [
    [
      REUSABLE_RELEASE.replace('"${REPOSITORY_NAME}" != "${ACTUAL_REPOSITORY_NAME}"', '"${REPOSITORY_NAME}" != "synthetic"'),
      "repository identity guard",
    ],
    [
      REUSABLE_RELEASE.replace(
        "\n          name: ${{ needs.identity.outputs.artifact-name }}\n",
        "\n          name: synthetic-artifact\n",
      ),
      "artifact identity",
    ],
    [
      REUSABLE_RELEASE.replace(
        '"${ARTIFACT_VARIANT}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$',
        '"${ARTIFACT_VARIANT}" =~ .+',
      ),
      "artifact variant naming",
    ],
    [
      REUSABLE_RELEASE.replace(
        "      image-name: ${{ steps.identity.outputs.image-name }}\n",
        "      image-name: synthetic-image\n",
      ),
      "validated image-name job output",
    ],
    ...["build", "publish-image", "image", "image-index"].map((id) => [
      replaceInJob(REUSABLE_RELEASE, id, "/${{ needs.identity.outputs.image-name }}\n", "/synthetic-image\n"),
      `validated image identity in the ${id} job`,
    ]),
  ];
  for (const [source, expected] of sourceCases) {
    assert.ok(renderReleaseContract(source, scenario).issues.some((issue) => issue.includes(expected)), expected);
  }
});

test("rejects blank or malformed image revisions and non-tag publication", () => {
  const scenario = fixture("container-release.json");
  for (const revision of ["", "01234567", "G123456789abcdef0123456789abcdef01234567"]) {
    assert.ok(
      renderReleaseContract(REUSABLE_RELEASE, { ...scenario, revision }).issues.some((issue) => issue.includes("image revision")),
    );
  }
  for (const changed of [
    { ...scenario, eventName: "workflow_dispatch" },
    { ...scenario, ref: "refs/heads/main" },
  ]) {
    assert.ok(renderReleaseContract(REUSABLE_RELEASE, changed).issues.some((issue) => issue.includes("pushed version tag")));
  }

  const withoutRevisionGuard = REUSABLE_RELEASE.replace(
    '"${REVISION}" =~ ^[0-9a-f]{40}$',
    '"${REVISION}" =~ .+',
  );
  assert.ok(
    renderReleaseContract(withoutRevisionGuard, scenario).issues.some((issue) => issue.includes("image revision guard")),
  );
  const withoutTagGuard = REUSABLE_RELEASE.replace("^refs/tags/v[0-9]", "^refs/heads/");
  assert.ok(renderReleaseContract(withoutTagGuard, scenario).issues.some((issue) => issue.includes("version-tag guard")));
});

test("rejects missing legal, SBOM, and provenance release evidence", () => {
  const scenario = fixture("container-release.json");
  const cases = [
    [REUSABLE_RELEASE.replaceAll("NOTICES_PATH", "REMOVED_NOTICE"), "legal-notices"],
    [REUSABLE_RELEASE.replaceAll("SBOM_PATH", "REMOVED_SBOM"), "sbom"],
    [REUSABLE_RELEASE.replace("Attest release artifacts", "Omit release attestation"), "artifact-provenance"],
    [REUSABLE_RELEASE.replace("provenance: mode=max", "provenance: false"), "image-sbom-provenance"],
    [
      REUSABLE_RELEASE.replace(
        "outputs: type=oci,dest=${{ runner.temp }}/image-layout,tar=false\n          labels",
        "push: true\n          labels",
      ),
      "image-sbom-provenance",
    ],
    [REUSABLE_RELEASE.replace("Attest published image\n", "Omit image attestation\n"), "image-registry-attestation"],
    [
      replaceInJob(REUSABLE_RELEASE, "publish", "sha256sum --check", "sha256sum --quiet"),
      "checksums",
    ],
    [
      replaceInJob(REUSABLE_RELEASE, "build", "            ${{ inputs.sbom-path }}\n", ""),
      "sbom",
    ],
  ];
  for (const [source, evidence] of cases) {
    assert.ok(renderReleaseContract(source, scenario).issues.includes(`missing release evidence: ${evidence}`), evidence);
  }
});

const BUILDKIT_CACHE_STEP_NAMES = [
  "Resolve BuildKit cache mounts",
  "Restore BuildKit cache mounts",
  "Inject BuildKit cache mounts",
];
const BUILDKIT_CACHE_MAPPING = JSON.stringify({
  "sccache-cache": "/root/.cache/sccache",
  "cargo-registry": "/usr/local/cargo/registry",
});

test("an unconfigured buildkit-cache-mounts leaves the release image build unchanged", () => {
  const scenario = fixture("container-release.json");
  const rendered = renderReleaseContract(REUSABLE_RELEASE, scenario);
  assert.deepEqual(rendered.issues, []);
  assert.equal(rendered.inputs["buildkit-cache-mounts"], "");
  assert.deepEqual(rendered.buildkitCacheMounts, []);
  assert.deepEqual(rendered.buildkitCachePaths, []);
  assert.equal(rendered.buildkitCacheKeyPrefix, "");
  for (const name of BUILDKIT_CACHE_STEP_NAMES) assert.ok(!rendered.steps.includes(name), name);
  assert.ok(rendered.steps.includes("Set up Docker Buildx"));
  assert.ok(rendered.steps.includes("Build versioned image as an OCI layout"));
  assert.ok(rendered.steps.includes("Attest published image"));
});

test("configured buildkit-cache-mounts inject and extract every named cache mount", () => {
  const scenario = fixture("container-release.json");
  const rendered = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    inputs: { ...scenario.inputs, "buildkit-cache-mounts": BUILDKIT_CACHE_MAPPING },
  });
  assert.deepEqual(rendered.issues, []);
  assert.deepEqual(rendered.buildkitCachePaths, [".buildkit-cache/cargo-registry", ".buildkit-cache/sccache-cache"]);
  assert.deepEqual(rendered.buildkitCacheMap, {
    ".buildkit-cache/cargo-registry": "/usr/local/cargo/registry",
    ".buildkit-cache/sccache-cache": "/root/.cache/sccache",
  });
  assert.equal(
    rendered.buildkitCacheKeyPrefix,
    "buildkit-mounts-cargo-registry-sccache-cache-fixture-container-worker-ubuntu-24-04",
  );
  for (const name of BUILDKIT_CACHE_STEP_NAMES) assert.ok(rendered.steps.includes(name), name);
  const buildIndex = rendered.steps.indexOf("Build versioned image as an OCI layout");
  for (const name of BUILDKIT_CACHE_STEP_NAMES) assert.ok(rendered.steps.indexOf(name) < buildIndex, name);
  assert.ok(rendered.steps.indexOf("Set up Docker Buildx") < rendered.steps.indexOf(BUILDKIT_CACHE_STEP_NAMES[0]));

  const definition = parseWorkflowDefinition(REUSABLE_RELEASE);
  const steps = definition.jobs.flatMap((job) => job.steps);
  const restore = steps.find((step) => step.name === "Restore BuildKit cache mounts");
  const inject = steps.find((step) => step.name === "Inject BuildKit cache mounts");
  assert.match(restore.uses, /^actions\/cache@[a-f0-9]{40}$/);
  assert.match(inject.uses, /^reproducible-containers\/buildkit-cache-dance@[a-f0-9]{40}$/);
  assert.equal(restore.with.path, "${{ steps.buildkit-cache.outputs.paths }}");
  assert.ok(restore.with.key.includes("hashFiles(inputs.dockerfile)"));
  assert.ok(restore.with.key.includes("steps.buildkit-cache.outputs.key-prefix"));
  assert.match(restore.raw, /restore-keys: \|\n\s+\$\{\{ steps\.buildkit-cache\.outputs\.key-prefix \}\}-/);
  assert.equal(inject.with.builder, "${{ steps.buildx.outputs.name }}");
  assert.equal(inject.with["cache-map"], "${{ steps.buildkit-cache.outputs.cache-map }}");
  assert.equal(inject.with["skip-extraction"], "${{ steps.buildkit-cache-restore.outputs.cache-hit }}");
});

test("buildkit-cache-mounts requires image publication and a well-formed mapping", () => {
  const scenario = fixture("container-release.json");
  const invalid = [
    ["not-json", "buildkit-cache-mounts must be valid JSON"],
    ["[]", "buildkit-cache-mounts must be a nonempty JSON object"],
    ["{}", "buildkit-cache-mounts must be a nonempty JSON object"],
    ['{"Sccache": "/root/.cache/sccache"}', "buildkit-cache-mounts id must be a lowercase slug: Sccache"],
    ['{"sccache": "root/.cache/sccache"}', "buildkit-cache-mounts target must be an absolute container path: sccache"],
    ['{"sccache": "/root/../etc"}', "buildkit-cache-mounts target must be an absolute container path: sccache"],
    ['{"sccache": 7}', "buildkit-cache-mounts target must be an absolute container path: sccache"],
  ];
  for (const [mapping, expected] of invalid) {
    const rendered = renderReleaseContract(REUSABLE_RELEASE, {
      ...scenario,
      inputs: { ...scenario.inputs, "buildkit-cache-mounts": mapping },
    });
    assert.ok(rendered.issues.includes(expected), mapping);
    assert.deepEqual(validateBuildkitCacheMounts(mapping).issues.slice(0, 1), [expected]);
  }

  const withoutImage = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    expectedImageName: "fixture-container",
    inputs: { ...scenario.inputs, "publish-image": false, "image-variant": "", "buildkit-cache-mounts": BUILDKIT_CACHE_MAPPING },
  });
  assert.ok(withoutImage.issues.includes("buildkit-cache-mounts requires publish-image"));
  assert.deepEqual(validateBuildkitCacheMounts("").issues, []);
});

test("rejects a release that drops or ungates its BuildKit cache-mount wiring", () => {
  const scenario = fixture("container-release.json");
  const configured = { ...scenario, inputs: { ...scenario.inputs, "buildkit-cache-mounts": BUILDKIT_CACHE_MAPPING } };
  const cases = [
    [
      REUSABLE_RELEASE.replace("      - name: Inject BuildKit cache mounts", "      - name: Omit BuildKit injection"),
      "missing the BuildKit cache-mount step: Inject BuildKit cache mounts",
    ],
    [
      REUSABLE_RELEASE.replaceAll(
        "if: inputs.publish-image && inputs.platforms == 'linux/amd64' && inputs.buildkit-cache-mounts != ''",
        "if: inputs.publish-image && inputs.platforms == 'linux/amd64'",
      ),
      "must be gated on publish-image and a nonempty mapping (build job)",
    ],
    [
      REUSABLE_RELEASE.replaceAll("        if: inputs.buildkit-cache-mounts != ''\n", ""),
      "must be gated on publish-image and a nonempty mapping (image job)",
    ],
    [
      REUSABLE_RELEASE.replace("uses: actions/cache@", "uses: groovemap-music/cache@"),
      "must be restored with a pinned actions/cache",
    ],
    [
      REUSABLE_RELEASE.replace("uses: reproducible-containers/buildkit-cache-dance@", "uses: groovemap-music/cache-dance@"),
      "must be injected with a pinned buildkit-cache-dance",
    ],
    [
      REUSABLE_RELEASE.replace("hashFiles(inputs.dockerfile)", "github.sha"),
      "key must derive from the caller's Dockerfile hash",
    ],
    [
      REUSABLE_RELEASE.replace(
        "          restore-keys: |\n            ${{ steps.buildkit-cache.outputs.key-prefix }}-\n",
        "",
      ),
      "restore must fall back to the mount-id key prefix",
    ],
    [
      REUSABLE_RELEASE.replace(
        "skip-extraction: ${{ steps.buildkit-cache-restore.outputs.cache-hit }}",
        "skip-extraction: true",
      ),
      "extraction must be skipped on an exact cache hit",
    ],
  ];
  for (const [source, expected] of cases) {
    assert.notEqual(source, REUSABLE_RELEASE, expected);
    assert.ok(renderReleaseContract(source, configured).issues.some((issue) => issue.includes(expected)), expected);
  }

  const ungated = REUSABLE_RELEASE.replaceAll(
    "if: inputs.publish-image && inputs.platforms == 'linux/amd64' && inputs.buildkit-cache-mounts != ''",
    "if: inputs.publish-image && inputs.platforms == 'linux/amd64'",
  );
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-release.yml", ungated).some((issue) => issue.includes("must be gated")),
  );
  const ungatedImage = REUSABLE_RELEASE.replaceAll("        if: inputs.buildkit-cache-mounts != ''\n", "");
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-release.yml", ungatedImage).some((issue) => issue.includes("image Resolve BuildKit")),
  );
  const dropped = REUSABLE_RELEASE.replaceAll("buildkit-cache-mounts", "removed-cache-mounts");
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-release.yml", dropped).some((issue) => issue.includes("buildkit-cache-mounts:")),
  );
});

test("the inline BuildKit cache resolver emits caller-safe paths and fails closed", () => {
  const valid = runBuildkitCacheRuntime(BUILDKIT_CACHE_MAPPING);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.output, /^paths<<GROOVEMAP_BUILDKIT_PATHS$/m);
  assert.match(valid.output, /^\.buildkit-cache\/cargo-registry$/m);
  assert.match(valid.output, /^\.buildkit-cache\/sccache-cache$/m);
  assert.match(
    valid.output,
    /^key-prefix=buildkit-mounts-cargo-registry-sccache-cache-fixture-container-worker-ubuntu-24-04$/m,
  );
  const map = JSON.parse(
    valid.output.match(/cache-map<<GROOVEMAP_BUILDKIT_MAP\n([\s\S]*?)\nGROOVEMAP_BUILDKIT_MAP/)[1],
  );
  assert.deepEqual(map, {
    ".buildkit-cache/cargo-registry": "/usr/local/cargo/registry",
    ".buildkit-cache/sccache-cache": "/root/.cache/sccache",
  });

  for (const mapping of ["not-json", "[]", "{}", '{"Sccache": "/root/.cache/sccache"}', '{"sccache": "relative"}']) {
    const runtime = runBuildkitCacheRuntime(mapping);
    assert.notEqual(runtime.status, 0, mapping);
    assert.match(runtime.stdout, /::error::buildkit-cache-mounts/);
  }
});

test("the inline BuildKit cache resolver scopes the key prefix to image name and runner", () => {
  const baseline = runBuildkitCacheRuntime(BUILDKIT_CACHE_MAPPING, {
    imageName: "fixture-container-worker",
    runner: "ubuntu-24.04",
  });
  const otherVariant = runBuildkitCacheRuntime(BUILDKIT_CACHE_MAPPING, {
    imageName: "fixture-container-scanner",
    runner: "ubuntu-24.04",
  });
  const otherRunner = runBuildkitCacheRuntime(BUILDKIT_CACHE_MAPPING, {
    imageName: "fixture-container-worker",
    runner: "ubuntu-22.04",
  });
  for (const result of [baseline, otherVariant, otherRunner]) assert.equal(result.status, 0, result.stderr);

  const keyPrefix = (result) => result.output.match(/^key-prefix=(.*)$/m)[1];
  assert.equal(keyPrefix(baseline), "buildkit-mounts-cargo-registry-sccache-cache-fixture-container-worker-ubuntu-24-04");
  assert.notEqual(keyPrefix(otherVariant), keyPrefix(baseline));
  assert.notEqual(keyPrefix(otherRunner), keyPrefix(baseline));
  assert.notEqual(keyPrefix(otherVariant), keyPrefix(otherRunner));

  const selfHosted = runBuildkitCacheRuntime(BUILDKIT_CACHE_MAPPING, {
    imageName: "fixture-container-worker",
    runner: "Self Hosted / ARM64!",
  });
  assert.equal(selfHosted.status, 0, selfHosted.stderr);
  assert.match(keyPrefix(selfHosted), /^buildkit-mounts-cargo-registry-sccache-cache-fixture-container-worker-self-hosted-arm64$/);
});

test("two release callers differing only in image-variant or runner get distinct BuildKit cache key prefixes", () => {
  const scenario = fixture("container-release.json");
  const baseline = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    inputs: { ...scenario.inputs, "buildkit-cache-mounts": BUILDKIT_CACHE_MAPPING },
  });
  const otherVariant = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    expectedImageName: "fixture-container-scanner",
    inputs: { ...scenario.inputs, "image-variant": "scanner", "buildkit-cache-mounts": BUILDKIT_CACHE_MAPPING },
  });
  const otherRunner = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    inputs: { ...scenario.inputs, runner: "ubuntu-22.04", "buildkit-cache-mounts": BUILDKIT_CACHE_MAPPING },
  });
  for (const rendered of [baseline, otherVariant, otherRunner]) assert.deepEqual(rendered.issues, []);
  assert.notEqual(otherVariant.buildkitCacheKeyPrefix, baseline.buildkitCacheKeyPrefix);
  assert.notEqual(otherRunner.buildkitCacheKeyPrefix, baseline.buildkitCacheKeyPrefix);
  assert.notEqual(otherVariant.buildkitCacheKeyPrefix, otherRunner.buildkitCacheKeyPrefix);
});

const CACHE_STEPS = [
  "Install the Rust compiler cache",
  "Wrap cargo with the Rust compiler cache",
  "Report Rust compiler cache statistics",
];

test("rust callers wrap cargo with the pinned compiler cache before locked installation", () => {
  const scenario = fixture("rust-ci.json");
  const rendered = renderCiContract(REUSABLE_CI, scenario);
  assert.deepEqual(rendered.issues, []);
  assert.equal(rendered.inputs["rust-compiler-cache"], "auto");
  assert.equal(rendered.inputs["sccache-gha-version"], "");

  const steps = rendered.jobs.flatMap((job) => job.steps);
  for (const step of CACHE_STEPS) assert.ok(steps.includes(step), step);
  assert.ok(steps.indexOf("Install the Rust compiler cache") > steps.indexOf("Set up pinned repository tools"));
  assert.ok(steps.indexOf("Wrap cargo with the Rust compiler cache") < steps.indexOf("Install locked dependencies"));
  assert.equal(rendered.jobs.find((job) => job.id === "validate").steps.at(-1), "Report Rust compiler cache statistics");

  const dependencyUpdate = renderCiContract(REUSABLE_CI, { ...scenario, actor: "dependabot[bot]" });
  assert.deepEqual(dependencyUpdate.jobs, rendered.jobs);
});

test("auto covers rust only, on adds mixed, and off disables every ecosystem", () => {
  const expectations = {
    "rust-ci.json": { auto: true, on: true, off: false },
    "python-ci.json": { auto: false, on: false, off: false },
    "node-ci.json": { auto: false, on: false, off: false },
    "browser-ci.json": { auto: false, on: true, off: false },
    "container-ci.json": { auto: false, on: true, off: false },
  };

  for (const [name, byMode] of Object.entries(expectations)) {
    const scenario = fixture(name);
    assert.ok(!Object.hasOwn(scenario.inputs, "rust-compiler-cache"), `${name} declares no cache mode`);
    for (const [mode, enabled] of Object.entries(byMode)) {
      const inputs = mode === "auto" ? scenario.inputs : { ...scenario.inputs, "rust-compiler-cache": mode };
      const rendered = renderCiContract(REUSABLE_CI, { ...scenario, inputs });
      assert.deepEqual(rendered.issues, [], `${name} ${mode}`);
      const steps = rendered.jobs.flatMap((job) => job.steps);
      for (const step of CACHE_STEPS) assert.equal(steps.includes(step), enabled, `${name} ${mode} ${step}`);
    }
  }
});

test("rejects a compiler cache mode outside auto, on, and off", () => {
  const scenario = fixture("rust-ci.json");
  for (const mode of ["", "true", "yes", "Auto", "enabled"]) {
    const rendered = renderCiContract(REUSABLE_CI, {
      ...scenario,
      inputs: { ...scenario.inputs, "rust-compiler-cache": mode },
    });
    assert.ok(rendered.issues.includes("rust-compiler-cache must be auto, on, or off"), mode);
  }

  const interfaceStep = parseWorkflowDefinition(REUSABLE_CI)
    .jobs.flatMap((job) => job.steps)
    .find((candidate) => candidate.name === "Validate interface and fail closed");
  assert.ok(interfaceStep.raw.includes("RUST_COMPILER_CACHE: ${{ inputs.rust-compiler-cache }}"));
  assert.ok(interfaceStep.raw.includes("auto|on|off) ;;"));
  assert.ok(interfaceStep.raw.includes("rust-compiler-cache must be auto, on, or off"));

  for (const mode of ["auto", "on", "off"]) {
    assert.deepEqual(renderCiContract(REUSABLE_CI, {
      ...scenario,
      inputs: { ...scenario.inputs, "rust-compiler-cache": mode },
    }).issues, [], mode);
  }
});

test("the compiler cache exports its wrapper, backend, and optional cache namespace", () => {
  const step = parseWorkflowDefinition(REUSABLE_CI)
    .jobs.flatMap((job) => job.steps)
    .find((candidate) => candidate.name === "Wrap cargo with the Rust compiler cache");
  assert.ok(step, "the compiler cache export step must be present");
  assert.ok(step.raw.includes('echo "RUSTC_WRAPPER=sccache"'));
  assert.ok(step.raw.includes('echo "SCCACHE_GHA_ENABLED=true"'));
  assert.ok(step.raw.includes("SCCACHE_GHA_VERSION: ${{ inputs.sccache-gha-version }}"));
  assert.ok(step.raw.includes('if [[ -n "${SCCACHE_GHA_VERSION}" ]]; then'));

  const install = parseWorkflowDefinition(REUSABLE_CI)
    .jobs.flatMap((job) => job.steps)
    .find((candidate) => candidate.name === "Install the Rust compiler cache");
  assert.match(install.uses, /^mozilla-actions\/sccache-action@[a-f0-9]{40}$/);
  assert.equal(validateActionPin(`        uses: ${install.uses} # v0.0.11`), null);
});

test("rejects an unpinned, unversioned, or ungated Rust compiler cache", () => {
  const unversioned = "        uses: mozilla-actions/sccache-action@fc920bf0ec8de6ee65d409111f7ec508035751ba";
  assert.match(validateActionPin(unversioned), /released version in a trailing comment/);
  assert.match(validateActionPin("        uses: mozilla-actions/sccache-action@v0.0.11 # v0.0.11"), /immutable digest/);
  assert.equal(validateActionPin("        uses: ./.github/actions/validate-python-policy"), null);

  const gate = "        if: (inputs.language == 'rust' && inputs.rust-compiler-cache != 'off')"
    + " || (inputs.language == 'mixed' && inputs.rust-compiler-cache == 'on')\n";
  const ungated = REUSABLE_CI.replace(`      - name: Install the Rust compiler cache\n${gate}`, "      - name: Install the Rust compiler cache\n");
  assert.notEqual(ungated, REUSABLE_CI);
  const issues = workflowContractIssues(".github/workflows/reusable-ci.yml", ungated);
  assert.ok(issues.some((issue) => issue.includes("Install the Rust compiler cache") && issue.includes("must run with")));

  const unreported = REUSABLE_CI.replace("          sccache --show-stats\n", "          true\n");
  assert.notEqual(unreported, REUSABLE_CI);
  assert.ok(
    workflowContractIssues(".github/workflows/reusable-ci.yml", unreported)
      .some((issue) => issue.includes("sccache --show-stats")),
  );
});

test("cache statistics survive a failed validation step", () => {
  const definition = parseWorkflowDefinition(REUSABLE_CI);
  const step = definition.jobs
    .flatMap((job) => job.steps)
    .find((candidate) => candidate.name === "Report Rust compiler cache statistics");
  assert.ok(step.condition.startsWith("always() &&"));
  assert.ok(step.raw.includes("command -v sccache"));
});

test("current repository satisfies the complete shared automation contract", () => {
  assert.deepEqual(validate(), []);
});

test("the exposure scan skips a locally git-ignored directory but still reports an unignored match", () => {
  const excludePath = spawnSync("git", ["rev-parse", "--git-path", "info/exclude"], {
    cwd: ROOT,
    encoding: "utf8",
  }).stdout.trim();
  const originalExclude = readFileSync(excludePath, "utf8");
  const ignoredDir = resolve(ROOT, ".tmp-validate-ignored-check");
  const visibleDir = resolve(ROOT, ".tmp-validate-visible-check");
  const ignoredMarker = ["customer", "id=ignored-741"].join("_");
  const visibleMarker = ["customer", "id=visible-741"].join("_");
  try {
    mkdirSync(ignoredDir, { recursive: true });
    writeFileSync(resolve(ignoredDir, "note.txt"), ignoredMarker);
    writeFileSync(excludePath, `${originalExclude}\n/.tmp-validate-ignored-check/\n`);

    mkdirSync(visibleDir, { recursive: true });
    writeFileSync(resolve(visibleDir, "note.txt"), visibleMarker);

    const errors = validate();
    assert.ok(!errors.some((error) => error.includes(".tmp-validate-ignored-check")));
    assert.ok(
      errors.some((error) => error.includes(".tmp-validate-visible-check") && error.includes("customer-record")),
    );
  } finally {
    writeFileSync(excludePath, originalExclude);
    rmSync(ignoredDir, { recursive: true, force: true });
    rmSync(visibleDir, { recursive: true, force: true });
  }
});

const OCI_INDEX = "application/vnd.oci.image.index.v1+json";
const OCI_MANIFEST = "application/vnd.oci.image.manifest.v1+json";
const MULTI_PLATFORM = ["linux/amd64", "linux/arm64"];

function syntheticImageIndex(platforms, { attested = platforms } = {}) {
  const manifests = [];
  platforms.forEach((platform, position) => {
    const [os, architecture] = platform.split("/");
    manifests.push({ mediaType: OCI_MANIFEST, digest: `sha256:${String(position + 1).repeat(64)}`, platform: { os, architecture } });
  });
  platforms.forEach((platform, position) => {
    if (!attested.includes(platform)) return;
    manifests.push({
      mediaType: OCI_MANIFEST,
      digest: `sha256:${"abcdef"[position].repeat(64)}`,
      platform: { os: "unknown", architecture: "unknown" },
      annotations: {
        "vnd.docker.reference.type": "attestation-manifest",
        "vnd.docker.reference.digest": `sha256:${String(position + 1).repeat(64)}`,
      },
    });
  });
  return { schemaVersion: 2, mediaType: OCI_INDEX, manifests };
}

// Runs one inline release Python program against a stub `docker` that records its arguments,
// answers `imagetools inspect --raw` and `create --dry-run` from synthetic documents, and writes
// the create metadata file, so the publication logic is exercised without a registry.
// The metadata buildx v0.39.1 writes for `imagetools create --metadata-file`: the index digest lives under
// containerimage.descriptor, and there is no top-level containerimage.digest key.
function buildxMetadata(image, indexDigest) {
  return {
    "containerimage.descriptor": { mediaType: OCI_INDEX, digest: indexDigest, size: 1234 },
    "image.name": image,
  };
}

// The OCI image config `docker buildx imagetools inspect --format '{{json .Image}}' <image>@<platform digest>`
// prints, captured from a real registry image: labels sit under config.Labels, and an image without
// labels has no Labels key at all.
function imageConfig(labels) {
  return {
    created: "2026-12-01T21:35:20.149Z",
    architecture: "arm64",
    os: "linux",
    config: {
      Env: ["PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"],
      Cmd: ["/bin/sh"],
      ...(labels === undefined ? {} : { Labels: labels }),
    },
    rootfs: { type: "layers", diff_ids: [`sha256:${"c".repeat(64)}`] },
    history: [{ created: "2026-12-01T21:35:20.149Z", created_by: "COPY . /" }],
  };
}

const IMAGE_LABELS = {
  "org.opencontainers.image.description": "Fixture container image description.",
  "org.opencontainers.image.licenses": "Apache-2.0",
  "org.opencontainers.image.source": "https://github.com/groovemap-music/fixture-container",
  "org.opencontainers.image.title": "fixture-container",
};

// A one-image OCI layout index.json, as BuildKit's `type=oci,tar=false` exporter writes it.
function layoutIndex(digest) {
  return { schemaVersion: 2, mediaType: OCI_INDEX, manifests: [{ mediaType: OCI_INDEX, digest, size: 856 }] };
}

// `layouts` maps a directory name under {layouts} to the index.json written there (a string is written
// verbatim, `null` writes no index.json). Environment values may name that root as {layouts}.
function runReleaseImageRuntime(stepName, environment, { inspect, planned, indexDigest = `sha256:${"9".repeat(64)}`, layouts, metadata, configs } = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-release-image-"));
  const bin = resolve(directory, "bin");
  const layoutRoot = resolve(directory, "image-layouts");
  mkdirSync(bin);
  const files = {
    log: resolve(directory, "docker.log"),
    inspect: resolve(directory, "inspect.json"),
    planned: resolve(directory, "planned.json"),
    metadata: resolve(directory, "buildx-metadata.json"),
    output: resolve(directory, "github-output"),
    configs: resolve(directory, "image-configs"),
  };
  mkdirSync(files.configs);
  for (const [digest, config] of Object.entries(configs ?? {})) writeFileSync(resolve(files.configs, digest.replace(/^sha256:/, "")), JSON.stringify(config));
  writeFileSync(files.inspect, JSON.stringify(inspect ?? {}));
  writeFileSync(files.planned, JSON.stringify(planned ?? {}));
  writeFileSync(files.metadata, JSON.stringify(metadata ?? buildxMetadata(environment.IMAGE, indexDigest)));
  writeFileSync(
    resolve(bin, "docker"),
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'printf "%s\\n" "$*" >> "${FAKE_DOCKER_LOG}"',
      'case " $* " in',
      '  *" imagetools inspect --format "*) last="${!#}"; cat "${FAKE_DOCKER_CONFIGS}/${last##*@sha256:}" ;;',
      '  *" imagetools inspect --raw "*) cat "${FAKE_DOCKER_INSPECT}" ;;',
      '  *" --dry-run "*) cat "${FAKE_DOCKER_PLANNED}" ;;',
      "  *\" imagetools create \"*)",
      '    while [[ $# -gt 0 ]]; do',
      '      if [[ "$1" == "--metadata-file" ]]; then',
      '        cat "${FAKE_DOCKER_METADATA}" > "$2"',
      "      fi",
      "      shift",
      "    done",
      "    ;;",
      '  *) echo "unexpected docker call: $*" >&2; exit 9 ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  if (layouts) {
    mkdirSync(layoutRoot);
    for (const [name, index] of Object.entries(layouts)) {
      mkdirSync(resolve(layoutRoot, name));
      if (index !== null) {
        writeFileSync(resolve(layoutRoot, name, "index.json"), typeof index === "string" ? index : JSON.stringify(index));
      }
    }
  }
  const expand = (value) => (typeof value === "string" ? value.replaceAll("{layouts}", layoutRoot) : value);
  try {
    const result = spawnSync("python3", ["-c", inlinePythonForStep(stepName, REUSABLE_RELEASE)], {
      encoding: "utf8",
      env: {
        ...process.env,
        ...Object.fromEntries(Object.entries(environment).map(([key, value]) => [key, expand(value)])),
        PATH: `${bin}:${process.env.PATH}`,
        FAKE_DOCKER_LOG: files.log,
        FAKE_DOCKER_INSPECT: files.inspect,
        FAKE_DOCKER_PLANNED: files.planned,
        FAKE_DOCKER_METADATA: files.metadata,
        FAKE_DOCKER_CONFIGS: files.configs,
        GITHUB_OUTPUT: files.output,
      },
    });
    return {
      ...result,
      layoutRoot,
      output: existsSync(files.output) ? readFileSync(files.output, "utf8") : "",
      calls: existsSync(files.log) ? readFileSync(files.log, "utf8").trim().split("\n") : [],
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("the default platforms value builds the amd64 image unprivileged and publishes it from a separate job", () => {
  const scenario = fixture("container-release.json");
  const rendered = renderReleaseContract(REUSABLE_RELEASE, scenario);
  assert.deepEqual(rendered.issues, []);
  assert.equal(rendered.inputs.platforms, "linux/amd64");
  assert.equal(rendered.inputs["arm64-runner"], "ubuntu-24.04-arm");
  assert.deepEqual(rendered.jobs.map((job) => job.id), ["identity", "build", "publish", "publish-image"]);
  assert.deepEqual(rendered.imagePlatforms, [{ platform: "linux/amd64", slug: "linux-amd64", runner: "ubuntu-24.04" }]);
  const [, build, publish, publishImage] = rendered.jobs;
  assert.deepEqual(build.steps.slice(-6), [
    "Generate version-only image metadata",
    "Set up Docker Buildx",
    "Read reproducible build metadata",
    "Build versioned image as an OCI layout",
    "Verify image layout",
    "Hand off the unpublished image",
  ]);
  assert.ok(!build.steps.includes("Log in to GHCR"));
  assert.deepEqual(publish.steps, [
    "Download unattested release files",
    "Verify the release handoff",
    "Verify checksums, notices, SBOM, and artifact set",
    "Record the attested file set digest",
    "Attest release artifacts",
    "Retain repository-named release artifact",
  ]);
  assert.equal(publishImage.needs, "[identity, publish]");
  assert.deepEqual(publishImage.steps, [
    "Download the unpublished image",
    "Set up Docker Buildx",
    "Verify image layout",
    "Log in to GHCR",
    "Generate version-only image metadata",
    "Publish and verify versioned image",
    "Attest published image",
  ]);
  const runtime = runReleaseIdentityRuntime();
  assert.equal(runtime.status, 0, runtime.stderr);
  assert.match(runtime.output, /^platform-list=\["linux\/amd64"\]$/m);
});

test("the GitHub Release job is opt-in, tag-gated, and the only job with contents: write", () => {
  const releasePath = ".github/workflows/reusable-release.yml";
  assert.deepEqual(githubReleaseIssues(releasePath, REUSABLE_RELEASE), []);
  assert.deepEqual(workflowContractIssues(releasePath, REUSABLE_RELEASE), []);

  // A caller that sets nothing is unchanged: the input is false and the job is not rendered.
  const scenario = fixture("container-release.json");
  const rendered = renderReleaseContract(REUSABLE_RELEASE, scenario);
  assert.equal(rendered.inputs["publish-github-release"], false);
  assert.ok(!rendered.jobs.some((job) => job.id === "github-release"));

  // Opting in renders it after the attested publish job, with the re-verification before the upload.
  const optedIn = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    inputs: { ...scenario.inputs, "publish-github-release": true },
  });
  assert.deepEqual(optedIn.issues, []);
  const job = optedIn.jobs.find((candidate) => candidate.id === "github-release");
  assert.equal(job.needs, "[identity, publish]");
  assert.deepEqual(job.steps, [
    "Download unattested release files",
    "Verify the release handoff",
    "Re-verify checksums, notices, SBOM, and artifact set",
    "Bind the files to what publish attested",
    "Collect the verified release files",
    "Create the GitHub Release if missing and upload the verified files",
  ]);

  const block = REUSABLE_RELEASE.slice(REUSABLE_RELEASE.indexOf("\n  github-release:\n"), REUSABLE_RELEASE.indexOf("\n  publish-image:\n"));
  assert.match(block, /^    if: inputs\.publish-github-release && startsWith\(github\.ref, 'refs\/tags\/'\)$/m);
  assert.match(block, /^    permissions:\n      contents: write\n    steps:/m);
  assert.match(block, /--clobber/);
  assert.match(block, /GH_TOKEN: \$\{\{ github\.token \}\}/);

  const mutations = [
    [REUSABLE_RELEASE.replace("        default: false\n        type: boolean\n      platforms:", "        default: true\n        type: boolean\n      platforms:"), "defaulting to false"],
    [REUSABLE_RELEASE.replace(" && startsWith(github.ref, 'refs/tags/')\n", "\n"), "tag ref"],
    [REUSABLE_RELEASE.replace("    permissions:\n      contents: write\n", "    permissions:\n      contents: write\n      packages: write\n"), "exactly contents: write"],
    [REUSABLE_RELEASE.replace("    permissions:\n      contents: write\n", "    permissions:\n      contents: read\n"), "exactly contents: write"],
    [REUSABLE_RELEASE.replace("GH_TOKEN: ${{ github.token }}", "GH_TOKEN: ${{ secrets.RELEASE_TOKEN }}"), "never a token passed in"],
    [REUSABLE_RELEASE.replace("    permissions:\n      attestations: write\n      contents: read\n", "    permissions:\n      attestations: write\n      contents: write\n"), "only github-release may hold contents: write"],
  ];
  for (const [source, expected] of mutations) {
    assert.notEqual(source, REUSABLE_RELEASE, expected);
    assert.ok(githubReleaseIssues(releasePath, source).some((issue) => issue.includes(expected)), expected);
  }
});

test("the linux/arm64 option publishes one attested index from native per-platform builds", () => {
  const scenario = fixture("container-release-arm64.json");
  const rendered = renderReleaseContract(REUSABLE_RELEASE, scenario);
  assert.deepEqual(rendered.issues, []);
  assert.deepEqual(rendered.jobs.map((job) => job.id), ["identity", "build", "publish", "image", "image-index"]);
  assert.deepEqual(rendered.imagePlatforms, [
    { platform: "linux/amd64", slug: "linux-amd64", runner: "ubuntu-24.04" },
    { platform: "linux/arm64", slug: "linux-arm64", runner: "ubuntu-24.04-arm" },
  ]);
  const jobs = Object.fromEntries(rendered.jobs.map((job) => [job.id, job]));
  const { build, image, "image-index": index } = jobs;
  assert.equal(build.steps.at(-1), "Hand off unattested release files");
  for (const name of ["Build versioned image as an OCI layout", "Hand off the unpublished image", "Log in to GHCR"]) {
    assert.ok(!build.steps.includes(name), name);
  }
  assert.equal(image.needs, "[identity, build]");
  assert.equal(image.steps[0], "Verify native image runner");
  for (const name of BUILDKIT_CACHE_STEP_NAMES) assert.ok(image.steps.includes(name), name);
  assert.ok(!image.steps.includes("Prepare Docker build context"));
  assert.ok(!image.steps.includes("Log in to GHCR"));
  const prepared = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    inputs: { ...scenario.inputs, "prepare-image-command": "just prepare-runtime-wheel" },
  });
  const preparedJobs = Object.fromEntries(prepared.jobs.map((job) => [job.id, job]));
  assert.ok(preparedJobs.image.steps.includes("Prepare Docker build context"));
  assert.ok(!preparedJobs.build.steps.includes("Prepare Docker build context"));
  const order = [
    "Install locked dependencies",
    "Inject BuildKit cache mounts",
    "Build platform image as an OCI layout",
    "Verify image layout",
    "Hand off the unpublished platform image",
  ];
  assert.deepEqual(order.map((name) => image.steps.indexOf(name)).sort((a, b) => a - b), order.map((name) => image.steps.indexOf(name)));
  assert.equal(index.needs, "[identity, publish, image]");
  assert.deepEqual(index.steps, [
    "Download the unpublished linux/amd64 image",
    "Download the unpublished linux/arm64 image",
    "Set up Docker Buildx",
    "Verify linux/amd64 image layout",
    "Verify linux/arm64 image layout",
    "Log in to GHCR",
    "Generate version-only image metadata",
    "Create and verify multi-platform image index",
    "Attest linux/amd64 image manifest",
    "Attest linux/arm64 image manifest",
    "Attest published image index",
  ]);
  assert.deepEqual(rendered.evidence, [
    "artifact-provenance",
    "checksums",
    "image-registry-attestation",
    "image-sbom-provenance",
    "legal-notices",
    "multi-platform-index",
    "native-platform-builds",
    "platform-registry-attestation",
    "sbom",
  ]);
  const custom = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    inputs: { ...scenario.inputs, "arm64-runner": "ubuntu-24.04-arm-large" },
  });
  assert.deepEqual(custom.issues, []);
  assert.equal(custom.imagePlatforms[1].runner, "ubuntu-24.04-arm-large");

  const runtime = runReleaseIdentityRuntime({ platforms: "linux/amd64,linux/arm64" });
  assert.equal(runtime.status, 0, runtime.stderr);
  assert.match(runtime.output, /^platform-list=\["linux\/amd64","linux\/arm64"\]$/m);
});

test("platforms accepts only the two supported sets and requires image publication for arm64", () => {
  const scenario = fixture("container-release.json");
  for (const platforms of [
    "",
    "linux/arm64",
    "linux/arm64,linux/amd64",
    "linux/amd64, linux/arm64",
    "linux/amd64,linux/arm64,linux/riscv64",
    "linux/arm/v7",
  ]) {
    const rendered = renderReleaseContract(REUSABLE_RELEASE, { ...scenario, inputs: { ...scenario.inputs, platforms } });
    assert.ok(rendered.issues.includes("platforms must be linux/amd64 or linux/amd64,linux/arm64"), platforms);
    const runtime = runReleaseIdentityRuntime({ platforms });
    assert.notEqual(runtime.status, 0, platforms);
    assert.match(runtime.stdout, /platforms must be linux\/amd64 or linux\/amd64,linux\/arm64/);
  }
  const withoutImage = renderReleaseContract(REUSABLE_RELEASE, {
    ...scenario,
    expectedImageName: "fixture-container",
    inputs: { ...scenario.inputs, "publish-image": false, "image-variant": "", platforms: "linux/amd64,linux/arm64" },
  });
  assert.ok(withoutImage.issues.includes("a multi-platform platforms value requires publish-image"));
  assert.deepEqual(withoutImage.jobs.map((job) => job.id), ["identity", "build", "publish"]);
  const runtime = runReleaseIdentityRuntime({ platforms: "linux/amd64,linux/arm64", publishImage: "false" });
  assert.notEqual(runtime.status, 0);
  assert.match(runtime.stdout, /multi-platform platforms value requires publish-image/);
  const artifactsOnly = runReleaseIdentityRuntime({ publishImage: "false" });
  assert.equal(artifactsOnly.status, 0, artifactsOnly.stderr);
});

test("rejects a multi-platform release that drops native builds, provenance, or index verification", () => {
  const scenario = fixture("container-release-arm64.json");
  const cases = [
    [REUSABLE_RELEASE.replace("- name: Attest linux/arm64 image manifest", "- name: Omit platform attestation"), "platform-registry-attestation"],
    [
      REUSABLE_RELEASE.replace(
        "subject-digest: ${{ steps.index.outputs.linux-amd64-digest }}",
        "subject-digest: ${{ steps.index.outputs.digest }}",
      ),
      "platform-registry-attestation",
    ],
    [REUSABLE_RELEASE.replace("- name: Attest published image index", "- name: Omit index attestation"), "image-registry-attestation"],
    [
      REUSABLE_RELEASE.replace("linux/arm64) expected_architecture=ARM64", "linux/arm64) expected_architecture=X64"),
      "native-platform-builds",
    ],
    [REUSABLE_RELEASE.replace('command + ["--dry-run", *sources]', "command + sources"), "multi-platform-index"],
    [
      REUSABLE_RELEASE.replace('published_images = verify(json.loads(published), platforms, "published")', "published_images = planned_images"),
      "multi-platform-index",
    ],
    [REUSABLE_RELEASE.replace("if published_images != planned_images:", "if False:"), "multi-platform-index"],
    [replaceInJob(REUSABLE_RELEASE, "image", "provenance: mode=max", "provenance: false"), "image-sbom-provenance"],
  ];
  for (const [source, evidence] of cases) {
    assert.notEqual(source, REUSABLE_RELEASE, evidence);
    assert.ok(renderReleaseContract(source, scenario).issues.includes(`missing release evidence: ${evidence}`), evidence);
  }
  const doublePublish = REUSABLE_RELEASE.replace(
    "        if: inputs.publish-image && inputs.platforms == 'linux/amd64'\n        uses: docker/build-push-action@",
    "        if: inputs.publish-image\n        uses: docker/build-push-action@",
  );
  assert.notEqual(doublePublish, REUSABLE_RELEASE);
  assert.ok(renderReleaseContract(doublePublish, scenario).issues.includes(
    "a multi-platform release must not also publish the single-platform image",
  ));
  assert.ok(workflowContractIssues(".github/workflows/reusable-release.yml", doublePublish).some(
    (issue) => issue.includes("build image steps must be gated"),
  ));
  const publishLeak = REUSABLE_RELEASE.replace(
    "    needs: [identity, publish]\n    if: inputs.publish-image && inputs.platforms == 'linux/amd64'\n",
    "    needs: [identity, publish]\n    if: inputs.publish-image\n",
  );
  assert.notEqual(publishLeak, REUSABLE_RELEASE);
  assert.ok(renderReleaseContract(publishLeak, scenario).issues.includes(
    "a multi-platform release must not also publish the single-platform image",
  ));
  assert.ok(workflowContractIssues(".github/workflows/reusable-release.yml", publishLeak).some(
    (issue) => issue.includes("publish-image must run with exactly"),
  ));
  const singleLeak = REUSABLE_RELEASE.replace(
    "  image-index:\n    name: Multi-platform image index\n    needs: [identity, publish, image]\n    if: inputs.publish-image && inputs.platforms != 'linux/amd64'\n",
    "  image-index:\n    name: Multi-platform image index\n    needs: [identity, publish, image]\n    if: inputs.publish-image\n",
  );
  assert.notEqual(singleLeak, REUSABLE_RELEASE);
  assert.ok(renderReleaseContract(singleLeak, fixture("container-release.json")).issues.includes(
    "a single-platform release must not render the multi-platform image jobs",
  ));
  assert.ok(workflowContractIssues(".github/workflows/reusable-release.yml", singleLeak).some(
    (issue) => issue.includes("image-index must run with exactly"),
  ));
});

test("rejects emulated, unmatrixed, or drifting multi-platform image wiring", () => {
  const path = ".github/workflows/reusable-release.yml";
  const cases = [
    [
      REUSABLE_RELEASE.replace(
        "      - name: Verify native image runner\n",
        "      - name: Set up emulation\n        run: docker run --privileged tonistiigi/binfmt --install arm64\n\n      - name: Verify native image runner\n",
      ),
      "not under emulation",
    ],
    [
      REUSABLE_RELEASE.replace(
        "    runs-on: ${{ matrix.platform == 'linux/arm64' && inputs.arm64-runner || inputs.runner }}\n",
        "    runs-on: ${{ inputs.runner }}\n",
      ),
      "inputs.arm64-runner || inputs.runner }}",
    ],
    [
      REUSABLE_RELEASE.replace("path: ${{ runner.temp }}/image-layouts/linux-arm64\n", "path: ${{ runner.temp }}/image-layouts\n"),
      "path: ${{ runner.temp }}/image-layouts/linux-arm64",
    ],
    [
      REUSABLE_RELEASE.replace(
        'runner_slug = re.sub(r"[^a-z0-9]+", "-", os.environ["BUILDKIT_CACHE_RUNNER"].lower()).strip("-")\n          key_prefix',
        'runner_slug = "shared"\n          key_prefix',
      ).replace(
        'runner_slug = re.sub(r"[^a-z0-9]+", "-", os.environ["BUILDKIT_CACHE_RUNNER"].lower()).strip("-")\n          key_prefix',
        'runner_slug = "other"\n          key_prefix',
      ),
      "share one BuildKit cache-mount resolver",
    ],
  ];
  for (const [source, expected] of cases) {
    assert.notEqual(source, REUSABLE_RELEASE, expected);
    assert.ok(workflowContractIssues(path, source).some((issue) => issue.includes(expected)), expected);
  }
});

test("the image layout check selects the attested image manifest from the handed-off layout and fails closed", () => {
  const build = `sha256:${"7".repeat(64)}`;
  const environment = { LAYOUT_DIRECTORY: "{layouts}/linux-arm64", PLATFORM: "linux/arm64" };
  const arm64 = syntheticImageIndex(["linux/arm64"]);
  const layouts = { "linux-arm64": layoutIndex(build) };
  const resolved = runReleaseImageRuntime("Verify image layout", environment, { inspect: arm64, layouts });
  assert.equal(resolved.status, 0, resolved.stdout + resolved.stderr);
  const source = `oci-layout://${resolved.layoutRoot}/linux-arm64@${build}`;
  assert.equal(resolved.output, `build-digest=${build}\ndigest=sha256:${"1".repeat(64)}\nsource=${source}\n`);
  assert.deepEqual(resolved.calls, [`buildx imagetools inspect --raw ${source}`]);

  // The single-platform build names no platform and accepts its one image manifest.
  const single = runReleaseImageRuntime("Verify image layout", { ...environment, PLATFORM: "" }, { inspect: arm64, layouts });
  assert.equal(single.status, 0, single.stdout + single.stderr);
  assert.match(single.output, new RegExp(`^digest=sha256:${"1".repeat(64)}$`, "m"));

  const failures = [
    [environment, { "linux-arm64": null }, arm64, "has no readable index.json", 0],
    [environment, { "linux-arm64": "not json" }, arm64, "has no readable index.json", 0],
    [environment, { "linux-arm64": { ...layoutIndex(build), manifests: [...layoutIndex(build).manifests, ...layoutIndex(build).manifests] } }, arm64, "must hold exactly one image", 0],
    [environment, { "linux-arm64": layoutIndex("sha256:latest") }, arm64, "does not name an immutable sha256 digest", 0],
    [{ ...environment, PLATFORM: "linux/amd64" }, layouts, arm64, "exactly one linux/amd64 image manifest", 1],
    [environment, layouts, syntheticImageIndex(["linux/arm64"], { attested: [] }), "no BuildKit provenance attestation", 1],
    [environment, layouts, syntheticImageIndex(MULTI_PLATFORM), "exactly one linux/arm64 image manifest", 1],
    [{ ...environment, PLATFORM: "" }, layouts, syntheticImageIndex(MULTI_PLATFORM), "exactly one image manifest", 1],
    [environment, layouts, { schemaVersion: 2, mediaType: OCI_MANIFEST }, "index carrying its BuildKit provenance", 1],
  ];
  for (const [env, layoutFiles, inspect, expected, calls] of failures) {
    const runtime = runReleaseImageRuntime("Verify image layout", env, { inspect, layouts: layoutFiles });
    assert.notEqual(runtime.status, 0, expected);
    assert.match(runtime.stdout, new RegExp(expected), expected);
    assert.equal(runtime.output, "", expected);
    assert.equal(runtime.calls.length, calls, expected);
  }
});

test("the image publisher pushes exactly the verified layout under the version tag", () => {
  const image = "ghcr.io/groovemap-music/fixture-container-worker";
  const build = `sha256:${"7".repeat(64)}`;
  const source = `oci-layout:///runner/temp/image-layout@${build}`;
  const environment = { IMAGE: image, IMAGE_TAGS: `${image}:v1.2.3\n`, SOURCE: source, BUILD_DIGEST: build };
  const published = runReleaseImageRuntime("Publish and verify versioned image", environment, { indexDigest: build });
  assert.equal(published.status, 0, published.stdout + published.stderr);
  assert.equal(published.output, `digest=${build}\n`);
  assert.equal(published.calls.length, 2);
  // The unverified push gets only a staging tag; the version tag is written from the verified digest.
  assert.match(published.calls[0], new RegExp(`^buildx imagetools create --tag ${image}:staging-7{12} --metadata-file \\S+ ${source.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`));
  assert.match(published.calls[1], new RegExp(`^buildx imagetools create --tag ${image}:v1\\.2\\.3 --metadata-file \\S+ ${image}@${build}$`));

  const failures = [
    [environment, { indexDigest: `sha256:${"8".repeat(64)}` }, "differs from the image the build job verified", 1],
    [environment, { metadata: { "image.name": image } }, "differs from the image the build job verified", 1],
    [{ ...environment, BUILD_DIGEST: "" }, {}, "did not report an immutable sha256 digest", 0],
    [{ ...environment, SOURCE: `oci-layout:///runner/temp/image-layout@sha256:${"8".repeat(64)}` }, {}, "did not report an immutable sha256 digest", 0],
    [{ ...environment, IMAGE_TAGS: `${image}:latest-other\nghcr.io/other/image:v1.2.3` }, {}, "tagged only with its version tag", 0],
    [{ ...environment, IMAGE_TAGS: "" }, {}, "tagged only with its version tag", 0],
  ];
  for (const [env, options, expected, calls] of failures) {
    const runtime = runReleaseImageRuntime("Publish and verify versioned image", env, { indexDigest: build, ...options });
    assert.notEqual(runtime.status, 0, expected);
    assert.match(runtime.stdout, new RegExp(expected), expected);
    assert.equal(runtime.output, "", expected);
    assert.equal(runtime.calls.length, calls, expected);
    // A digest mismatch must never leave a version tag on the unverified image.
    assert.ok(runtime.calls.every((call) => !call.includes(":v1.2.3")), expected);
  }
});

test("the index publisher verifies the planned and published index before attesting it", () => {
  const image = "ghcr.io/groovemap-music/fixture-container";
  const amd64Build = `sha256:${"5".repeat(64)}`;
  const arm64Build = `sha256:${"6".repeat(64)}`;
  const environment = {
    IMAGE: image,
    PLATFORM_LIST: JSON.stringify(MULTI_PLATFORM),
    IMAGE_TAGS: `${image}:v1.2.3\n`,
    IMAGE_SOURCE: "https://github.com/groovemap-music/fixture-container",
    IMAGE_REVISION: "0123456789abcdef0123456789abcdef01234567",
    IMAGE_VERSION: "v1.2.3",
    LAYOUT_DIRECTORY: "{layouts}",
  };
  const layouts = { "linux-amd64": layoutIndex(amd64Build), "linux-arm64": layoutIndex(arm64Build) };
  const configs = { [amd64Build]: imageConfig(IMAGE_LABELS), [arm64Build]: imageConfig(IMAGE_LABELS) };
  const complete = syntheticImageIndex(MULTI_PLATFORM);
  const published = runReleaseImageRuntime("Create and verify multi-platform image index", environment, {
    inspect: complete,
    planned: complete,
    layouts,
    configs,
  });
  assert.equal(published.status, 0, published.stdout + published.stderr);
  assert.equal(published.output, [
    `digest=sha256:${"9".repeat(64)}`,
    `linux-amd64-digest=sha256:${"1".repeat(64)}`,
    `linux-arm64-digest=sha256:${"2".repeat(64)}`,
    "",
  ].join("\n"));
  const amd64Source = `oci-layout://${published.layoutRoot}/linux-amd64@${amd64Build}`;
  const arm64Source = `oci-layout://${published.layoutRoot}/linux-arm64@${arm64Build}`;
  const annotations = [
    "--annotation index:org.opencontainers.image.description=Fixture container image description.",
    "--annotation index:org.opencontainers.image.source=https://github.com/groovemap-music/fixture-container",
    "--annotation index:org.opencontainers.image.revision=0123456789abcdef0123456789abcdef01234567",
    "--annotation index:org.opencontainers.image.version=v1.2.3",
    "--annotation index:org.opencontainers.image.licenses=Apache-2.0",
  ].join(" ");
  const create = `buildx imagetools create ${annotations} --tag ${image}:v1.2.3`;
  const sources = `${amd64Source} ${arm64Source}`;
  assert.equal(published.calls.length, 5);
  assert.equal(published.calls[0], `buildx imagetools inspect --format {{json .Image}} ${amd64Source}`);
  assert.equal(published.calls[1], `buildx imagetools inspect --format {{json .Image}} ${arm64Source}`);
  assert.equal(published.calls[2], `${create} --dry-run ${sources}`);
  assert.match(published.calls[3], new RegExp(`^${create.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} --metadata-file \\S+ ${sources.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$`));
  assert.equal(published.calls[4], `buildx imagetools inspect --raw ${image}@sha256:${"9".repeat(64)}`);

  const amd64Only = syntheticImageIndex(["linux/amd64"]);
  const unattested = syntheticImageIndex(MULTI_PLATFORM, { attested: ["linux/amd64"] });
  // The same platforms and attestations, but a different arm64 image than the one that was planned.
  const swapped = JSON.parse(JSON.stringify(complete).replaceAll("2".repeat(64), "3".repeat(64)));
  const failures = [
    [environment, { planned: amd64Only, inspect: complete, layouts }, "planned index must contain exactly", 3],
    [environment, { planned: unattested, inspect: complete, layouts }, "no BuildKit provenance attestation for linux/arm64", 3],
    [environment, { planned: complete, inspect: amd64Only, layouts }, "published index must contain exactly", 5],
    [environment, { planned: complete, inspect: swapped, layouts }, "references different platform images than the planned one", 5],
    [environment, { planned: complete, inspect: complete, layouts, indexDigest: "" }, "immutable sha256 digest", 4],
    [environment, { planned: complete, inspect: complete, layouts: { "linux-amd64": layouts["linux-amd64"] } }, "expected platform image layouts", 0],
    [environment, { planned: complete, inspect: complete, layouts: { ...layouts, "linux-arm64": layoutIndex("latest") } }, "linux/arm64 image layout does not name an immutable sha256 digest", 0],
    [environment, { planned: complete, inspect: complete, layouts: { ...layouts, "linux-arm64": null } }, "linux/arm64 image layout does not name an immutable sha256 digest", 0],
    [{ ...environment, IMAGE_TAGS: `${image}:latest-other\nghcr.io/other/image:v1.2.3` }, { planned: complete, inspect: complete, layouts }, "only with the image's version tag", 0],
  ];
  for (const [env, options, expected, calls] of failures) {
    const runtime = runReleaseImageRuntime("Create and verify multi-platform image index", env, { configs, ...options });
    assert.notEqual(runtime.status, 0, expected);
    assert.match(runtime.stdout, new RegExp(expected), expected);
    assert.equal(runtime.output, "", expected);
    assert.equal(runtime.calls.length, calls, expected);
  }
});

test("the index publisher annotates the index from the platform image labels and fails on missing or mismatched ones", () => {
  const image = "ghcr.io/groovemap-music/fixture-container";
  const amd64Build = `sha256:${"5".repeat(64)}`;
  const arm64Build = `sha256:${"6".repeat(64)}`;
  const environment = {
    IMAGE: image,
    PLATFORM_LIST: JSON.stringify(MULTI_PLATFORM),
    IMAGE_TAGS: `${image}:v1.2.3\n`,
    IMAGE_SOURCE: "https://github.com/groovemap-music/fixture-container",
    IMAGE_REVISION: "0123456789abcdef0123456789abcdef01234567",
    IMAGE_VERSION: "v1.2.3",
    LAYOUT_DIRECTORY: "{layouts}",
  };
  const layouts = { "linux-amd64": layoutIndex(amd64Build), "linux-arm64": layoutIndex(arm64Build) };
  const complete = syntheticImageIndex(MULTI_PLATFORM);
  const DESCRIPTION = "org.opencontainers.image.description";
  const run = (amd64, arm64) => runReleaseImageRuntime("Create and verify multi-platform image index", environment, {
    inspect: complete,
    planned: complete,
    layouts,
    configs: { [amd64Build]: amd64, [arm64Build]: arm64 },
  });
  const without = (labels, key) => Object.fromEntries(Object.entries(labels).filter(([name]) => name !== key));

  // The description comes from the image labels, not from anything the repository publishes.
  const present = run(imageConfig(IMAGE_LABELS), imageConfig(IMAGE_LABELS));
  assert.equal(present.status, 0, present.stdout + present.stderr);
  assert.ok(present.calls.some((call) => call.includes("--annotation index:org.opencontainers.image.description=Fixture container image description.")));
  assert.ok(present.calls.some((call) => call.includes("--annotation index:org.opencontainers.image.licenses=Apache-2.0")));

  // Source and licenses are annotated only where the images label them.
  const minimal = { [DESCRIPTION]: "Only a description." };
  const bare = run(imageConfig(minimal), imageConfig(minimal));
  assert.equal(bare.status, 0, bare.stdout + bare.stderr);
  const create = bare.calls.find((call) => call.includes("--metadata-file"));
  assert.match(create, /index:org\.opencontainers\.image\.description=Only a description\./);
  assert.match(create, /index:org\.opencontainers\.image\.source=https:\/\/github\.com\/groovemap-music\/fixture-container/);
  assert.doesNotMatch(create, /image\.licenses/);

  const failures = [
    [imageConfig(without(IMAGE_LABELS, DESCRIPTION)), imageConfig(IMAGE_LABELS), "linux/amd64 image must set the org.opencontainers.image.description label"],
    [imageConfig(IMAGE_LABELS), imageConfig({ ...IMAGE_LABELS, [DESCRIPTION]: "  " }), "linux/arm64 image must set the org.opencontainers.image.description label"],
    [imageConfig(undefined), imageConfig(undefined), "must set the org.opencontainers.image.description label"],
    [imageConfig(IMAGE_LABELS), imageConfig({ ...IMAGE_LABELS, [DESCRIPTION]: "postgres:18-alpine" }), "disagree on the org.opencontainers.image.description label"],
    [imageConfig(IMAGE_LABELS), imageConfig({ ...IMAGE_LABELS, "org.opencontainers.image.licenses": "MIT" }), "disagree on the org.opencontainers.image.licenses label"],
    [imageConfig(IMAGE_LABELS), imageConfig(without(IMAGE_LABELS, "org.opencontainers.image.licenses")), "does not set the org.opencontainers.image.licenses label"],
  ];
  for (const [amd64, arm64, expected] of failures) {
    const runtime = run(amd64, arm64);
    assert.notEqual(runtime.status, 0, expected);
    assert.match(runtime.stdout, new RegExp(expected), expected);
    assert.equal(runtime.output, "", expected);
    assert.ok(runtime.calls.every((call) => !call.includes("imagetools create")), expected);
  }
});

test("the index publisher reads the index digest from the buildx v0.39.1 metadata shape", () => {
  const image = "ghcr.io/groovemap-music/fixture-container";
  const amd64Build = `sha256:${"5".repeat(64)}`;
  const arm64Build = `sha256:${"6".repeat(64)}`;
  const indexDigest = `sha256:${"9".repeat(64)}`;
  const environment = {
    IMAGE: image,
    PLATFORM_LIST: JSON.stringify(MULTI_PLATFORM),
    IMAGE_TAGS: `${image}:v1.2.3\n`,
    IMAGE_SOURCE: "https://github.com/groovemap-music/fixture-container",
    IMAGE_REVISION: "0123456789abcdef0123456789abcdef01234567",
    IMAGE_VERSION: "v1.2.3",
    LAYOUT_DIRECTORY: "{layouts}",
  };
  const layouts = { "linux-amd64": layoutIndex(amd64Build), "linux-arm64": layoutIndex(arm64Build) };
  const complete = syntheticImageIndex(MULTI_PLATFORM);
  const run = (options) => runReleaseImageRuntime("Create and verify multi-platform image index", environment, {
    inspect: complete,
    planned: complete,
    layouts,
    configs: { [amd64Build]: imageConfig(IMAGE_LABELS), [arm64Build]: imageConfig(IMAGE_LABELS) },
    ...options,
  });

  // The shape buildx v0.39.1 writes: the digest is only under containerimage.descriptor.
  const real = run({ metadata: buildxMetadata(image, indexDigest) });
  assert.equal(real.status, 0, real.stdout + real.stderr);
  assert.match(real.output, new RegExp(`^digest=${indexDigest}$`, "m"));
  assert.equal(real.calls.length, 5);
  assert.equal(real.calls[4], `buildx imagetools inspect --raw ${image}@${indexDigest}`);

  // Older buildx releases report containerimage.digest, which is still accepted.
  const legacy = run({ metadata: { "containerimage.digest": indexDigest } });
  assert.equal(legacy.status, 0, legacy.stdout + legacy.stderr);
  assert.match(legacy.output, new RegExp(`^digest=${indexDigest}$`, "m"));

  const failures = [
    [{ "image.name": image }, "did not report an immutable sha256 digest"],
    [{ "containerimage.descriptor": { mediaType: OCI_INDEX, size: 1234 }, "image.name": image }, "did not report an immutable sha256 digest"],
    [buildxMetadata(image, "sha256:not-a-digest"), "did not report an immutable sha256 digest"],
    [buildxMetadata(image, `sha256:${"A".repeat(64)}`), "did not report an immutable sha256 digest"],
    [{ "containerimage.descriptor": "sha256:" + "9".repeat(64), "image.name": image }, "did not report an immutable sha256 digest"],
  ];
  for (const [metadata, expected] of failures) {
    const runtime = run({ metadata });
    assert.notEqual(runtime.status, 0, expected);
    assert.match(runtime.stdout + runtime.stderr, new RegExp(expected), expected);
    assert.equal(runtime.output, "", expected);
    assert.equal(runtime.calls.length, 4, expected);
  }
});

test("validates optional extra test-artifact paths and retains them on success and failure", () => {
  const empty = runStepBash("validate", "Validate extra test-artifact paths", { ARTIFACT_PATHS: "" });
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.output, /^paths-json=\[\]$/m);

  const declared = "test-results/image-themes\nscreenshots/login.png";
  const accepted = runStepBash("validate", "Validate extra test-artifact paths", { ARTIFACT_PATHS: declared });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.output, /^paths-json=\["test-results\/image-themes","screenshots\/login\.png"\]$/m);

  for (const bad of [
    "/abs/path",
    "../escape",
    "./relative",
    "shots/",
    "shots/*.png",
    "a,b",
    "!excluded",
    "dup.png\ndup.png",
    "one.png\n\ntwo.png",
    " padded.png",
    "carriage\rreturn.png",
  ]) {
    const rejected = runStepBash("validate", "Validate extra test-artifact paths", { ARTIFACT_PATHS: bad });
    assert.notEqual(rejected.status, 0, `${JSON.stringify(bad)} must be rejected`);
  }

  const validateJob = parseWorkflowDefinition(REUSABLE_CI).jobs.find((job) => job.id === "validate");
  const retain = validateJob.steps.find((step) => step.name === "Retain extra test artifacts");
  assert.match(retain.raw, /^        if: always\(\) && steps\.stage-artifacts\.outcome == 'success'$/m);
  assert.match(retain.raw, /^          if-no-files-found: warn$/m);
  assert.match(retain.raw, /^          retention-days: 14$/m);
});

test("stages declared test artifacts that exist and rejects symlinks inside them", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-artifact-stage-"));
  const workspace = resolve(directory, "workspace");
  const runnerTemp = resolve(directory, "runner");
  const output = resolve(directory, "github-output");
  try {
    mkdirSync(resolve(workspace, "test-results/image-themes"), { recursive: true });
    mkdirSync(runnerTemp);
    writeFileSync(resolve(workspace, "test-results/image-themes/dark.png"), "synthetic");
    const environment = {
      GITHUB_WORKSPACE: workspace,
      RUNNER_TEMP: runnerTemp,
      GITHUB_OUTPUT: output,
      ARTIFACT_PATHS_JSON: JSON.stringify(["test-results/image-themes", "missing/never-produced.png"]),
    };
    const staged = runWorkflowPythonStep("Stage extra test artifacts", environment);
    assert.equal(staged.status, 0, staged.stderr);
    assert.match(staged.stdout + staged.stderr, /::warning::declared test artifact was not produced: missing\/never-produced\.png/);
    const root = resolve(runnerTemp, "groovemap-test-artifacts");
    assert.equal(
      readFileSync(resolve(root, "workspace/test-results/image-themes/dark.png"), "utf8"),
      "synthetic",
    );
    assert.match(readFileSync(output, "utf8"), new RegExp(`^artifact-root=${root.replaceAll("/", "\\/")}$`, "m"));

    symlinkSync("/etc/hosts", resolve(workspace, "test-results/image-themes/leak.png"));
    const linked = runWorkflowPythonStep("Stage extra test artifacts", {
      ...environment,
      GITHUB_OUTPUT: resolve(directory, "second-output"),
    });
    assert.notEqual(linked.status, 0, "a symlink inside a declared artifact directory must fail closed");
    assert.match(linked.stderr, /must not contain symlinks/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// The step list ci.yml carried until 2026-12-14: hand-copied, on the runner's own Node, and missing
// the two shared-validator test files the Justfile runs.
const HAND_COPIED_CI = `name: CI

on:
  pull_request:

permissions:
  contents: read

jobs:
  validate:
    runs-on: ubuntu-24.04
    steps:
      - name: Check out repository
        uses: actions/checkout@${"b".repeat(40)} # v7.0.1
      - name: Validate syntax
        run: |
          node --check scripts/validate.mjs
      - name: Run behavior tests
        run: |
          node --test scripts/validate.test.mjs
          python3 scripts/signed-codecov.test.py
      - name: Validate repository policy
        run: node scripts/validate.mjs
`;
const LIVE_CI = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
const LIVE_JUSTFILE = readFileSync(resolve(ROOT, "Justfile"), "utf8");

test("repository CI installs the pinned toolchain and runs the same just check gate as contributors", () => {
  assert.deepEqual(selfCiIssues(LIVE_CI, LIVE_JUSTFILE), []);
  const issues = selfCiIssues(HAND_COPIED_CI, LIVE_JUSTFILE);
  assert.ok(issues.includes("CI must install the .mise.toml toolchain with the pinned jdx/mise-action"), issues.join("\n"));
  assert.ok(issues.includes("CI must run `just check`"), issues.join("\n"));
  for (const command of ["node --check scripts/validate.mjs", "python3 scripts/signed-codecov.test.py", "node scripts/validate.mjs"]) {
    assert.ok(issues.some((issue) => issue.endsWith(`not a hand-copied command: ${command}`)), command);
  }
});

test("repository CI rejects a toolchain installed late, a gated or skippable check, and unknown recipes", () => {
  const mise = LIVE_CI.match(/      - name: Install pinned repository tools\n(?:        .*\n)+/)[0];
  const checkStep = "      - name: Run repository check\n        run: just check\n";
  assert.ok(LIVE_CI.includes(mise) && LIVE_CI.includes(checkStep));
  const late = LIVE_CI.replace(mise, "").replace(checkStep, checkStep + mise);
  assert.deepEqual(selfCiIssues(late, LIVE_JUSTFILE), ["CI must install the .mise.toml toolchain before it runs `just check`"]);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace("          install: true\n", "          install: false\n"), LIVE_JUSTFILE), [
    "CI's jdx/mise-action step must set install: true",
  ]);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace(checkStep, checkStep.replace("        run:", "        if: false\n        run:")), LIVE_JUSTFILE), [
    "CI's `just check` step must not be conditional",
  ]);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace(checkStep, checkStep + "        continue-on-error: true\n"), LIVE_JUSTFILE), [
    "CI must not continue past a failed step",
  ]);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace("run: just hygiene --history", "run: just deploy"), LIVE_JUSTFILE), [
    'CI step "Reject committed bytecode and local home paths" runs a recipe the Justfile does not define: deploy',
  ]);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace("run: just check", "run: |\n          just check\n          true"), LIVE_JUSTFILE), [
    'CI step "Run repository check" must run a Justfile recipe, not a hand-copied command: true',
  ]);
});

test("just check runs every behavior test under scripts/", () => {
  const testFiles = readdirSync(resolve(ROOT, "scripts"))
    .filter((name) => /\.test\.(?:mjs|py)$/.test(name))
    .map((name) => `scripts/${name}`);
  assert.ok(testFiles.includes("scripts/validate-database-fixtures.test.py"));
  assert.ok(testFiles.includes("scripts/validate-python-policy.test.py"));
  assert.deepEqual(justfileTestCoverageIssues(LIVE_JUSTFILE, testFiles), []);

  const dropped = LIVE_JUSTFILE.replace(/^.*scripts\/validate-python-policy\.test\.py\n/m, "");
  assert.deepEqual(justfileTestCoverageIssues(dropped, testFiles), [
    "Justfile: the test recipe does not run scripts/validate-python-policy.test.py",
  ]);
  assert.deepEqual(justfileTestCoverageIssues(LIVE_JUSTFILE.replace(/^check: test lint$/m, "check: lint"), testFiles), [
    "Justfile: the check recipe must depend on test",
  ]);
});

test("a shared validator made a no-op fails its behavior test, so just check fails in CI", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "noop-validators-"));
  try {
    cpSync(resolve(ROOT, "fixtures/database-fixtures"), resolve(directory, "fixtures/database-fixtures"), { recursive: true });
    for (const [action, testFile] of [
      ["validate-database-fixtures", "scripts/validate-database-fixtures.test.py"],
      ["validate-python-policy", "scripts/validate-python-policy.test.py"],
    ]) {
      const actionDirectory = resolve(directory, ".github/actions", action);
      mkdirSync(actionDirectory, { recursive: true });
      cpSync(resolve(ROOT, ".github/actions", action, "action.yml"), resolve(actionDirectory, "action.yml"));
      writeFileSync(resolve(actionDirectory, "validate.py"), "import sys\nsys.exit(0)\n");
      mkdirSync(resolve(directory, "scripts"), { recursive: true });
      cpSync(resolve(ROOT, testFile), resolve(directory, testFile));
      const result = spawnSync("python3", ["-B", testFile], { cwd: directory, encoding: "utf8" });
      assert.notEqual(result.status, 0, `${testFile} must fail against a no-op validator`);
      assert.match(result.stderr, /AssertionError/, testFile);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

// --- Shipped gates cannot be switched off (2026-12-14 ship-readiness finding F1) -------------------
// The judge made 18 one-line edits to the reusable workflows; 14 passed both `node scripts/validate.mjs`
// and this suite. The cases below run each guard's real program with bad input and replay each edit.

const CI_PATH = ".github/workflows/reusable-ci.yml";
const RELEASE_PATH = ".github/workflows/reusable-release.yml";

function workflowStep(workflow, jobId, stepName) {
  const job = parseWorkflowDefinition(workflow).jobs.find((candidate) => candidate.id === jobId);
  const step = job?.steps.find((candidate) => candidate.name === stepName);
  assert.ok(step, `${jobId} must contain ${stepName}`);
  assert.equal(typeof step.run, "string", `${stepName} must run a program`);
  return step;
}

// Run one step's program exactly as GitHub's `shell: bash` would, in a scratch working directory.
function runWorkflowStep(workflow, jobId, stepName, environment, { files = {} } = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-gate-"));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(resolve(directory, path)), { recursive: true });
      writeFileSync(resolve(directory, path), content);
    }
    return spawnSync("bash", [...GITHUB_BASH, workflowStep(workflow, jobId, stepName).run], {
      cwd: directory,
      encoding: "utf8",
      env: { ...process.env, GITHUB_OUTPUT: resolve(directory, "github-output"), ...environment },
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const INTERFACE_STEP = "Validate interface and fail closed";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const VALID_INTERFACE = {
  LANGUAGE: "mixed",
  RUST_COMPILER_CACHE: "auto",
  SETUP_COMMAND: "just setup",
  CHECK_COMMAND: "just check",
  COVERAGE_COMMAND: "just coverage",
  AUDIT_COMMAND: "just audit",
  LICENSE_COMMAND: "just license-check",
  SECRET_SCAN_COMMAND: "just secret-scan",
  PACKAGE_COMMAND: "just build",
  INSTALL_COMMAND: "just install-check",
  IMAGE_COMMAND: "",
  PLATFORMS: "linux/amd64",
  COVERAGE_FILES: "coverage.xml",
  BROWSER_COVERAGE_MAPPING: "",
  E2E_SETUP_COMMAND: "",
  E2E_INSTRUMENT_COMMAND: "",
  E2E_COMMAND: "",
  E2E_POST_COMMAND: "",
  E2E_MATRIX: "false",
  REQUIRES_PRIVATE_LIBRARY: "false",
  EVENT_NAME: "pull_request",
  PRIVATE_LIBRARY_CLIENT_ID: "",
  PRIVATE_LIBRARY_PRIVATE_KEY: "",
  PRIVATE_LIBRARY_REVISION: "",
};
const PRIVATE_LIBRARY = {
  REQUIRES_PRIVATE_LIBRARY: "true",
  PRIVATE_LIBRARY_CLIENT_ID: "synthetic-client",
  PRIVATE_LIBRARY_PRIVATE_KEY: "synthetic-key-material",
  PRIVATE_LIBRARY_REVISION: SHA,
};
const runInterface = (environment, workflow = REUSABLE_CI) =>
  runWorkflowStep(workflow, "validate", INTERFACE_STEP, { ...VALID_INTERFACE, ...environment });

test("the CI interface step exits non-zero on a blank required input", () => {
  const accepted = runInterface({});
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  for (const name of [
    "SETUP_COMMAND", "CHECK_COMMAND", "COVERAGE_COMMAND", "AUDIT_COMMAND", "LICENSE_COMMAND",
    "SECRET_SCAN_COMMAND", "PACKAGE_COMMAND", "INSTALL_COMMAND", "COVERAGE_FILES",
  ]) {
    for (const blank of ["", "  \n\t"]) {
      const rejected = runInterface({ [name]: blank });
      assert.notEqual(rejected.status, 0, `${name}=${JSON.stringify(blank)}`);
      assert.match(rejected.stdout, /required validation inputs must not be blank/, name);
    }
  }
  for (const [environment, message] of [
    [{ LANGUAGE: "go" }, /language must be python, rust, node, or mixed/],
    [{ RUST_COMPILER_CACHE: "always" }, /rust-compiler-cache must be auto, on, or off/],
    [{ E2E_COMMAND: "just e2e" }, /e2e-post-command is required/],
  ]) {
    const rejected = runInterface(environment);
    assert.notEqual(rejected.status, 0, JSON.stringify(environment));
    assert.match(rejected.stdout, message);
  }
});

test("a fork pull request stops at the private library with a maintainer message and says so in the summary", () => {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-fork-"));
  try {
    const summary = resolve(directory, "summary.md");
    const fork = { GITHUB_REPOSITORY: "example/public", GITHUB_STEP_SUMMARY: summary, PR_HEAD_REPO: "contributor/public" };
    const rejected = runInterface({ ...PRIVATE_LIBRARY, PRIVATE_LIBRARY_PRIVATE_KEY: "", ...fork });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stdout, /fork pull request cannot run the full gate.*maintainer must/);
    assert.match(readFileSync(summary, "utf8"), /Fork pull request/);
    // Without the private library the gate has nothing credentialed to skip: it runs, flagged in the summary.
    const accepted = runInterface(fork);
    assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
    // Same-repository pull requests, pushes and an absent head repository are never forks.
    for (const environment of [{ ...fork, PR_HEAD_REPO: "example/public" }, { ...fork, PR_HEAD_REPO: "" }, { ...fork, EVENT_NAME: "push" }]) {
      const ordinary = runInterface({ ...PRIVATE_LIBRARY, ...environment });
      assert.equal(ordinary.status, 0, ordinary.stdout + ordinary.stderr);
      assert.match(ordinary.stdout, /^(?![\s\S]*fork pull request)/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the workflows never use pull_request_target and the fork flag reaches both Codecov uploads", () => {
  assert.doesNotMatch(REUSABLE_CI, /pull_request_target/);
  assert.match(REUSABLE_CI, /PR_HEAD_REPO: \$\{\{ github\.event\.pull_request\.head\.repo\.full_name \|\| '' \}\}/);
  assert.equal(REUSABLE_CI.split("fork-pull-request != 'true' }}").length, 3);
});

test("both workflows' private-library guards exit non-zero on missing credentials or a mutable revision", () => {
  const accepted = runInterface(PRIVATE_LIBRARY);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  const releaseGuard = "Validate private-library inputs and fail closed";
  const runGuards = (environment) => [
    ["reusable-ci validate", runInterface({ ...PRIVATE_LIBRARY, ...environment })],
    ...["build", "image"].map((job) => [
      `reusable-release ${job}`,
      runWorkflowStep(REUSABLE_RELEASE, job, releaseGuard, { ...PRIVATE_LIBRARY, ...environment }),
    ]),
  ];
  for (const [label, result] of runGuards({})) assert.equal(result.status, 0, `${label}: ${result.stdout}`);
  for (const [environment, message] of [
    [{ PRIVATE_LIBRARY_CLIENT_ID: "" }, /private-library GitHub App credentials are required/],
    [{ PRIVATE_LIBRARY_PRIVATE_KEY: "" }, /private-library GitHub App credentials are required/],
    [{ PRIVATE_LIBRARY_REVISION: "main" }, /private-library-revision must be a full lowercase commit SHA/],
    [{ PRIVATE_LIBRARY_REVISION: SHA.toUpperCase() }, /private-library-revision must be a full lowercase commit SHA/],
  ]) {
    for (const [label, result] of runGuards(environment)) {
      assert.notEqual(result.status, 0, `${label}: ${JSON.stringify(environment)}`);
      assert.match(result.stdout, message, label);
    }
  }
});

const IDENTITY_STEP = "Enforce version-tag trigger and repository identity";
const VALID_IDENTITY = {
  EVENT_NAME: "push",
  REF: "refs/tags/v1.2.3",
  REPOSITORY_NAME: "fixture-container",
  ACTUAL_REPOSITORY_NAME: "fixture-container",
  REVISION: SHA,
  IMAGE_VARIANT: "",
  ARTIFACT_VARIANT: "",
  TAG_NAME: "v1.2.3",
  PUBLISH_IMAGE: "true",
  PLATFORMS: "linux/amd64",
};
const runIdentity = (environment, workflow = REUSABLE_RELEASE) =>
  runWorkflowStep(workflow, "identity", IDENTITY_STEP, { ...VALID_IDENTITY, ...environment });

test("the release identity step exits non-zero for anything but a pushed version tag of this repository", () => {
  const accepted = runIdentity({});
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  for (const [environment, message] of [
    [{ REF: "refs/heads/main", TAG_NAME: "main" }, /restricted to pushed version tags/],
    [{ REF: "refs/heads/v1" }, /restricted to pushed version tags/],
    [{ REF: "refs/tags/latest" }, /restricted to pushed version tags/],
    [{ REF: "refs/tags/v0-do-not-ship", TAG_NAME: "v0-do-not-ship" }, /restricted to pushed version tags/],
    [{ REF: "refs/tags/v9junk", TAG_NAME: "v9junk" }, /restricted to pushed version tags/],
    [{ REF: "refs/tags/v1", TAG_NAME: "v1" }, /restricted to pushed version tags/],
    [{ REF: "refs/tags/v1.2.3-", TAG_NAME: "v1.2.3-" }, /restricted to pushed version tags/],
    [{ EVENT_NAME: "workflow_dispatch" }, /restricted to pushed version tags/],
    [{ EVENT_NAME: "pull_request", REF: "refs/pull/7/merge" }, /restricted to pushed version tags/],
    [{ ACTUAL_REPOSITORY_NAME: "another-repository" }, /repository-name must exactly match/],
    [{ REVISION: SHA.slice(0, 12) }, /image revision must be a full lowercase commit SHA/],
    [{ IMAGE_VARIANT: "Worker" }, /image-variant must be a lowercase OCI name suffix/],
    [{ PLATFORMS: "linux/arm64" }, /platforms must be linux\/amd64 or linux\/amd64,linux\/arm64/],
    [{ PLATFORMS: "linux/amd64,linux/arm64", PUBLISH_IMAGE: "false" }, /multi-platform platforms value requires publish-image/],
  ]) {
    const rejected = runIdentity(environment);
    assert.notEqual(rejected.status, 0, JSON.stringify(environment));
    assert.match(rejected.stdout, message, JSON.stringify(environment));
  }
});

test("the release identity step accepts semver tags including a prerelease", () => {
  for (const tag of ["v1.2.3", "v10.20.30-rc.1"]) {
    const result = runIdentity({ REF: `refs/tags/${tag}`, TAG_NAME: tag });
    assert.equal(result.status, 0, tag + result.stdout + result.stderr);
  }
});

test("the release refuses a tag whose commit is not on the default branch", () => {
  const step = workflowStep(REUSABLE_RELEASE, "build", "Require the tagged commit to be on the default branch").run;
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-release-ancestry-"));
  try {
    const git = (...args) => {
      const result = spawnSync("git", args, { cwd: resolve(directory, "work"), encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const init = (...args) => spawnSync("git", args, { cwd: directory, encoding: "utf8" });
    init("init", "--bare", "--initial-branch=main", "origin.git");
    init("clone", resolve(directory, "origin.git"), "work");
    git("config", "user.email", "t@example.invalid");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-m", "merged");
    git("branch", "-M", "main");
    git("push", "origin", "main");
    const merged = git("rev-parse", "HEAD");
    git("checkout", "-b", "unreviewed");
    git("commit", "--allow-empty", "-m", "unreviewed");
    git("push", "origin", "unreviewed");
    const unmerged = git("rev-parse", "HEAD");
    const run = (revision, branch = "main", checkedOut = revision) => {
      git("checkout", "-q", "--detach", checkedOut);
      return spawnSync("bash", [...GITHUB_BASH, step], {
        cwd: resolve(directory, "work"),
        encoding: "utf8",
        env: { ...process.env, REVISION: revision, DEFAULT_BRANCH: branch },
      });
    };
    assert.equal(run(merged).status, 0);
    const rejected = run(unmerged);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stdout, /reachable from main/);
    assert.notEqual(run(merged, "").status, 0);
    const moved = run(merged, "main", unmerged);
    assert.notEqual(moved.status, 0);
    assert.match(moved.stdout, /no longer points at the commit/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const CHECKSUM_STEP = "Verify checksums, notices, SBOM, and artifact set";
const sha256 = (content) => createHash("sha256").update(content).digest("hex");
const RELEASE_FILES = (() => {
  const artifact = "synthetic release artifact\n";
  return {
    "dist/fixture-container.tar.gz": artifact,
    "dist/THIRD_PARTY_NOTICES.json": "[]\n",
    "dist/sbom.json": "{\"bomFormat\":\"CycloneDX\"}\n",
    "dist/SHA256SUMS": `${sha256(artifact)}  fixture-container.tar.gz\n`,
  };
})();
const VALID_CHECKSUM_ENVIRONMENT = {
  CHECKSUMS_PATH: "dist/SHA256SUMS",
  NOTICES_PATH: "dist/THIRD_PARTY_NOTICES.json",
  SBOM_PATH: "dist/sbom.json",
  ARTIFACT_PATH: "dist/fixture-container.tar.gz",
};
const runChecksums = (files, environment = {}, workflow = REUSABLE_RELEASE, job = "build") =>
  runWorkflowStep(workflow, job, CHECKSUM_STEP, { ...VALID_CHECKSUM_ENVIRONMENT, ...environment }, { files });

test("the release checksum step exits non-zero on a tampered artifact or missing evidence", () => {
  for (const job of ["build", "publish"]) {
    const accepted = runChecksums(RELEASE_FILES, {}, REUSABLE_RELEASE, job);
    assert.equal(accepted.status, 0, job + accepted.stdout + accepted.stderr);
    const tampered = runChecksums({ ...RELEASE_FILES, "dist/fixture-container.tar.gz": "replaced\n" }, {}, REUSABLE_RELEASE, job);
    assert.notEqual(tampered.status, 0, job);
  }
  const without = (path) => Object.fromEntries(Object.entries(RELEASE_FILES).filter(([name]) => name !== path));
  for (const [label, files, environment] of [
    ["tampered artifact", { ...RELEASE_FILES, "dist/fixture-container.tar.gz": "replaced\n" }, {}],
    ["artifact listed but missing", without("dist/fixture-container.tar.gz"), {}],
    ["no checksum manifest", without("dist/SHA256SUMS"), {}],
    ["empty checksum manifest", { ...RELEASE_FILES, "dist/SHA256SUMS": "" }, {}],
    ["no legal notices", without("dist/THIRD_PARTY_NOTICES.json"), {}],
    ["empty SBOM", { ...RELEASE_FILES, "dist/sbom.json": "" }, {}],
    ["blank artifact path", RELEASE_FILES, { ARTIFACT_PATH: " \n" }],
  ]) {
    assert.notEqual(runChecksums(files, environment).status, 0, label);
  }
});

test("the release checksum step checks content, not just that files exist", () => {
  const artifact = "synthetic release artifact\n";
  const wheel = "dist/fixture-1.0-py3-none-any.whl";
  const sdist = "dist/fixture-1.0.tar.gz";
  const manifest = (...names) => names.map((name) => `${sha256(artifact)}  ${name.replace("dist/", "")}\n`).join("");
  const base = {
    [wheel]: artifact,
    [sdist]: artifact,
    "dist/THIRD_PARTY_NOTICES.json": "[]\n",
    "dist/sbom.json": "{\"bomFormat\":\"CycloneDX\"}\n",
    "dist/SHA256SUMS": manifest(wheel, sdist),
  };
  const environment = { ARTIFACT_PATH: "dist/*.whl\ndist/*.tar.gz" };
  for (const job of ["build", "publish"]) {
    const ok = runChecksums(base, environment, REUSABLE_RELEASE, job);
    assert.equal(ok.status, 0, job + ok.stdout + ok.stderr);
    for (const [label, files, env] of [
      ["manifest lists only the SBOM", { ...base, "dist/SHA256SUMS": `${sha256(base["dist/sbom.json"])}  sbom.json\n` }, environment],
      ["one artifact missing from the manifest", { ...base, "dist/SHA256SUMS": manifest(wheel) }, environment],
      ["SBOM is not JSON", { ...base, "dist/sbom.json": "not json, not an SBOM\n" }, environment],
      ["SBOM is not CycloneDX", { ...base, "dist/sbom.json": "{\"bomFormat\":\"SPDX\"}\n" }, environment],
      ["notice is not JSON", { ...base, "dist/THIRD_PARTY_NOTICES.json": "x\n" }, environment],
      ["artifact pattern matches nothing", base, { ARTIFACT_PATH: "dist/*.nupkg" }],
      ["malformed hash line hides a changed sdist", { ...base, [sdist]: "changed\n", "dist/SHA256SUMS": `${sha256(artifact)}  fixture-1.0-py3-none-any.whl\n0000  fixture-1.0.tar.gz\n` }, environment],
      ["non-hex hash line is not coverage", { ...base, "dist/SHA256SUMS": `${sha256(artifact)}  fixture-1.0-py3-none-any.whl\nnothex  fixture-1.0.tar.gz\n` }, environment],
    ]) {
      assert.notEqual(runChecksums(files, env, REUSABLE_RELEASE, job).status, 0, `${job}: ${label}`);
    }
  }
});

const RECORD_STEP = "Record the attested file set digest";
const BIND_STEP = "Bind the files to what publish attested";

// Record the digest in publish, then bind a (possibly changed) download to it in github-release.
function runFilesetBinding(workflow, { files = RELEASE_FILES, digest } = {}) {
  const scratch = mkdtempSync(resolve(tmpdir(), "groovemap-fileset-"));
  try {
    const output = resolve(scratch, "github-output");
    const recorded = runWorkflowStep(workflow, "publish", RECORD_STEP, { ...VALID_CHECKSUM_ENVIRONMENT, GITHUB_OUTPUT: output }, { files: RELEASE_FILES });
    assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
    const attested = readFileSync(output, "utf8").match(/^digest=([0-9a-f]{64})$/m)?.[1];
    assert.ok(attested, "publish must record a sha256 fileset digest");
    return runWorkflowStep(workflow, "github-release", BIND_STEP, {
      ...VALID_CHECKSUM_ENVIRONMENT,
      ATTESTED_DIGEST: digest === undefined ? attested : digest,
    }, { files });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// Whether the binding step refuses every file set that differs from what publish attested.
function bindingRefusesEveryMismatch(workflow) {
  const accepted = runFilesetBinding(workflow);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  return [
    ["wrong digest", { digest: "0".repeat(64) }],
    ["empty digest", { digest: "" }],
    ["changed artifact", { files: { ...RELEASE_FILES, "dist/fixture-container.tar.gz": "replaced\n" } }],
    ["changed SBOM", { files: { ...RELEASE_FILES, "dist/sbom.json": "{\"bomFormat\":\"CycloneDX\",\"x\":1}\n" } }],
  ].every(([label, options]) => {
    const refused = runFilesetBinding(workflow, options);
    return refused.status !== 0 && refused.stdout.includes("::error::the downloaded release files differ from the files publish attested");
  });
}

test("the GitHub Release job uploads only the file set publish attested", () => {
  assert.ok(bindingRefusesEveryMismatch(REUSABLE_RELEASE));
  // The 2026-12-26 re-judge removed the binding step's exit and every stage of `just check` passed.
  const exit = "              print(\"::error::the downloaded release files differ from the files publish attested\")\n              sys.exit(1)\n";
  assert.equal(REUSABLE_RELEASE.split(exit).length, 2);
  assert.ok(!bindingRefusesEveryMismatch(REUSABLE_RELEASE.replace(exit, exit.replace("sys.exit(1)", "pass"))));
});

test("every guard in the GitHub Release job runs without a condition, and runs publish's programs", () => {
  assert.deepEqual(gateStructureIssues(RELEASE_PATH, REUSABLE_RELEASE), []);
  assert.deepEqual(githubReleaseIssues(RELEASE_PATH, REUSABLE_RELEASE), []);
  const block = (job) => REUSABLE_RELEASE.slice(REUSABLE_RELEASE.indexOf(`\n  ${job}:\n`), REUSABLE_RELEASE.indexOf("\n  publish-image:\n"));
  const release = block("github-release");
  const conditioned = (stepName, job, condition) => {
    const header = `      - name: ${stepName}\n`;
    const scope = job === "github-release" ? release : block("publish");
    assert.equal(scope.split(header).length, 2, stepName);
    const start = REUSABLE_RELEASE.indexOf(scope);
    return REUSABLE_RELEASE.slice(0, start) + scope.replace(header, `${header}        if: ${condition}\n`) + REUSABLE_RELEASE.slice(start + scope.length);
  };
  // The re-judge's survivors: these conditions passed validate.mjs, just lint, and the node tests.
  // `if: false` was caught only by actionlint's constant-condition rule; it is caught here too.
  for (const [job, stepName] of [
    ["github-release", "Download unattested release files"],
    ["github-release", "Verify the release handoff"],
    ["github-release", "Re-verify checksums, notices, SBOM, and artifact set"],
    ["github-release", BIND_STEP],
    ["github-release", "Collect the verified release files"],
    ["github-release", "Create the GitHub Release if missing and upload the verified files"],
    ["publish", RECORD_STEP],
  ]) {
    for (const condition of ["inputs.publish-image", "false"]) {
      const issues = gateStructureIssues(RELEASE_PATH, conditioned(stepName, job, condition));
      assert.ok(issues.some((issue) => issue.endsWith(`${job} ${stepName} must run without a condition`)), `${job}: ${stepName}: if: ${condition}\n${issues.join("\n")}`);
    }
  }

  const reverify = release.indexOf("      - name: Re-verify checksums, notices, SBOM, and artifact set\n");
  const weakened = (from, to) => {
    const start = REUSABLE_RELEASE.indexOf(release);
    const edited = release.slice(0, reverify) + release.slice(reverify).replace(from, to);
    assert.notEqual(edited, release, from);
    return REUSABLE_RELEASE.slice(0, start) + edited + REUSABLE_RELEASE.slice(start + release.length);
  };
  for (const [source, expected] of [
    [weakened("(cd \"${checksum_directory}\" && sha256sum --check --strict \"${checksum_file}\")\n", ""), "Re-verify checksums, notices, SBOM, and artifact set must run the same program as publish"],
    [weakened("ATTESTED_DIGEST: ${{ needs.publish.outputs.fileset-digest }}", "ATTESTED_DIGEST: ${{ needs.identity.outputs.artifact-name }}"), "bind its files to the fileset digest"],
    [REUSABLE_RELEASE.replace("      fileset-digest: ${{ steps.fileset.outputs.digest }}\n", "      fileset-digest: ${{ github.sha }}\n"), "bind its files to the fileset digest"],
  ]) {
    assert.ok(githubReleaseIssues(RELEASE_PATH, source).some((issue) => issue.includes(expected)), expected);
  }
  // The handoff check comes before the re-verification, so edit it through its own step.
  const handoff = "          if [[ ! -f groovemap-release-handoff.txt";
  const handoffAt = REUSABLE_RELEASE.indexOf(release) + release.indexOf(handoff);
  assert.ok(handoffAt > REUSABLE_RELEASE.indexOf(release));
  const looseHandoff = REUSABLE_RELEASE.slice(0, handoffAt) + handoff.replace("-f", "-e") + REUSABLE_RELEASE.slice(handoffAt + handoff.length);
  assert.ok(githubReleaseIssues(RELEASE_PATH, looseHandoff).some((issue) => issue.includes("Verify the release handoff must run the same program as publish")));
});

test("every caller-configured gate runs its input verbatim, unconditionally, under fail-fast bash", () => {
  assert.deepEqual(gateStructureIssues(CI_PATH, REUSABLE_CI), []);
  assert.deepEqual(gateStructureIssues(RELEASE_PATH, REUSABLE_RELEASE), []);
  assert.deepEqual(failureSwallowingIssues(CI_PATH, REUSABLE_CI), []);
  assert.deepEqual(failureSwallowingIssues(RELEASE_PATH, REUSABLE_RELEASE), []);
  assert.equal(workflowStep(REUSABLE_CI, "validate", "Run dependency audit").run, "${{ inputs.audit-command }}");

  const gate = "      - name: Run dependency audit\n        shell: bash\n";
  assert.ok(REUSABLE_CI.includes(gate));
  for (const [edit, expected] of [
    [gate.replace("bash", "sh"), "Run dependency audit must use shell: bash"],
    [gate.replace("        shell: bash\n", "        shell: bash\n        if: inputs.language != 'node'\n"), "Run dependency audit must run without a condition"],
    [gate + "        timeout-minutes: 5\n", null],
  ]) {
    const issues = gateStructureIssues(CI_PATH, REUSABLE_CI.replace(gate, edit));
    if (expected === null) assert.deepEqual(issues, []);
    else assert.ok(issues.some((issue) => issue.endsWith(expected)), `${expected}\n${issues.join("\n")}`);
  }
  for (const run of ["just audit", "${{ inputs.audit-command }} || true", "${{ inputs.audit-command }}; true", "${{ inputs.check-command }}"]) {
    const issues = gateStructureIssues(CI_PATH, REUSABLE_CI.replace("run: ${{ inputs.audit-command }}", `run: ${run}`));
    assert.ok(issues.some((issue) => issue.includes("Run dependency audit must run exactly ${{ inputs.audit-command }}")), run);
  }
});

test("only the declared credential cleanup may swallow a failure, and only declared zizmor findings are suppressed", () => {
  const cleanup = '        run: if git config --global --get-regexp insteadof >/dev/null; then git config --global --remove-section "url.https://x-access-token:${APP_TOKEN}@github.com/groovemap-music/python-libraries"; fi';
  assert.ok(REUSABLE_CI.includes(cleanup));
  assert.ok(!cleanup.includes("||"));
  const moved = REUSABLE_CI.replace(cleanup, `${cleanup} || true`).replace(
    "run: ${{ inputs.license-command }}",
    "run: |\n          ${{ inputs.license-command }} || :",
  );
  assert.ok(failureSwallowingIssues(CI_PATH, moved).some((issue) => issue.endsWith("must not swallow a failure: ${{ inputs.license-command }} || :")));
  const renamed = REUSABLE_CI.replaceAll(cleanup, `${cleanup} || true`).replace(
    "      - name: Remove private Git credentials\n        if: always() && inputs.requires-private-library\n",
    "      - name: Tidy up\n        if: always() && inputs.requires-private-library\n",
  );
  assert.notEqual(renamed, REUSABLE_CI);
  assert.ok(failureSwallowingIssues(CI_PATH, renamed).some((issue) => issue.includes("must not swallow a failure")));
  for (const swallow of ["set +e", "just audit || exit 0", "just audit || true # tolerated"]) {
    const issues = failureSwallowingIssues(CI_PATH, REUSABLE_CI.replace("run: ${{ inputs.audit-command }}", `run: |\n          ${swallow}`));
    assert.ok(issues.some((issue) => issue.includes("must not swallow a failure")), swallow);
  }

  const suppression = "        # zizmor: ignore[template-injection] caller-owned command; callers pass code, not event data\n";
  assert.ok(REUSABLE_CI.includes(`${suppression}        run: \${{ inputs.audit-command }}\n`));
  for (const source of [
    REUSABLE_CI.replace("        run: |\n          set -euo pipefail\n", `${suppression}        run: |\n          set -euo pipefail\n`),
    REUSABLE_CI.replace(suppression, suppression.replace("template-injection", "artipacked")),
    REUSABLE_CI.replace(suppression, "        # zizmor: ignore[template-injection]\n"),
  ]) {
    assert.notEqual(source, REUSABLE_CI);
    assert.ok(failureSwallowingIssues(CI_PATH, source).some((issue) => issue.includes("undeclared zizmor suppression")));
  }
});

test("the private-library token is read-only, rewrites only python-libraries, and its cleanup cannot fail silently", () => {
  const rewrite = 'url."https://x-access-token:${APP_TOKEN}@github.com/groovemap-music/python-libraries".insteadOf "https://github.com/groovemap-music/python-libraries"';
  for (const [name, source, count] of [["ci", REUSABLE_CI, 3], ["release", readFileSync(resolve(ROOT, ".github/workflows/reusable-release.yml"), "utf8"), 2]]) {
    assert.equal(source.split("create-github-app-token@").length - 1, count, name);
    assert.equal(source.split("          permission-contents: read\n").length - 1, count, `${name} mints contents:read only`);
    assert.equal(source.split(rewrite).length - 1, count, `${name} rewrites only python-libraries`);
    assert.ok(!source.includes('insteadOf "https://github.com/"'), `${name} must not rewrite all of github.com`);
    assert.ok(!/remove-section[^\n]*\|\|/.test(source), `${name} cleanup must not swallow failure`);
  }
});

test("just check lints every workflow offline with pinned actionlint, shellcheck, and zizmor", () => {
  const mise = readFileSync(resolve(ROOT, ".mise.toml"), "utf8");
  assert.deepEqual(workflowLintIssues(LIVE_JUSTFILE, mise), []);
  assert.deepEqual(workflowLintIssues(LIVE_JUSTFILE.replace(/^check: test lint$/m, "check: test"), mise), [
    "Justfile: the check recipe must depend on lint",
  ]);
  for (const [from, to] of [
    ["zizmor --offline --no-progress .github", "zizmor --no-progress .github"],
    ["zizmor --offline --no-progress .github", "-zizmor --offline --no-progress .github"],
    ['actionlint -shellcheck="$(command -v shellcheck)" -pyflakes=', "actionlint -shellcheck= -pyflakes="],
    ["for tool in actionlint shellcheck zizmor;", "for tool in actionlint zizmor;"],
  ]) {
    assert.ok(LIVE_JUSTFILE.includes(from), from);
    const issues = workflowLintIssues(LIVE_JUSTFILE.replace(from, to), mise);
    assert.ok(issues.some((issue) => issue.startsWith("Justfile: the lint recipe must run exactly")), to);
  }
  for (const tool of ["actionlint", "shellcheck", "zizmor"]) {
    assert.deepEqual(workflowLintIssues(LIVE_JUSTFILE, mise.replace(new RegExp(`^${tool} = .*$`, "m"), `${tool} = "latest"`)), [
      `.mise.toml: ${tool} must be pinned to an exact version`,
    ]);
  }
});

// Each edit from the finding, applied to the live workflow. `static` edits must be reported by the
// repository validator; `runtime` edits must turn a guard's rejection of bad input into a pass, which
// the runtime cases above then fail on.
const replaceOnce = (source, from, to) => {
  assert.equal(source.split(from).length, 2, `mutation anchor must occur exactly once: ${from}`);
  return source.replace(from, to);
};
const MUTATIONS = [
  ["M1 continue-on-error on the check step", CI_PATH, (s) => replaceOnce(s,
    "      - name: Run format, lint, type, test, and contract checks\n",
    "      - name: Run format, lint, type, test, and contract checks\n        continue-on-error: true\n"), { static: true }],
  ["M2 audit command || true", CI_PATH, (s) => replaceOnce(s,
    "run: ${{ inputs.audit-command }}\n", "run: ${{ inputs.audit-command }} || true\n"), { static: true }],
  ["M3 hygiene script || true", CI_PATH, (s) => replaceOnce(s,
    '"${hygiene_source}/publication-hygiene.py" ${hygiene_range[@]+"${hygiene_range[@]}"}\n',
    '"${hygiene_source}/publication-hygiene.py" ${hygiene_range[@]+"${hygiene_range[@]}"} || true\n'), { static: true }],
  ["M5 continue-on-error on the validate job", CI_PATH, (s) => replaceOnce(s,
    "  validate:\n    name: Required validation\n",
    "  validate:\n    name: Required validation\n    continue-on-error: true\n"), { static: true }],
  ["M7 tag guard || became &&", RELEASE_PATH, (s) => replaceOnce(s,
    '"${EVENT_NAME}" != "push" || ! "${REF}"', '"${EVENT_NAME}" != "push" && ! "${REF}"'),
    { runtime: (workflow) => runIdentity({ REF: "refs/heads/main", TAG_NAME: "main" }, workflow) }],
  ["M8 checksum check || true", RELEASE_PATH, (s) => replaceInJob(s, "build",
    'sha256sum --check --strict "${checksum_file}")\n', 'sha256sum --check --strict "${checksum_file}" || true)\n'),
    { static: true, runtime: (workflow) => runChecksums({ ...RELEASE_FILES, "dist/fixture-container.tar.gz": "replaced\n" }, {}, workflow) }],
  ["M9 secret scan if: false", CI_PATH, (s) => replaceOnce(s,
    "      - name: Scan repository and history for secrets\n",
    "      - name: Scan repository and history for secrets\n        if: false\n"), { static: true }],
  ["M10 fail_ci_if_error: false on both uploads", CI_PATH, (s) => {
    const failCi = /fail_ci_if_error: \$\{\{ [^\n]*fork-pull-request != 'true' \}\}/g;
    assert.equal(s.match(failCi).length, 2);
    return s.replace(failCi, "fail_ci_if_error: false");
  }, { static: true }],
  ["M11 missing private-library credentials no longer exit 1", CI_PATH, (s) => replaceOnce(s,
    "no reduced gate is available\"\n              exit 1\n", "no reduced gate is available\"\n"),
    { runtime: (workflow) => runInterface({ ...PRIVATE_LIBRARY, PRIVATE_LIBRARY_PRIVATE_KEY: "" }, workflow) }],
  ["M12 blank required input no longer exit 1", CI_PATH, (s) => replaceOnce(s,
    "must not be blank\"\n              exit 1\n", "must not be blank\"\n"),
    { runtime: (workflow) => runInterface({ AUDIT_COMMAND: " " }, workflow) }],
  ["M13 Validate tagged source deleted", RELEASE_PATH, (s) => {
    const deleted = s.replace(/      - name: Validate tagged source\n(?:        .*\n)+\n/, "");
    assert.notEqual(deleted, s);
    return deleted;
  }, { static: true }],
  ["M14 attest release artifacts if: false", RELEASE_PATH, (s) => replaceOnce(s,
    "      - name: Attest release artifacts\n", "      - name: Attest release artifacts\n        if: false\n"), { static: true }],
  ["M17 if: always() removed from Required result", CI_PATH, (s) => replaceOnce(s,
    "    name: Required result\n    if: always()\n", "    name: Required result\n"), { static: true }],
  ["M18 package step body replaced by 'true'", CI_PATH, (s) => replaceOnce(s,
    "run: ${{ inputs.package-command }}\n", "run: 'true'\n"), { static: true }],
];

test("each edit that switched a shipped gate off is now rejected", () => {
  const live = { [CI_PATH]: REUSABLE_CI, [RELEASE_PATH]: REUSABLE_RELEASE };
  assert.equal(MUTATIONS.length, 14);
  for (const [label, path, mutate, { static: reported = false, runtime }] of MUTATIONS) {
    const mutated = mutate(live[path]);
    assert.notEqual(mutated, live[path], label);
    const issues = workflowContractIssues(path, mutated);
    if (reported) assert.notDeepEqual(issues, [], `${label} must be reported by the validator`);
    else assert.ok(runtime, `${label} needs a static or runtime check`);
    if (runtime) {
      const guarded = runtime(live[path]);
      const disabled = runtime(mutated);
      assert.notEqual(guarded.status, 0, `${label}: the live guard must reject the bad input`);
      assert.equal(disabled.status, 0, `${label}: the edit must let the bad input through, or this case proves nothing`);
    }
  }
});

// --- Caller code never runs with signing or publishing rights (2026-12-14 ship-readiness finding F5) ---
// One release job used to install dependencies, run the caller's checks and release command, then
// attest and push, all holding attestations, id-token, and packages write. A compromised dependency
// could push to GHCR or attest bytes it chose. The build jobs now hold contents: read and hand off
// files and OCI layouts; only jobs that run no caller code hold the publishing scopes.

const PUBLISHING_SCOPES = "    permissions:\n      attestations: write\n      contents: read\n      id-token: write\n      packages: write\n";
const READ_ONLY = "    permissions:\n      contents: read\n";

// The workflow as it stood before the split: one top-level grant that every job inherited.
function inheritedGrant(workflow) {
  const stripped = workflow.replace(/^    permissions:(?: \{\})?\n(?:      [a-z-]+: [a-z]+\n)*/gm, "");
  return stripped.replace(
    "permissions: {}\n\njobs:",
    "permissions:\n  attestations: write\n  contents: read\n  id-token: write\n  packages: write\n\njobs:",
  );
}

test("no release job that runs caller commands holds a signing or publishing scope", () => {
  const live = parseWorkflowDefinition(REUSABLE_RELEASE);
  assert.deepEqual(live.permissions, {});
  const permissions = Object.fromEntries(live.jobs.map((job) => [job.id, job.permissions]));
  assert.deepEqual(permissions, {
    identity: {},
    build: { contents: "read" },
    publish: { attestations: "write", contents: "read", "id-token": "write" },
    "github-release": { contents: "write" },
    "publish-image": { attestations: "write", contents: "read", "id-token": "write", packages: "write" },
    image: { contents: "read" },
    "image-index": { attestations: "write", contents: "read", "id-token": "write", packages: "write" },
  });
  for (const job of live.jobs) {
    const runsCallerCode = job.steps.some((step) => /inputs\.[a-z0-9-]+-command/.test(step.run ?? ""));
    const writes = Object.values(job.permissions).includes("write");
    assert.ok(!(runsCallerCode && writes), `${job.id} must not both run caller commands and hold write access`);
  }
  assert.deepEqual(privilegeIssues(RELEASE_PATH, REUSABLE_RELEASE, { requireJobPermissions: true }), []);
  assert.deepEqual(privilegeIssues(CI_PATH, REUSABLE_CI), []);

  // The finding's shape: every job inherits the publishing scopes, so the caller's code runs with them.
  const inherited = inheritedGrant(REUSABLE_RELEASE);
  assert.notEqual(inherited, REUSABLE_RELEASE);
  const issues = workflowContractIssues(RELEASE_PATH, inherited);
  for (const expected of [
    "the workflow must default to permissions: {} so every job states its own",
    "job build must declare its own permissions",
    "job build runs caller commands, so it must not hold write access: attestations, id-token, packages",
    "job image runs caller commands, so it must not hold write access: attestations, id-token, packages",
  ]) {
    assert.ok(issues.includes(`${RELEASE_PATH}: ${expected}`), `${expected}\n${issues.join("\n")}`);
  }

  const cases = [
    // The build job regains the publishing scopes.
    [replaceInJob(REUSABLE_RELEASE, "build", READ_ONLY, PUBLISHING_SCOPES), "job build runs caller commands, so it must not hold write access"],
    [replaceInJob(REUSABLE_RELEASE, "image", READ_ONLY, "    permissions: write-all\n"), "job image runs caller commands, so it must not hold write access: write-all"],
    // A publishing job runs a caller command, installs the caller's tools, or builds the caller's image.
    [
      replaceInJob(REUSABLE_RELEASE, "publish", "      - name: Attest release artifacts\n",
        "      - name: Regenerate release artifacts\n        shell: bash\n        run: ${{ inputs.release-command }}\n\n      - name: Attest release artifacts\n"),
      "job publish runs caller commands, so it must not hold write access",
    ],
    [
      replaceInJob(REUSABLE_RELEASE, "publish-image", "      - name: Log in to GHCR\n",
        "      - name: Set up pinned repository tools\n        uses: jdx/mise-action@7e2b3c3d1450331892809a84e22e30e3f52c1e92 # v5.5.0\n\n      - name: Log in to GHCR\n"),
      "job publish-image holds write access, so it must not run jdx/mise-action",
    ],
    [
      replaceInJob(REUSABLE_RELEASE, "image-index", "      - name: Log in to GHCR\n",
        "      - name: Check out tagged source\n        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n        with:\n          persist-credentials: false\n\n      - name: Log in to GHCR\n"),
      "job image-index holds write access, so it must not run actions/checkout",
    ],
    // A publishing job trusts a name or digest that a job running caller code computed.
    [
      replaceInJob(REUSABLE_RELEASE, "publish-image", "${{ needs.identity.outputs.image-name }}\n          tags:", "${{ needs.build.outputs.image-name }}\n          tags:"),
      "job publish-image holds write access, so it must not trust outputs of build, which runs caller commands",
    ],
    // A job without its own block falls back to the workflow default.
    [replaceInJob(REUSABLE_RELEASE, "publish", "    permissions:\n      attestations: write\n", "    perms:\n      attestations: write\n"), "job publish must declare its own permissions"],
  ];
  for (const [source, expected] of cases) {
    assert.notEqual(source, REUSABLE_RELEASE, expected);
    const found = workflowContractIssues(RELEASE_PATH, source);
    assert.ok(found.some((issue) => issue.includes(expected)), `${expected}\n${found.join("\n")}`);
  }

  // Reusable CI inherits contents: read; granting it a write scope is caught the same way.
  const ciWrite = REUSABLE_CI.replace("permissions:\n  contents: read\n", "permissions:\n  contents: read\n  id-token: write\n");
  assert.notEqual(ciWrite, REUSABLE_CI);
  assert.ok(privilegeIssues(CI_PATH, ciWrite).includes(`${CI_PATH}: job validate runs caller commands, so it must not hold write access: id-token`));
});

test("every checkout keeps the job token off disk", () => {
  const ci = readFileSync(resolve(ROOT, ".github/workflows/ci.yml"), "utf8");
  for (const [path, workflow] of [[CI_PATH, REUSABLE_CI], [RELEASE_PATH, REUSABLE_RELEASE], [".github/workflows/ci.yml", ci]]) {
    assert.deepEqual(checkoutCredentialIssues(path, workflow), [], path);
    const persisted = workflow.replace("          persist-credentials: false\n", "");
    assert.notEqual(persisted, workflow, path);
    assert.equal(checkoutCredentialIssues(path, persisted).length, 1, path);
    assert.match(checkoutCredentialIssues(path, persisted)[0], /must set persist-credentials: false$/);
    const enabled = workflow.replace("          persist-credentials: false\n", "          persist-credentials: true\n");
    assert.equal(checkoutCredentialIssues(path, enabled).length, 1, path);
  }
  const unnamed = REUSABLE_RELEASE.replace(
    "      - name: Check out tagged source\n        uses: actions/checkout@",
    "      - uses: actions/checkout@",
  );
  assert.notEqual(unnamed, REUSABLE_RELEASE);
  assert.ok(checkoutCredentialIssues(RELEASE_PATH, unnamed).includes(`${RELEASE_PATH}: every actions/checkout step must be a named step`));
});

test("the publishing jobs verify the handoff with the build jobs' programs and push only what was verified", () => {
  assert.deepEqual(releaseHandoffIssues(RELEASE_PATH, REUSABLE_RELEASE), []);
  const cases = [
    [replaceInJob(REUSABLE_RELEASE, "publish", 'test -s "${SBOM_PATH}"\n', ""), "must verify release files with the same program"],
    [replaceInJob(REUSABLE_RELEASE, "build", "            groovemap-release-handoff.txt\n", ""), "must hand off its release files under the groovemap-release-handoff.txt root"],
    [replaceInJob(REUSABLE_RELEASE, "build", "          retention-days: 1\n", "          retention-days: 30\n"), "must hand off its release files under the groovemap-release-handoff.txt root"],
    [replaceInJob(REUSABLE_RELEASE, "build", "            ${{ inputs.notices-path }}\n", ""), "must hand off every file in inputs.notices-path"],
    [replaceInJob(REUSABLE_RELEASE, "publish", "          path: ${{ github.workspace }}\n", "          path: ${{ runner.temp }}/release\n"), "must restore the handed-off release files into the workspace"],
    [replaceInJob(REUSABLE_RELEASE, "publish", '!= "${expected}"', '== "${expected}"'), "must check the release handoff marker before attesting"],
    [
      replaceInJob(REUSABLE_RELEASE, "image-index", "              fail(f\"the {subject} image manifest has no BuildKit provenance attestation\")\n", "              pass\n"),
      "every image layout check must run the same program",
    ],
    [REUSABLE_RELEASE.replace("      - name: Verify linux/arm64 image layout\n", "      - name: Inspect linux/arm64 image layout\n"), "image-index is missing the image layout check: Verify linux/arm64 image layout"],
    [replaceInJob(REUSABLE_RELEASE, "publish-image", "          path: ${{ runner.temp }}/image-layout\n", "          path: ${{ runner.temp }}/other\n"), "must download the image layout the build job handed off"],
    [replaceInJob(REUSABLE_RELEASE, "publish-image", "if digest != build_digest:", "if not digest:"), "must push exactly the verified image layout"],
  ];
  for (const [source, expected] of cases) {
    assert.notEqual(source, REUSABLE_RELEASE, expected);
    const issues = workflowContractIssues(RELEASE_PATH, source);
    assert.ok(issues.some((issue) => issue.includes(expected)), `${expected}\n${issues.join("\n")}`);
  }
});

test("the release refuses release paths that the handoff could not restore inside the workspace", () => {
  const step = "Require workspace-relative release paths";
  const valid = {
    ARTIFACT_PATH: "dist/*.whl\ndist/SHA256SUMS\n  dist/fixture.tar.gz  \n",
    CHECKSUMS_PATH: "dist/SHA256SUMS",
    NOTICES_PATH: "dist/THIRD_PARTY_NOTICES.json",
    SBOM_PATH: "dist/sbom.json",
  };
  const accepted = runWorkflowStep(REUSABLE_RELEASE, "identity", step, valid);
  assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
  for (const [environment, message] of [
    [{ ARTIFACT_PATH: "/home/runner/dist/app.whl" }, /relative to the workspace/],
    [{ ARTIFACT_PATH: "dist/app.whl\n../outside/app.whl" }, /relative to the workspace/],
    [{ ARTIFACT_PATH: "dist/../../escape" }, /relative to the workspace/],
    [{ ARTIFACT_PATH: "~/dist/app.whl" }, /relative to the workspace/],
    [{ ARTIFACT_PATH: "dist\\app.whl" }, /relative to the workspace/],
    [{ CHECKSUMS_PATH: "/tmp/SHA256SUMS" }, /relative to the workspace/],
    [{ SBOM_PATH: "dist/../../sbom.json" }, /relative to the workspace/],
    [{ ARTIFACT_PATH: " \n\t" }, /artifact-path must name at least one release file/],
    [{ NOTICES_PATH: " " }, /must not be blank/],
  ]) {
    const rejected = runWorkflowStep(REUSABLE_RELEASE, "identity", step, { ...valid, ...environment });
    assert.notEqual(rejected.status, 0, JSON.stringify(environment));
    assert.match(rejected.stdout, message, JSON.stringify(environment));
  }
});

test("the publish job attests only the handoff this release's build job wrote", () => {
  const mark = workflowStep(REUSABLE_RELEASE, "build", "Mark the release handoff root").run;
  const verify = workflowStep(REUSABLE_RELEASE, "publish", "Verify the release handoff").run;
  const identity = { ARTIFACT_NAME: "fixture-container-v1.2.3", REVISION: SHA };
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-release-handoff-"));
  const run = (program, environment) => spawnSync("bash", [...GITHUB_BASH, program], {
    cwd: directory,
    encoding: "utf8",
    env: { ...process.env, ...identity, ...environment },
  });
  const marker = resolve(directory, "groovemap-release-handoff.txt");
  try {
    assert.equal(run(mark, {}).status, 0);
    assert.equal(readFileSync(marker, "utf8"), `artifact-name=fixture-container-v1.2.3\nrevision=${SHA}\n`);
    const again = run(mark, {});
    assert.notEqual(again.status, 0, "a caller file at the marker path must not be overwritten");
    assert.match(again.stdout, /already exists in the workspace/);

    for (const environment of [{ REVISION: "f".repeat(40) }, { ARTIFACT_NAME: "fixture-container-v1.2.4" }]) {
      const rejected = run(verify, environment);
      assert.notEqual(rejected.status, 0, JSON.stringify(environment));
      assert.match(rejected.stdout, /not this release's build output/);
      assert.ok(existsSync(marker));
    }
    const accepted = run(verify, {});
    assert.equal(accepted.status, 0, accepted.stdout + accepted.stderr);
    assert.ok(!existsSync(marker), "the marker must not reach the retained artifact");
    const missing = run(verify, {});
    assert.notEqual(missing.status, 0);
    assert.match(missing.stdout, /not this release's build output/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const INTERFACES = readFileSync(resolve(ROOT, "docs/interfaces.md"), "utf8");
const CHANGELOG = readFileSync(resolve(ROOT, "CHANGELOG.md"), "utf8");
const WORKFLOW_SOURCES = { "reusable-ci.yml": REUSABLE_CI, "reusable-release.yml": REUSABLE_RELEASE };

test("the interface guide's input and secret tables match each reusable workflow's declarations", () => {
  for (const [workflow, source] of Object.entries(WORKFLOW_SOURCES)) {
    assert.deepEqual(interfaceTableIssues(INTERFACES, workflow, source), [], workflow);
  }
  const ci = (documentation, source = REUSABLE_CI) => interfaceTableIssues(documentation, "reusable-ci.yml", source);

  const dropped = replaceOnce(INTERFACES, "| `coverage-flags` | string | no | `unit` | Codecov flags for the generic upload |\n", "");
  assert.deepEqual(ci(dropped), ["inputs table for reusable-ci.yml: workflow input coverage-flags is missing from the table"]);

  const wrongDefault = replaceOnce(INTERFACES, "| `coverage-flags` | string | no | `unit` |", "| `coverage-flags` | string | no | `e2e` |");
  assert.match(ci(wrongDefault).join("\n"), /coverage-flags must read string \| no \| `unit`/);

  const wrongRequired = replaceOnce(INTERFACES, "| `upload-codecov` | boolean | no | `false` |", "| `upload-codecov` | boolean | yes | `false` |");
  assert.match(ci(wrongRequired).join("\n"), /upload-codecov must read boolean \| no \| `false`/);

  const undeclared = replaceOnce(INTERFACES, "| `runner` | string | no | `ubuntu-24.04` | runner label for every job but `image-arm64` |\n",
    "| `runner` | string | no | `ubuntu-24.04` | runner label for every job but `image-arm64` |\n| `retired-input` | string | no | empty | gone |\n");
  assert.deepEqual(ci(undeclared), ["inputs table for reusable-ci.yml: retired-input is not declared by the workflow"]);

  // A new workflow input fails until the table lists it.
  const widened = replaceOnce(REUSABLE_CI, "      runner:\n", "      new-input:\n        description: New.\n        required: false\n        default: \"\"\n        type: string\n      runner:\n");
  assert.deepEqual(ci(INTERFACES, widened), ["inputs table for reusable-ci.yml: workflow input new-input is missing from the table"]);

  const secretDropped = replaceOnce(INTERFACES, "| `CODECOV_TOKEN` | no | Codecov upload token, with `upload-codecov` |\n", "");
  assert.deepEqual(ci(secretDropped), ["secrets table for reusable-ci.yml: workflow secret CODECOV_TOKEN is missing from the table"]);
});

test("the interface guide opens with minimal Python, Rust and Node callers pinned to a released commit", () => {
  const live = minimalCallerIssues(INTERFACES, REUSABLE_CI, CHANGELOG);
  assert.deepEqual(live.issues, []);
  assert.equal(live.pins.length, 1);
  const [sha, version] = live.pins[0].split(" # ");
  // The tag is present in a full clone, which CI checks out; a shallow local clone cannot confirm it.
  const tagged = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/tags/${version}^{commit}`], { cwd: ROOT, encoding: "utf8" });
  if (tagged.status === 0) assert.equal(tagged.stdout.trim(), sha, `${version} must point to the documented SHA`);

  const issues = (documentation) => minimalCallerIssues(documentation, REUSABLE_CI, CHANGELOG).issues;
  const pythonCaller = INTERFACES.slice(INTERFACES.indexOf("<!-- minimal-caller: python -->"), INTERFACES.indexOf("<!-- minimal-caller: rust -->"));

  const placeholder = INTERFACES.replace(pythonCaller, pythonCaller.replace(`@${sha} # ${version}`, "@<40-character-sha> # vX.Y.Z"));
  assert.match(issues(placeholder).join("\n"), /minimal python caller: pin must be a full lowercase commit SHA/);
  assert.match(issues(placeholder).join("\n"), /minimal callers must share one pin/);

  const unreleased = INTERFACES.replaceAll(`# ${version}`, "# v9.9.9");
  assert.ok(issues(unreleased).includes("minimal python caller: v9.9.9 is not a released version in CHANGELOG.md"));

  const optional = INTERFACES.replace(pythonCaller, pythonCaller.replace("name: CI\n", "").replace("      coverage-files: coverage.xml\n", "      coverage-files: coverage.xml\n      upload-codecov: true\n")); // the name line makes room for the extra input
  assert.deepEqual(issues(optional), ["minimal python caller: supplies optional input upload-codecov; a minimal caller supplies only required inputs"]);

  const missing = INTERFACES.replace(pythonCaller, pythonCaller.replace("      audit-command: just audit\n", ""));
  assert.ok(issues(missing).includes("minimal python caller: does not supply required input audit-command"));

  const undocumentedRecipe = INTERFACES.replace(pythonCaller, pythonCaller.replace("just secret-scan", "just gitleaks"));
  assert.deepEqual(issues(undocumentedRecipe), ["minimal python caller: secret-scan-command runs gitleaks, which is not a shared Justfile capability"]);

  const badCoverage = INTERFACES.replace(pythonCaller, pythonCaller.replace("coverage-files: coverage.xml", "coverage-files: ../coverage.xml"));
  assert.ok(issues(badCoverage).some((issue) => issue.startsWith("minimal python caller: ") && /coverage/.test(issue)));

  // The guide must open with them, not bury them after the prose.
  const buried = INTERFACES.replace("## Quick start\n", "## Background\n\nProse.\n\n## Quick start\n");
  assert.ok(issues(buried).includes("the interface guide must open with a ## Quick start section"));
  assert.ok(issues(buried).includes("minimal python caller: must be in the Quick start section"));

  const removed = INTERFACES.replace("<!-- minimal-caller: node -->", "");
  assert.ok(issues(removed).includes("minimal node caller: missing <!-- minimal-caller: node --> followed by a yaml block"));
});

test("every complete caller in the documentation is accepted by the workflow it calls", () => {
  assert.deepEqual(documentedCallerIssues("docs/interfaces.md", INTERFACES, WORKFLOW_SOURCES), []);
  const renamed = replaceOnce(INTERFACES, "      coverage-flags: python,javascript,e2e,explorer\n", "      codecov-flags: python,javascript,e2e,explorer\n");
  assert.match(documentedCallerIssues("docs/interfaces.md", renamed, WORKFLOW_SOURCES).join("\n"), /reusable-ci\.yml caller: undeclared workflow input: codecov-flags/);
  const release = replaceOnce(INTERFACES, "      repository-name: catalog-api\n", "      repository: catalog-api\n");
  const releaseIssues = documentedCallerIssues("docs/interfaces.md", release, WORKFLOW_SOURCES).join("\n");
  assert.match(releaseIssues, /reusable-release\.yml caller: undeclared workflow input: repository/);
  assert.match(releaseIssues, /required workflow input is missing or blank: repository-name/);

  assert.deepEqual(parseCallerInputs("jobs:\n  ci:\n    with:\n      a: x # note\n      b: true\n      c: |\n        one\n        two\n      d: >-\n        [1,\n        2]\n").inputs,
    { a: "x", b: true, c: "one\ntwo\n", d: "[1, 2]" });
});

test("every automation uses: line in the documentation pins @<sha> # vX.Y.Z", () => {
  assert.deepEqual(documentedPinIssues("docs/interfaces.md", INTERFACES), []);
  for (const line of [
    "- uses: groovemap-music/automation/.github/actions/validate-database-fixtures@<full-commit-sha>",
    "    uses: groovemap-music/automation/.github/workflows/reusable-release.yml@0123456789abcdef0123456789abcdef01234567",
    "    uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@v0.1.0",
  ]) {
    assert.deepEqual(documentedPinIssues("x.md", line), ["x.md:1: automation uses: must pin @<40-character sha> # vX.Y.Z"], line);
  }
  assert.deepEqual(documentedPinIssues("x.md", "uses: groovemap-music/automation/.github/workflows/reusable-ci.yml@<40-character-sha> # vX.Y.Z"), []);
});

test("every docs page is listed in the documentation index", () => {
  const index = readFileSync(resolve(ROOT, "docs/README.md"), "utf8");
  const pages = readdirSync(resolve(ROOT, "docs")).filter((name) => name.endsWith(".md")).sort();
  assert.ok(pages.includes("signed-codecov-cli.md"));
  assert.deepEqual(docsIndexIssues(index, pages, extractLinks), []);
  const withoutCodecov = index.split("\n").filter((line) => !line.includes("(signed-codecov-cli.md)")).join("\n");
  assert.deepEqual(docsIndexIssues(withoutCodecov, pages, extractLinks), [
    "docs/README.md: docs/signed-codecov-cli.md is missing from the documentation index",
  ]);
});

test("the publication-hygiene documentation states the step's one network access", () => {
  const step = parseWorkflowDefinition(REUSABLE_CI).jobs.find((job) => job.id === "validate")
    .steps.find((candidate) => candidate.name === "Reject committed bytecode and local home paths");
  assert.match(step.raw, /fetch --quiet --depth=1 --no-tags \\\n\s*"https:\/\/github\.com\/\$\{HYGIENE_SOURCE_REPOSITORY\}\.git" "\$\{HYGIENE_SOURCE_SHA\}"/);
  assert.match(step.raw, /HYGIENE_SOURCE_SHA: \$\{\{ job\.workflow_sha \}\}/);
  const section = INTERFACES.slice(INTERFACES.indexOf("### Publication hygiene"), INTERFACES.indexOf("### Run publication hygiene locally"));
  assert.doesNotMatch(section, /no network access/);
  assert.match(section, /Its one network access is an\nunauthenticated fetch of the scanning script/);
  assert.match(section, /`job\.workflow_sha`/);
});

test("reusable CI interface step rejects every event outside the supported allow-list", () => {
  const step = parseWorkflowDefinition(REUSABLE_CI)
    .jobs.find((job) => job.id === "validate")
    .steps.find((candidate) => candidate.name === INTERFACE_STEP);
  assert.ok(step.raw.includes("EVENT_NAME: ${{ github.event_name }}"));
  const allowed = /case "\$\{EVENT_NAME\}" in\n\s+([a-z_|]+\)) ;;/.exec(step.raw);
  assert.ok(allowed, "event allow-list case is missing");
  assert.deepEqual(
    allowed[1].slice(0, -1).split("|").sort(),
    ["merge_group", "pull_request", "push", "schedule", "workflow_dispatch"],
  );
  for (const event of ["pull_request", "push", "merge_group", "workflow_dispatch", "schedule"]) {
    assert.equal(runInterface({ EVENT_NAME: event }).status, 0, event);
  }
  for (const event of ["pull_request_target", "workflow_run", "issue_comment", ""]) {
    const rejected = runInterface({ EVENT_NAME: event });
    assert.notEqual(rejected.status, 0, event);
    assert.match(rejected.stdout, /::error::reusable CI does not run on the .* event/);
    assert.ok(rejected.stdout.includes(`the ${event} event`), event);
  }
});

test("reusable CI exposes timeout-minutes (number, default 45) and no caller-command job hard-codes a limit", () => {
  const workflow = REUSABLE_CI;
  assert.match(workflow, /^      timeout-minutes:\n(?:        .*\n)*?        default: 45\n        type: number$/m);
  const definition = parseWorkflowDefinition(REUSABLE_CI);
  for (const id of ["validate", "browser-e2e", "image-arm64"]) {
    const job = definition.jobs.find((candidate) => candidate.id === id);
    assert.match(job.raw, /^    timeout-minutes: \$\{\{ inputs\.timeout-minutes >= 1 && inputs\.timeout-minutes <= 120 && inputs\.timeout-minutes \|\| 45 \}\}$/m, id);
  }
  assert.doesNotMatch(workflow, /^    timeout-minutes: 45$/m);
  const validate = definition.jobs.find((candidate) => candidate.id === "validate");
  assert.match(validate.raw, /steps:\n      - name: Validate timeout-minutes\n/);
  assert.match(validate.raw, /timeout-minutes must be a whole number from 1 to 120/);
});

test("requires the caller-permission step for every caller, run from the workflow's own commit", () => {
  const step = "Check caller permissions against the pinned workflows";
  const conditional = REUSABLE_CI.replace(`- name: ${step}\n        shell: bash`, `- name: ${step}\n        if: inputs.language == 'python'\n        shell: bash`);
  const removed = REUSABLE_CI.replace(`- name: ${step}`, "- name: Renamed step");
  const mutableSource = REUSABLE_CI.replace("PERMISSIONS_SOURCE_SHA: ${{ job.workflow_sha }}", "PERMISSIONS_SOURCE_SHA: main");
  for (const [source, expected] of [
    [conditional, "without a condition"],
    [removed, "is missing the required step"],
    [mutableSource, "job.workflow_sha"],
  ]) {
    assert.notEqual(source, REUSABLE_CI);
    assert.ok(workflowContractIssues(".github/workflows/reusable-ci.yml", source).some((issue) => issue.includes(expected)), expected);
  }
  assert.deepEqual(
    workflowContractIssues(".github/workflows/reusable-ci.yml", REUSABLE_CI).filter((issue) => issue.includes(step)),
    [],
  );
});

test("the interface guide documents the caller-permission check and the image-split decision", () => {
  assert.match(INTERFACES, /### Caller permissions\n/);
  assert.match(INTERFACES, /startup_failure/);
  assert.match(INTERFACES, /Decision: the image jobs stay in `reusable-release\.yml`/);
});

// A synthetic OCI layout shaped like BuildKit's `type=oci,tar=false` export with provenance: index.json
// and oci-layout, and an image index that holds one platform image manifest and its attestation manifest.
function syntheticImageLayout(directory, platform) {
  const blobs = resolve(directory, "blobs/sha256");
  mkdirSync(blobs, { recursive: true });
  const put = (mediaType, data) => {
    const bytes = Buffer.from(typeof data === "string" ? data : JSON.stringify(data));
    const hex = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(resolve(blobs, hex), bytes);
    return { mediaType, digest: `sha256:${hex}`, size: bytes.length };
  };
  const [os, architecture] = platform.split("/");
  const layers = ["synthetic layer one", "synthetic layer two"].map((text) => put("application/vnd.oci.image.layer.v1.tar+gzip", text));
  const diffIds = [`sha256:${"1".repeat(64)}`, `sha256:${"2".repeat(64)}`];
  const config = put("application/vnd.oci.image.config.v1+json", { architecture, os, rootfs: { type: "layers", diff_ids: diffIds } });
  const manifest = put("application/vnd.oci.image.manifest.v1+json", { schemaVersion: 2, mediaType: "application/vnd.oci.image.manifest.v1+json", config, layers });
  const statement = put("application/vnd.in-toto+json", { predicateType: "https://slsa.dev/provenance/v1" });
  const attestationConfig = put("application/vnd.oci.image.config.v1+json", { architecture: "unknown", os: "unknown" });
  const attestation = put("application/vnd.oci.image.manifest.v1+json", {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.manifest.v1+json",
    config: attestationConfig,
    layers: [statement],
  });
  const index = put("application/vnd.oci.image.index.v1+json", {
    schemaVersion: 2,
    mediaType: "application/vnd.oci.image.index.v1+json",
    manifests: [
      { ...manifest, platform: { os, architecture } },
      { ...attestation, annotations: { "vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": manifest.digest } },
    ],
  });
  writeFileSync(resolve(directory, "index.json"), JSON.stringify({ schemaVersion: 2, manifests: [index] }));
  writeFileSync(resolve(directory, "oci-layout"), JSON.stringify({ imageLayoutVersion: "1.0.0" }));
  const blobName = (descriptor) => `blobs/sha256/${descriptor.digest.slice("sha256:".length)}`;
  return { digest: manifest.digest, config, layers, diffIds, os, architecture, blobName, excluded: [manifest, statement, attestationConfig, attestation, index].map(blobName) };
}

// Every file under a directory with the sha256 of its bytes, so a test can show a step left it unchanged.
function treeDigests(directory) {
  const entries = {};
  const walk = (relative) => {
    for (const entry of readdirSync(resolve(directory, relative), { withFileTypes: true })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else entries[path] = createHash("sha256").update(readFileSync(resolve(directory, path))).digest("hex");
    }
  };
  walk("");
  return entries;
}

// Replays the image-test steps of a release job with the workflow's own step text: the load program
// against a synthetic layout, with a fake `docker` on PATH that keeps the archive it is given, then the
// caller's image-test-command substituted for its `${{ inputs.image-test-command }}` template as the
// runner would. `scripts/image-load.daemon-test.mjs` runs the same steps against a real Docker daemon.
function runImageTestSteps(jobId, command, { loadFails = false, inspect, platform, tamper } = {}) {
  const directory = mkdtempSync(resolve(tmpdir(), "groovemap-image-test-"));
  const layoutDirectory = resolve(directory, "image-layout");
  const builtFor = jobId === "build" ? "linux/amd64" : "linux/arm64";
  const layout = syntheticImageLayout(layoutDirectory, builtFor);
  tamper?.(layoutDirectory, layout);
  const before = treeDigests(layoutDirectory);
  const bin = resolve(directory, "bin");
  mkdirSync(bin);
  const log = resolve(directory, "docker.log");
  const captured = resolve(directory, "captured.tar");
  const reported = inspect ?? [{ RootFS: { Type: "layers", Layers: layout.diffIds }, Os: layout.os, Architecture: layout.architecture }];
  writeFileSync(resolve(bin, "docker"), `#!/bin/bash
echo "docker $*" >> "${log}"
case "$1 $2" in
  "load --input") cp "$3" "${captured}"; ${loadFails ? "exit 1" : 'echo "Loaded image: $(basename "$3")"'} ;;
  "image inspect") printf '%s' '${JSON.stringify(reported)}' ;;
esac
`, { mode: 0o755 });
  const output = resolve(directory, "github-output");
  writeFileSync(output, "");
  const archive = resolve(directory, "image-test.tar");
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GITHUB_OUTPUT: output,
    LAYOUT_DIRECTORY: layoutDirectory,
    IMAGE_DIGEST: layout.digest,
    IMAGE_PLATFORM: platform ?? builtFor,
    ARCHIVE: archive,
  };
  try {
    const load = spawnSync("bash", [...GITHUB_BASH, stepRunProgram(REUSABLE_RELEASE, jobId, "Load image for testing")], { encoding: "utf8", env });
    const result = {
      load,
      layout,
      layoutUnchanged: JSON.stringify(treeDigests(layoutDirectory)) === JSON.stringify(before),
      archiveRemoved: !existsSync(archive),
      log: existsSync(log) ? readFileSync(log, "utf8") : "",
    };
    if (existsSync(captured)) {
      result.members = spawnSync("tar", ["-tf", captured], { encoding: "utf8" }).stdout.split("\n").filter(Boolean);
      const manifest = spawnSync("tar", ["-xOf", captured, "manifest.json"], { encoding: "utf8" });
      result.manifest = manifest.status === 0 ? JSON.parse(manifest.stdout) : null;
    }
    if (load.status !== 0) return { stage: "load", ...result };
    const reference = readFileSync(output, "utf8").match(/^reference=(.*)$/m)?.[1];
    const program = stepRunProgram(REUSABLE_RELEASE, jobId, "Test image before publication").replace("${{ inputs.image-test-command }}", command);
    const test = spawnSync("bash", [...GITHUB_BASH, program], { encoding: "utf8", env: { ...env, IMAGE_REFERENCE: reference } });
    return { stage: "test", test, reference, digest: layout.digest, platform: builtFor, ...result };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("a failing image test fails its job before the layout is handed off, so nothing is published", () => {
  for (const jobId of ["build", "image"]) {
    const failed = runImageTestSteps(jobId, "exit 7");
    assert.equal(failed.test.status, 7, jobId);
    const passed = runImageTestSteps(jobId, 'test "${IMAGE_REFERENCE}" = "groovemap-image-test:${IMAGE_DIGEST#sha256:}" && test -n "${IMAGE_PLATFORM}"');
    assert.equal(passed.load.status, 0, `${jobId}: ${passed.load.stdout}${passed.load.stderr}`);
    assert.equal(passed.test.status, 0, `${jobId}: ${passed.test.stderr}`);
    assert.equal(passed.reference, `groovemap-image-test:${passed.digest.slice("sha256:".length)}`);
    assert.match(passed.log, /^docker load --input \S+image-test\.tar$/m);
    assert.match(passed.log, new RegExp(`^docker image inspect ${passed.reference}$`, "m"));
    assert.ok(!/docker (push|buildx|tag)/.test(passed.log), "the test job must not push, rebuild or retag");
    const unloadable = runImageTestSteps(jobId, "true", { loadFails: true });
    assert.equal(unloadable.stage, "load");
    assert.notEqual(unloadable.load.status, 0);
    assert.match(unloadable.load.stdout, /docker could not load the linux\/(amd64|arm64) image/);
  }
  // The only things standing between a failed step and a push are job ordering and the absence of an
  // escape hatch: the hand-off follows the test, and every publisher needs the job that ran it.
  const jobs = new Map(parseWorkflowDefinition(REUSABLE_RELEASE).jobs.map((job) => [job.id, job]));
  for (const [jobId, handoff] of [["build", "Hand off the unpublished image"], ["image", "Hand off the unpublished platform image"]]) {
    const steps = jobs.get(jobId).steps;
    const names = steps.map((step) => step.name);
    assert.ok(names.indexOf("Test image before publication") < names.indexOf(handoff), jobId);
    assert.ok(!steps.find((step) => step.name === "Test image before publication").raw.includes("continue-on-error"));
    assert.ok(!steps.find((step) => step.name === handoff).condition.includes("always()"));
  }
  assert.equal(jobs.get("publish-image").needs, "[identity, publish]");
  assert.equal(jobs.get("publish").needs, "[identity, build]");
  assert.equal(jobs.get("image-index").needs, "[identity, publish, image]");
  // The opt-in GitHub Release waits for publish, so a failing single-platform image test holds it back too.
  assert.equal(jobs.get("github-release").needs, "[identity, publish]");
});

test("the image test loads a docker archive with a manifest.json, made from the verified layout without changing it", () => {
  for (const jobId of ["build", "image"]) {
    const passed = runImageTestSteps(jobId, "true");
    assert.equal(passed.load.status, 0, `${jobId}: ${passed.load.stdout}${passed.load.stderr}`);
    const { layout } = passed;
    // Docker 28's classic image store reads only an archive with a manifest.json; an OCI layout has none.
    assert.ok(passed.members?.includes("manifest.json"), `${jobId}: the archive must hold a docker manifest.json: ${passed.members}`);
    assert.deepEqual(passed.manifest, [
      { Config: layout.blobName(layout.config), RepoTags: [passed.reference], Layers: layout.layers.map(layout.blobName) },
    ]);
    assert.deepEqual([...passed.members].sort(), ["manifest.json", layout.blobName(layout.config), ...layout.layers.map(layout.blobName)].sort());
    for (const left of ["index.json", "oci-layout", ...layout.excluded]) assert.ok(!passed.members.includes(left), `${jobId}: ${left}`);
    assert.ok(passed.layoutUnchanged, `${jobId}: the handed-off layout must not change`);
    assert.ok(passed.archiveRemoved, `${jobId}: the load archive is removed once loaded`);
  }
});

test("the image test refuses a layout blob that is not its digest, and a loaded image that is not the one built", () => {
  const swap = (layoutDirectory, layout) => {
    const path = resolve(layoutDirectory, layout.blobName(layout.layers[1]));
    const bytes = readFileSync(path);
    bytes[0] ^= 1;
    writeFileSync(path, bytes);
  };
  const corrupt = runImageTestSteps("image", "true", { tamper: swap });
  assert.equal(corrupt.stage, "load");
  assert.match(corrupt.load.stdout, /::error::the linux\/arm64 layer blob does not match its digest sha256:/);
  assert.ok(!corrupt.log.includes("docker load"), "a corrupt blob must stop before docker load");
  const config = runImageTestSteps("build", "true", { tamper: (directory, layout) => writeFileSync(resolve(directory, layout.blobName(layout.config)), "{}") });
  assert.equal(config.stage, "load");
  assert.match(config.load.stdout, /::error::the linux\/amd64 config blob does not match its digest/);

  const otherLayers = runImageTestSteps("build", "true", {
    inspect: [{ RootFS: { Type: "layers", Layers: [`sha256:${"1".repeat(64)}`] }, Os: "linux", Architecture: "amd64" }],
  });
  assert.equal(otherLayers.stage, "load");
  assert.match(otherLayers.load.stdout, /::error::the loaded linux\/amd64 image's layers are not the layers of sha256:/);
  const otherPlatform = runImageTestSteps("image", "true", { platform: "linux/amd64" });
  assert.equal(otherPlatform.stage, "load");
  assert.match(otherPlatform.load.stdout, /::error::the image config does not describe a linux\/amd64 image/);
  const unreported = runImageTestSteps("image", "true", { inspect: [] });
  assert.equal(unreported.stage, "load");
  assert.match(unreported.load.stdout, /::error::docker did not report the loaded linux\/arm64 image/);
});

test("image-test-command renders its test in the job that builds each platform image", () => {
  const single = fixture("container-release.json");
  const none = renderReleaseContract(REUSABLE_RELEASE, single);
  assert.ok(!none.steps.includes("Test image before publication"));
  assert.deepEqual(none.issues, []);

  const withTest = (scenario) => ({ ...scenario, inputs: { ...scenario.inputs, "image-test-command": "just image-smoke" } });
  const amd64 = renderReleaseContract(REUSABLE_RELEASE, withTest(single));
  assert.deepEqual(amd64.issues, []);
  const build = amd64.jobs.find((job) => job.id === "build").steps;
  assert.deepEqual(build.slice(-4), ["Verify image layout", "Load image for testing", "Test image before publication", "Hand off the unpublished image"]);

  const multi = renderReleaseContract(REUSABLE_RELEASE, withTest(fixture("container-release-arm64.json")));
  assert.deepEqual(multi.issues, []);
  const image = multi.jobs.find((job) => job.id === "image").steps;
  assert.deepEqual(image.slice(-4), ["Verify image layout", "Load image for testing", "Test image before publication", "Hand off the unpublished platform image"]);
  assert.ok(!multi.jobs.find((job) => job.id === "build").steps.includes("Test image before publication"));

  const unpublished = renderReleaseContract(REUSABLE_RELEASE, {
    ...withTest(single),
    inputs: { ...withTest(single).inputs, "publish-image": false, "image-variant": "" },
  });
  assert.ok(unpublished.issues.includes("image-test-command requires publish-image"));
});

test("each edit that weakens the pre-publish image test is rejected", () => {
  const path = ".github/workflows/reusable-release.yml";
  const mutations = [
    [REUSABLE_RELEASE.replaceAll("        run: ${{ inputs.image-test-command }}\n", "        run: ${{ inputs.image-test-command }} || true\n"), "image-test-command verbatim"],
    [REUSABLE_RELEASE.replaceAll("        # zizmor: ignore[template-injection] caller-owned command; callers pass code, not event data\n        run: ${{ inputs.image-test-command }}\n", "        continue-on-error: true\n        # zizmor: ignore[template-injection] caller-owned command; callers pass code, not event data\n        run: ${{ inputs.image-test-command }}\n"), "must fail the release"],
    [REUSABLE_RELEASE.replace("        if: inputs.image-test-command != ''\n        id: load", "        if: inputs.image-test-command != '' && false\n        id: load"), "Load image for testing must run with exactly"],
    [REUSABLE_RELEASE.replace("if (image.get(\"RootFS\") or {}).get(\"Layers\") != diff_ids:", "if False:"), "with one program"],
  ];
  for (const [mutated, message] of mutations) {
    assert.notEqual(mutated, REUSABLE_RELEASE, message);
    assert.ok(workflowContractIssues(path, mutated).some((issue) => issue.includes(message)), message);
  }
});

test("repository CI runs the real-daemon image load unconditionally on ubuntu-24.04", () => {
  const step = "        run: just image-load-test\n";
  assert.ok(LIVE_CI.includes(step));
  assert.deepEqual(selfCiIssues(LIVE_CI, LIVE_JUSTFILE), []);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace(step, "        run: just check\n"), LIVE_JUSTFILE), [
    "CI must run `just image-load-test`, the release image-test load on a real Docker daemon",
  ]);
  assert.deepEqual(selfCiIssues(LIVE_CI.replace(step, `        if: false\n${step}`), LIVE_JUSTFILE), [
    "CI's `just image-load-test` step must not be conditional",
  ]);
  const imageLoadJob = LIVE_CI.slice(LIVE_CI.indexOf("  image-load:\n"));
  assert.deepEqual(selfCiIssues(LIVE_CI.replace(imageLoadJob, imageLoadJob.replace("runs-on: ubuntu-24.04\n", "runs-on: ubuntu-26.04\n")), LIVE_JUSTFILE), [
    "CI must run `just image-load-test` on ubuntu-24.04, the Docker 28 runner callers release on",
  ]);
  assert.match(LIVE_JUSTFILE, /^image-load-test:\n    node scripts\/image-load\.daemon-test\.mjs$/m);
});
