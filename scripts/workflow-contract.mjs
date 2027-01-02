function parseScalar(value) {
  const trimmed = value.trim().replace(/\s+#.*$/, "");
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "\"\"" || trimmed === "''") return "";
  if (/^(["']).*\1$/.test(trimmed)) return trimmed.slice(1, -1);
  return trimmed;
}

export const JUSTFILE_CAPABILITIES = Object.freeze({
  default: "list the repository's supported recipes without changing state",
  setup: "install the pinned local toolchain or locked dependencies",
  check: "run the complete deterministic, credential-free, offline validation gate",
  format: "apply deterministic source formatting",
  "format-check": "verify formatting without modifying files",
  lint: "run static style and correctness analysis",
  typecheck: "run static type analysis",
  test: "run the repository's deterministic test suite",
  coverage: "generate local coverage evidence",
  audit: "audit locked dependencies for known vulnerabilities",
  "license-check": "validate locked dependency licenses",
  "secret-scan": "scan source and history for committed secrets",
  build: "build a local distributable artifact",
  "install-check": "install and smoke-test the built artifact locally",
  image: "build and inspect a local container image without publishing it",
  "bump-preview": "preview a version change without modifying files",
  bump: "apply an explicitly requested version change without publishing it",
  "release-dry-run": "build and verify release evidence without publishing it",
});

const CORE_JUST_RECIPES = new Set(["default", "check"]);

export function parseJustfileRecipes(content) {
  const recipes = new Set();
  for (const line of content.split("\n")) {
    const match = line.match(/^([A-Za-z0-9][A-Za-z0-9_-]*)(?:\s+[^:]*)?:/);
    if (match) recipes.add(match[1]);
  }
  return recipes;
}

export function referencedJustRecipes(command) {
  if (typeof command !== "string") return [];
  return [...command.matchAll(/(?:^|(?:&&|\|\||;|\n)\s*)just\s+([A-Za-z0-9][A-Za-z0-9_-]*)\b/g)]
    .map((match) => match[1]);
}

export function validateJustfileProvider(
  content,
  commands = [],
  { setupMeaningful = true, extensions = [] } = {},
) {
  const recipes = parseJustfileRecipes(content);
  const issues = [];
  const extensionSet = new Set();
  for (const extension of extensions) {
    if (typeof extension !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(extension)) {
      issues.push(`provider extension must be a lowercase hyphenated recipe: ${extension}`);
    } else if (Object.hasOwn(JUSTFILE_CAPABILITIES, extension)) {
      issues.push(`provider extension duplicates shared capability: ${extension}`);
    } else if (extensionSet.has(extension)) {
      issues.push(`provider extension is declared more than once: ${extension}`);
    } else {
      extensionSet.add(extension);
    }
  }
  for (const recipe of CORE_JUST_RECIPES) {
    if (!recipes.has(recipe)) issues.push(`provider Justfile is missing core recipe: ${recipe}`);
  }
  if (setupMeaningful && !recipes.has("setup")) {
    issues.push("provider Justfile is missing setup for a repository with installable tooling or dependencies");
  }
  for (const recipe of recipes) {
    if (!Object.hasOwn(JUSTFILE_CAPABILITIES, recipe) && !extensionSet.has(recipe)) {
      issues.push(`provider Justfile exposes undocumented recipe: ${recipe}`);
    }
  }
  for (const extension of extensionSet) {
    if (!recipes.has(extension)) issues.push(`declared provider extension is not implemented: ${extension}`);
  }
  for (const command of commands) {
    for (const recipe of referencedJustRecipes(command)) {
      if (!recipes.has(recipe)) issues.push(`workflow command references missing Justfile recipe: ${recipe}`);
    }
  }
  return issues;
}

function parseCallEntries(lines, section) {
  const entries = new Map();
  let activeSection = "";
  let current = null;

  for (const line of lines) {
    const sectionMatch = line.match(/^    (inputs|secrets):\s*$/);
    if (sectionMatch) {
      activeSection = sectionMatch[1];
      current = null;
      continue;
    }
    if (/^    \S/.test(line) && !/^      /.test(line)) {
      activeSection = "";
      current = null;
    }
    if (activeSection !== section) continue;

    const entryMatch = line.match(/^      ([A-Za-z0-9_-]+):\s*$/);
    if (entryMatch) {
      current = { name: entryMatch[1], required: false };
      entries.set(current.name, current);
      continue;
    }
    const propertyMatch = line.match(/^        (description|required|default|type):\s*(.*)$/);
    if (current && propertyMatch) current[propertyMatch[1]] = parseScalar(propertyMatch[2]);
  }
  return entries;
}

// A step's `run:` value: the plain scalar without a trailing comment, or the dedented block body.
// `null` means the step has no `run:` key.
function parseStepRun(raw) {
  const lines = raw.split("\n");
  const start = lines.findIndex((line) => /^        run:/.test(line));
  if (start < 0) return null;
  const inline = lines[start].replace(/^        run:\s*/, "");
  if (!/^[|>][-+]?\s*$/.test(inline)) return String(parseScalar(inline));
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== "" && !/^          /.test(line)) break;
    body.push(line.slice(10));
  }
  while (body.length > 0 && body.at(-1).trim() === "") body.pop();
  return body.join("\n");
}

// A `permissions:` key at `indent`: null when absent, the string for `read-all` / `write-all`, and
// otherwise a scope-to-access map (`{}` for `permissions: {}`).
export function parsePermissions(text, indent) {
  const key = `${" ".repeat(indent)}permissions:`;
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(key));
  if (start < 0) return null;
  const inline = lines[start].slice(key.length).replace(/\s+#.*$/, "").trim();
  if (inline === "{}") return {};
  if (inline !== "") return inline;
  const scope = new RegExp(`^${" ".repeat(indent + 2)}([a-z-]+):\\s*([a-z]+)\\s*(?:#.*)?$`);
  const scopes = {};
  for (const line of lines.slice(start + 1)) {
    const match = line.match(scope);
    if (!match) break;
    scopes[match[1]] = match[2];
  }
  return scopes;
}

function parseJobs(content) {
  const jobs = [];
  const jobsStart = content.search(/^jobs:\s*$/m);
  if (jobsStart < 0) return jobs;
  const source = content.slice(jobsStart);
  const matches = [...source.matchAll(/^  ([A-Za-z0-9_-]+):\s*$/gm)];

  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const block = source.slice(match.index, matches[index + 1]?.index ?? source.length);
    const name = block.match(/^    name:\s*(.+)$/m)?.[1]?.trim() ?? match[1];
    const condition = block.match(/^    if:\s*(.+)$/m)?.[1]?.trim() ?? "";
    const needs = block.match(/^    needs:\s*(.+)$/m)?.[1]?.trim() ?? "";
    const steps = [];
    const stepMatches = [...block.matchAll(/^      - name:\s*(.+)$/gm)];
    for (let stepIndex = 0; stepIndex < stepMatches.length; stepIndex += 1) {
      const stepMatch = stepMatches[stepIndex];
      const raw = block.slice(stepMatch.index, stepMatches[stepIndex + 1]?.index ?? block.length);
      const withInputs = {};
      let inWith = false;
      for (const line of raw.split("\n")) {
        if (/^        with:\s*$/.test(line)) {
          inWith = true;
          continue;
        }
        if (inWith && /^        \S/.test(line) && !/^          /.test(line)) break;
        if (!inWith) continue;
        const input = line.match(/^          ([A-Za-z0-9_-]+):\s*(.*)$/);
        if (input) withInputs[input[1]] = parseScalar(input[2]);
      }
      steps.push({
        name: stepMatch[1].trim(),
        id: raw.match(/^        id:\s*(.+)$/m)?.[1]?.trim() ?? "",
        condition: raw.match(/^        if:\s*(.+)$/m)?.[1]?.trim() ?? "",
        uses: raw.match(/^        uses:\s*([^\s#]+)/m)?.[1] ?? "",
        shell: raw.match(/^        shell:\s*(.+)$/m)?.[1]?.trim() ?? "",
        run: parseStepRun(raw),
        continueOnError: /^        continue-on-error:/m.test(raw),
        with: withInputs,
        raw,
      });
    }
    const header = block.slice(0, stepMatches[0]?.index ?? block.length);
    const continueOnError = /^    continue-on-error:/m.test(header);
    const permissions = parsePermissions(header, 4);
    jobs.push({ id: match[1], name, condition, needs, continueOnError, permissions, steps, raw: block });
  }
  return jobs;
}

// The program one `run:` step hands to bash, as the runner sees it: a `run: |` block without its
// ten-space indent, or a one-line `run:` as written. Tests replay workflow steps through it, so a
// test always runs the workflow's own step text. `run` must be the step's last key.
export function stepRunProgram(content, jobId, stepName) {
  const job = parseWorkflowDefinition(content).jobs.find((candidate) => candidate.id === jobId);
  const step = job?.steps.find((candidate) => candidate.name === stepName);
  if (!step) throw new Error(`job ${jobId} has no step named ${stepName}`);
  const run = step.raw.match(/^        run: (?:\|\n([\s\S]*)|(.*?)\n*)$/m);
  if (!run) throw new Error(`step ${stepName} of job ${jobId} has no trailing run: program`);
  return run[1] === undefined ? run[2] : run[1].replace(/\n+$/, "\n").split("\n").map((line) => line.slice(10)).join("\n");
}

export function parseWorkflowDefinition(content) {
  const lines = content.split("\n");
  const inputs = parseCallEntries(lines, "inputs");
  const secrets = parseCallEntries(lines, "secrets");
  const inputReferences = new Set([...content.matchAll(/\binputs\.([A-Za-z0-9_-]+)/g)].map((match) => match[1]));
  const jobsStart = content.search(/^jobs:\s*$/m);
  const permissions = parsePermissions(jobsStart < 0 ? content : content.slice(0, jobsStart), 0);
  return { content, inputs, secrets, inputReferences, permissions, jobs: parseJobs(content) };
}

export function validateWorkflowSource(content) {
  const issues = [];
  const definition = parseWorkflowDefinition(content);
  if (/^\s*secrets:\s*inherit\s*(?:#.*)?$/m.test(content)) issues.push("unscoped secret inheritance is prohibited");
  for (const input of definition.inputReferences) {
    if (!definition.inputs.has(input)) issues.push(`workflow references undeclared input: ${input}`);
  }
  return issues;
}

export function validateWorkflowCall(definition, suppliedInputs) {
  const issues = [];
  const normalized = {};

  for (const name of Object.keys(suppliedInputs)) {
    if (!definition.inputs.has(name)) issues.push(`undeclared workflow input: ${name}`);
  }
  for (const name of definition.inputReferences) {
    if (!definition.inputs.has(name)) issues.push(`workflow references undeclared input: ${name}`);
  }

  for (const [name, declaration] of definition.inputs) {
    const supplied = Object.hasOwn(suppliedInputs, name);
    const value = supplied ? suppliedInputs[name] : declaration.default;
    normalized[name] = value;
    if (declaration.required && (!supplied || (typeof value === "string" && value.trim() === ""))) {
      issues.push(`required workflow input is missing or blank: ${name}`);
    }
    if (supplied && declaration.type === "boolean" && typeof value !== "boolean") {
      issues.push(`workflow input must be boolean: ${name}`);
    }
    if (supplied && declaration.type === "string" && typeof value !== "string") {
      issues.push(`workflow input must be string: ${name}`);
    }
  }

  return { issues, inputs: normalized };
}

function actorConditionApplies(condition, actor) {
  const unequal = condition.match(/github\.actor\s*!=\s*['"]([^'"]+)['"]/);
  if (unequal) return actor !== unequal[1];
  const equal = condition.match(/github\.actor\s*==\s*['"]([^'"]+)['"]/);
  if (equal) return actor === equal[1];
  return true;
}

function splitTopLevel(expression, operator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < expression.length; index += 1) {
    const character = expression[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (depth === 0 && expression.startsWith(operator, index)) {
      parts.push(expression.slice(start, index));
      index += operator.length - 1;
      start = index + 1;
    }
  }
  parts.push(expression.slice(start));
  return parts;
}

function isWrappedInParentheses(expression) {
  if (!expression.startsWith("(") || !expression.endsWith(")")) return false;
  let depth = 0;
  for (let index = 0; index < expression.length; index += 1) {
    if (expression[index] === "(") depth += 1;
    else if (expression[index] === ")") {
      depth -= 1;
      if (depth === 0) return index === expression.length - 1;
    }
  }
  return false;
}

// Runtime-only expressions are neutral when rendering an input-selected graph.
function inputLeafApplies(leaf, inputs) {
  if (!leaf.includes("inputs.")) return true;
  const comparison = leaf.match(/^inputs\.([A-Za-z0-9_-]+)\s*(==|!=)\s*'([^']*)'$/);
  if (comparison) {
    const value = inputs[comparison[1]];
    const matches = (value === undefined || value === null ? "" : String(value)) === comparison[3];
    return comparison[2] === "==" ? matches : !matches;
  }
  const reference = leaf.match(/^(!?)inputs\.([A-Za-z0-9_-]+)$/);
  if (reference) {
    const truthy = Boolean(inputs[reference[2]]);
    return reference[1] === "!" ? !truthy : truthy;
  }
  return true;
}

function inputConditionApplies(condition, inputs) {
  const expression = condition.trim();
  const disjuncts = splitTopLevel(expression, "||");
  if (disjuncts.length > 1) return disjuncts.some((part) => inputConditionApplies(part, inputs));
  const conjuncts = splitTopLevel(expression, "&&");
  if (conjuncts.length > 1) return conjuncts.every((part) => inputConditionApplies(part, inputs));
  if (isWrappedInParentheses(expression)) return inputConditionApplies(expression.slice(1, -1), inputs);
  return inputLeafApplies(expression, inputs);
}

function conditionApplies(condition, inputs, actor) {
  if (!condition || condition === "always()") return true;
  return actorConditionApplies(condition, actor) && inputConditionApplies(condition, inputs);
}

function isExplicitRelativePath(value, { lcov = false } = {}) {
  if (typeof value !== "string" || value === "" || value !== value.trim()) return false;
  if (
    /[\r\n,\\*?[\]{}]/.test(value)
    || value.startsWith("/")
    || value.startsWith("./")
    || value.startsWith("!")
    || value.endsWith("/")
  ) return false;
  if (value.split("/").includes("..")) return false;
  if (value === "." || value.split("/").includes(".") || value.includes("//")) return false;
  return !lcov || /\.(?:info|lcov)$/.test(value);
}

export function validateCoverageFiles(raw) {
  if (typeof raw !== "string") {
    return { issues: ["coverage-files must be a newline-separated string"], paths: [], codecovFiles: "" };
  }
  const paths = raw.split(/\r?\n/);
  if (paths.at(-1) === "") paths.pop();
  const issues = [];
  const seen = new Set();
  if (paths.length === 0) issues.push("coverage-files must contain at least one explicit path");
  for (const [index, path] of paths.entries()) {
    if (!isExplicitRelativePath(path)) {
      issues.push(`coverage-files entry ${index} is not an explicit repository-relative path`);
    } else if (seen.has(path)) {
      issues.push(`coverage-files contains duplicate path: ${path}`);
    } else {
      seen.add(path);
    }
  }
  return { issues, paths, codecovFiles: issues.length === 0 ? paths.join(",") : "" };
}

export function validateBrowserCoverageMapping(raw) {
  const issues = [];
  if (raw === "" || raw === undefined) {
    return { issues, uploads: [], artifactPaths: [], lcovPaths: [], retainedPaths: [], projectEvidence: [] };
  }
  if (typeof raw !== "string") {
    return {
      issues: ["browser-coverage-mapping must be a JSON string"],
      uploads: [],
      artifactPaths: [],
      lcovPaths: [],
      retainedPaths: [],
      projectEvidence: [],
    };
  }

  let mapping;
  try {
    mapping = JSON.parse(raw);
  } catch {
    return {
      issues: ["browser-coverage-mapping must be valid JSON"],
      uploads: [],
      artifactPaths: [],
      lcovPaths: [],
      retainedPaths: [],
      projectEvidence: [],
    };
  }
  if (!Array.isArray(mapping) || mapping.length === 0) {
    return {
      issues: ["browser-coverage-mapping must be a nonempty JSON array"],
      uploads: [],
      artifactPaths: [],
      lcovPaths: [],
      retainedPaths: [],
      projectEvidence: [],
    };
  }

  const projects = new Set();
  const lcovPaths = new Set();
  const artifactPaths = new Set();
  const uploads = [];
  const projectEvidence = [];
  const retainedPaths = [];
  const retainedPathSet = new Set();
  const retain = (path) => {
    if (!retainedPathSet.has(path)) {
      retainedPathSet.add(path);
      retainedPaths.push(path);
    }
  };
  for (const [index, entry] of mapping.entries()) {
    if (
      !entry
      || typeof entry !== "object"
      || Array.isArray(entry)
      || Object.keys(entry).sort().join("\0") !== ["artifacts", "lcov", "project"].join("\0")
    ) {
      issues.push(`browser-coverage-mapping entry ${index} must contain exactly project, lcov, and artifacts`);
      continue;
    }

    const { project, lcov, artifacts } = entry;
    if (typeof project !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(project)) {
      issues.push(`browser-coverage-mapping entry ${index} has an invalid project flag`);
    } else if (projects.has(project)) {
      issues.push(`browser-coverage-mapping contains duplicate project: ${project}`);
    } else {
      projects.add(project);
    }
    if (!isExplicitRelativePath(lcov, { lcov: true })) {
      issues.push(`browser-coverage-mapping entry ${index} needs one explicit LCOV file`);
    } else if (lcovPaths.has(lcov)) {
      issues.push(`browser-coverage-mapping contains duplicate LCOV file: ${lcov}`);
    } else {
      lcovPaths.add(lcov);
      retain(lcov);
    }
    if (!Array.isArray(artifacts) || artifacts.length === 0) {
      issues.push(`browser-coverage-mapping entry ${index} needs failure-artifact paths`);
    } else {
      for (const artifact of artifacts) {
        if (!isExplicitRelativePath(artifact)) {
          issues.push(`browser-coverage-mapping entry ${index} has a non-explicit failure-artifact path`);
        } else if (artifactPaths.has(artifact)) {
          issues.push(`browser-coverage-mapping contains duplicate artifact path: ${artifact}`);
        } else {
          artifactPaths.add(artifact);
          retain(artifact);
        }
      }
    }
    uploads.push({ project, lcov, flag: `e2e-${project}` });
    projectEvidence.push({ project, retainedPaths: [...new Set([lcov, ...(Array.isArray(artifacts) ? artifacts : [])])] });
  }

  return {
    issues,
    uploads,
    artifactPaths: [...artifactPaths],
    lcovPaths: [...lcovPaths],
    retainedPaths,
    projectEvidence,
  };
}

function sanitizeBuildkitCacheKeySegment(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildkitCacheKeyPrefix(mountIds, imageName, runner) {
  const runnerSlug = sanitizeBuildkitCacheKeySegment(runner);
  return `buildkit-mounts-${mountIds.join("-")}-${imageName}-${runnerSlug}`;
}

export function validateBuildkitCacheMounts(raw, context = {}) {
  if (raw === "" || raw === undefined) return { issues: [], mounts: [], cacheMap: {}, paths: [], keyPrefix: "" };
  if (typeof raw !== "string") {
    return { issues: ["buildkit-cache-mounts must be a JSON string"], mounts: [], cacheMap: {}, paths: [], keyPrefix: "" };
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { issues: ["buildkit-cache-mounts must be valid JSON"], mounts: [], cacheMap: {}, paths: [], keyPrefix: "" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    return {
      issues: ["buildkit-cache-mounts must be a nonempty JSON object"],
      mounts: [],
      cacheMap: {},
      paths: [],
      keyPrefix: "",
    };
  }

  const issues = [];
  const mounts = [];
  const cacheMap = {};
  const paths = [];
  for (const identifier of Object.keys(parsed).sort()) {
    const target = parsed[identifier];
    if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(identifier)) {
      issues.push(`buildkit-cache-mounts id must be a lowercase slug: ${identifier}`);
      continue;
    }
    if (typeof target !== "string" || !target.startsWith("/") || target.split("/").includes("..") || target.trim() !== target) {
      issues.push(`buildkit-cache-mounts target must be an absolute container path: ${identifier}`);
      continue;
    }
    const path = `.buildkit-cache/${identifier}`;
    mounts.push({ id: identifier, target, path });
    cacheMap[path] = target;
    paths.push(path);
  }

  const keyPrefix =
    issues.length === 0
      ? buildkitCacheKeyPrefix(Object.keys(parsed).sort(), context.imageName, context.runner)
      : "";
  return { issues, mounts, cacheMap, paths, keyPrefix };
}

export function renderCiContract(content, scenario) {
  const definition = parseWorkflowDefinition(content);
  const call = validateWorkflowCall(definition, scenario.inputs);
  const actor = scenario.actor ?? "synthetic-developer";
  const issues = [...call.issues];

  if (!new Set(["python", "rust", "node", "mixed"]).has(call.inputs.language)) {
    issues.push("language must be python, rust, node, or mixed");
  }
  if (!new Set(["auto", "on", "off"]).has(call.inputs["rust-compiler-cache"])) {
    issues.push("rust-compiler-cache must be auto, on, or off");
  }
  if (call.inputs["requires-private-library"]) {
    if (!/^[0-9a-f]{40}$/.test(call.inputs["private-library-revision"] ?? "")) {
      issues.push("private-library revision must be a full lowercase commit SHA");
    }
  }
  if (call.inputs["e2e-command"] && !call.inputs["e2e-post-command"]) {
    issues.push("E2E post-processing is required when E2E is enabled");
  }
  const browserCoverage = validateBrowserCoverageMapping(call.inputs["browser-coverage-mapping"]);
  issues.push(...browserCoverage.issues);
  const genericCoverage = validateCoverageFiles(call.inputs["coverage-files"]);
  issues.push(...genericCoverage.issues);
  if (call.inputs["browser-coverage-mapping"] && !call.inputs["e2e-command"]) {
    issues.push("E2E command is required when browser coverage is configured");
  }
  if (call.inputs["e2e-matrix"] && !call.inputs["browser-coverage-mapping"]) {
    issues.push("browser-coverage-mapping is required when e2e-matrix is enabled");
  }
  if (!Object.hasOwn(RELEASE_PLATFORM_SETS, call.inputs.platforms)) {
    issues.push("platforms must be linux/amd64 or linux/amd64,linux/arm64");
  } else if (call.inputs.platforms !== DEFAULT_RELEASE_PLATFORMS && !call.inputs["image-command"]?.trim()) {
    issues.push("image-command is required when platforms includes linux/arm64");
  }

  const jobs = definition.jobs
    .filter((job) => conditionApplies(job.condition, call.inputs, actor))
    .map((job) => ({
      id: job.id,
      name: job.name,
      needs: job.needs,
      steps: job.steps
        .filter((step) => conditionApplies(step.condition, call.inputs, actor))
        .map((step) => step.name),
    }));
  const retainedCoveragePaths = [];
  const retainedCoveragePathSet = new Set();
  for (const path of [...genericCoverage.paths, ...browserCoverage.retainedPaths]) {
    if (!retainedCoveragePathSet.has(path)) {
      retainedCoveragePathSet.add(path);
      retainedCoveragePaths.push(path);
    }
  }
  const validateJob = definition.jobs.find((job) => job.id === "validate");
  const genericUploadStep = validateJob?.steps.find((step) => step.name === "Upload coverage to Codecov");
  const browserJob = definition.jobs.find((job) => job.id === "browser-codecov");
  const browserUploadStep = browserJob?.steps.find((step) => step.name === "Upload browser coverage to Codecov");
  const codecovUploads = [];
  if (call.inputs["upload-codecov"]) {
    codecovUploads.push({
      scope: "generic",
      files: genericCoverage.paths,
      flags: call.inputs["coverage-flags"],
      disableSearch: genericUploadStep?.with.disable_search === true,
    });
    for (const upload of browserCoverage.uploads) {
      codecovUploads.push({
        scope: upload.project,
        files: [upload.lcov],
        flags: upload.flag,
        disableSearch: browserUploadStep?.with.disable_search === true,
      });
    }
  }
  return {
    issues,
    inputs: call.inputs,
    jobs,
    browserUploads: browserCoverage.uploads,
    browserE2eRuns: call.inputs["e2e-matrix"] ? browserCoverage.projectEvidence : [],
    browserArtifactPaths: browserCoverage.artifactPaths,
    browserLcovPaths: browserCoverage.lcovPaths,
    coverageArtifactPaths: genericCoverage.paths,
    retainedCoveragePaths,
    codecovFiles: genericCoverage.codecovFiles,
    codecovUploads,
  };
}

// The two accepted `platforms` values. linux/amd64 keeps the single-job image publication; the
// multi-platform value builds every platform on its own native runner and merges one index.
export const DEFAULT_RELEASE_PLATFORMS = "linux/amd64";
export const RELEASE_PLATFORM_SETS = Object.freeze({
  "linux/amd64": Object.freeze(["linux/amd64"]),
  "linux/amd64,linux/arm64": Object.freeze(["linux/amd64", "linux/arm64"]),
});

export function resolveReleasePlatforms(raw, { publishImage = false, runner = "", arm64Runner = "" } = {}) {
  if (typeof raw !== "string" || !Object.hasOwn(RELEASE_PLATFORM_SETS, raw)) {
    return { issues: ["platforms must be linux/amd64 or linux/amd64,linux/arm64"], multiPlatform: false, platforms: [] };
  }
  const multiPlatform = raw !== DEFAULT_RELEASE_PLATFORMS;
  const issues = [];
  if (multiPlatform && publishImage !== true) issues.push("a multi-platform platforms value requires publish-image");
  const platforms = RELEASE_PLATFORM_SETS[raw].map((platform) => ({
    platform,
    slug: platform.replace("/", "-"),
    runner: platform === "linux/arm64" ? arm64Runner : runner,
  }));
  return { issues, multiPlatform, platforms };
}

function jobSteps(definition, id) {
  return definition.jobs.find((job) => job.id === id)?.steps ?? [];
}

function releaseEvidence(definition, publishImage, multiPlatform) {
  const named = (name, pool) => pool.find((step) => step.name === name);
  const buildSteps = jobSteps(definition, "build");
  const publishSteps = jobSteps(definition, "publish");
  const verifiedBy = (steps) => named("Verify checksums, notices, SBOM, and artifact set", steps)?.raw ?? "";
  const handoff = named("Hand off unattested release files", buildSteps)?.raw ?? "";
  const retained = named("Retain repository-named release artifact", publishSteps)?.raw ?? "";
  const artifactAttestation = named("Attest release artifacts", publishSteps);
  const evidence = new Set();

  // The build job verifies what it hands off, and the publish job verifies it again before attesting.
  const verified = (marker) => [buildSteps, publishSteps].every((steps) => verifiedBy(steps).includes(marker));
  const carried = (input) => handoff.includes(input) && retained.includes(input);
  if (verified("sha256sum --check") && carried("inputs.checksums-path")) evidence.add("checksums");
  if (verified("NOTICES_PATH") && carried("inputs.notices-path")) evidence.add("legal-notices");
  if (verified("SBOM_PATH") && carried("inputs.sbom-path")) evidence.add("sbom");
  if (artifactAttestation?.uses.startsWith("actions/attest-build-provenance@")) evidence.add("artifact-provenance");
  if (!publishImage) return evidence;

  const attests = (step, digest) =>
    step?.uses.startsWith("actions/attest-build-provenance@")
    && step.raw.includes(`subject-digest: \${{ ${digest} }}`)
    && step.raw.includes("push-to-registry: true");
  const exportsAttestedLayout = (raw) =>
    raw.includes("provenance: mode=max")
    && raw.includes("sbom: true")
    && raw.includes("outputs: type=oci,dest=${{ runner.temp }}/image-layout,tar=false")
    && !/^\s+push:\s*true/m.test(raw);

  if (!multiPlatform) {
    const imageBuild = named("Build versioned image as an OCI layout", buildSteps)?.raw ?? "";
    if (exportsAttestedLayout(imageBuild)) evidence.add("image-sbom-provenance");
    if (attests(named("Attest published image", jobSteps(definition, "publish-image")), "steps.image.outputs.digest")) {
      evidence.add("image-registry-attestation");
    }
    return evidence;
  }

  const imageJob = definition.jobs.find((job) => job.id === "image");
  const platformSteps = imageJob?.steps ?? [];
  const indexSteps = jobSteps(definition, "image-index");
  const platformBuild = named("Build platform image as an OCI layout", platformSteps)?.raw ?? "";
  if (exportsAttestedLayout(platformBuild) && platformBuild.includes("platforms: ${{ matrix.platform }}")) {
    evidence.add("image-sbom-provenance");
  }
  const runnerGuard = named("Verify native image runner", platformSteps)?.raw ?? "";
  if (
    imageJob?.raw.includes("inputs.arm64-runner")
    && runnerGuard.includes("${{ runner.arch }}")
    && runnerGuard.includes("linux/arm64) expected_architecture=ARM64")
  ) {
    evidence.add("native-platform-builds");
  }
  if (
    attests(named("Attest linux/amd64 image manifest", indexSteps), "steps.index.outputs.linux-amd64-digest")
    && attests(named("Attest linux/arm64 image manifest", indexSteps), "steps.index.outputs.linux-arm64-digest")
  ) {
    evidence.add("platform-registry-attestation");
  }
  const index = named("Create and verify multi-platform image index", indexSteps)?.raw ?? "";
  if (
    index.includes('"imagetools", "create"')
    && index.includes('"--dry-run"')
    && index.includes('planned_images = verify(json.loads(planned), platforms, "planned")')
    && index.includes('published_images = verify(json.loads(published), platforms, "published")')
    && index.includes("if published_images != planned_images:")
  ) {
    evidence.add("multi-platform-index");
  }
  if (attests(named("Attest published image index", indexSteps), "steps.index.outputs.digest")) {
    evidence.add("image-registry-attestation");
  }
  return evidence;
}

const BUILDKIT_CACHE_STEPS = ["Resolve BuildKit cache mounts", "Restore BuildKit cache mounts", "Inject BuildKit cache mounts"];

// Each image-building job carries its own cache-mount wiring; the job condition may supply the
// publish-image gate that a step condition omits.
function buildkitCacheIssues(job, mounts) {
  const issues = [];
  const steps = job?.steps ?? [];
  const label = job ? ` (${job.id} job)` : "";
  const named = (name) => steps.find((step) => step.name === name);
  for (const name of BUILDKIT_CACHE_STEPS) {
    const step = named(name);
    if (!step) {
      issues.push(`release workflow is missing the BuildKit cache-mount step: ${name}${label}`);
      continue;
    }
    const gate = `${job?.condition ?? ""} && ${step.condition}`;
    if (!gate.includes("inputs.publish-image") || !step.condition.includes("inputs.buildkit-cache-mounts != ''")) {
      issues.push(`BuildKit cache-mount step must be gated on publish-image and a nonempty mapping${label}: ${name}`);
    }
  }
  const restore = named("Restore BuildKit cache mounts");
  const inject = named("Inject BuildKit cache mounts");
  if (restore && !restore.uses.startsWith("actions/cache@")) {
    issues.push(`BuildKit cache mounts must be restored with a pinned actions/cache${label}`);
  }
  if (restore && !`${restore.with.key ?? ""}`.includes("hashFiles(inputs.dockerfile)")) {
    issues.push(`BuildKit cache-mount key must derive from the caller's Dockerfile hash${label}`);
  }
  if (restore && !/restore-keys:\s*\|\s*\n\s*\$\{\{ steps\.buildkit-cache\.outputs\.key-prefix \}\}-\s*$/m.test(restore.raw)) {
    issues.push(`BuildKit cache-mount restore must fall back to the mount-id key prefix${label}`);
  }
  if (inject && !inject.uses.startsWith("reproducible-containers/buildkit-cache-dance@")) {
    issues.push(`BuildKit cache mounts must be injected with a pinned buildkit-cache-dance${label}`);
  }
  if (inject && inject.with["cache-map"] !== "${{ steps.buildkit-cache.outputs.cache-map }}") {
    issues.push(`BuildKit cache-mount injection must consume the resolved cache map${label}`);
  }
  if (inject && inject.with["skip-extraction"] !== "${{ steps.buildkit-cache-restore.outputs.cache-hit }}") {
    issues.push(`BuildKit cache-mount extraction must be skipped on an exact cache hit${label}`);
  }
  if (mounts.length > 0 && !inject) issues.push(`configured BuildKit cache mounts have no injection step${label}`);
  return issues;
}

export function renderReleaseContract(content, scenario) {
  const definition = parseWorkflowDefinition(content);
  const call = validateWorkflowCall(definition, scenario.inputs);
  const issues = [...call.issues];
  const identityStep = jobSteps(definition, "identity")
    .find((step) => step.name === "Enforce version-tag trigger and repository identity")?.raw ?? "";
  const retainedStep = jobSteps(definition, "publish")
    .find((step) => step.name === "Retain repository-named release artifact")?.raw ?? "";
  const repositoryName = call.inputs["repository-name"];
  const tag = scenario.ref?.replace(/^refs\/tags\//, "") ?? "";
  const imageVariant = call.inputs["image-variant"] ?? "";
  const artifactVariant = call.inputs["artifact-variant"] ?? "";
  const imageName = imageVariant ? `${repositoryName}-${imageVariant}` : repositoryName;
  const artifactName = `${repositoryName}-${tag}${artifactVariant ? `-${artifactVariant}` : ""}`;

  if (!identityStep.includes('"${EVENT_NAME}" != "push"') || !identityStep.includes("^refs/tags/v[0-9]")) {
    issues.push("release workflow is missing its pushed-version-tag guard");
  }
  if (!identityStep.includes('"${REPOSITORY_NAME}" != "${ACTUAL_REPOSITORY_NAME}"')) {
    issues.push("release workflow is missing its repository identity guard");
  }
  if (!identityStep.includes('"${REVISION}" =~ ^[0-9a-f]{40}$')) {
    issues.push("release workflow is missing its immutable image revision guard");
  }
  if (!identityStep.includes('image_name="${REPOSITORY_NAME}-${IMAGE_VARIANT}"')) {
    issues.push("release workflow is missing repository-derived image naming");
  }
  if (
    !identityStep.includes('"${ARTIFACT_VARIANT}" =~ ^[a-z0-9]+(-[a-z0-9]+)*$')
    || !identityStep.includes('artifact_name="${artifact_name}-${ARTIFACT_VARIANT}"')
  ) {
    issues.push("release workflow is missing validated artifact variant naming");
  }
  if (!retainedStep.includes("name: ${{ needs.identity.outputs.artifact-name }}")) {
    issues.push("release workflow is missing the validated artifact identity");
  }
  if (
    !identityStep.includes("linux/amd64,linux/arm64) platform_list='[\"linux/amd64\",\"linux/arm64\"]' ;;")
    || !identityStep.includes('"${PLATFORMS}" != "linux/amd64" && "${PUBLISH_IMAGE}" != "true"')
  ) {
    issues.push("release workflow is missing its image platform guard");
  }
  const identityJob = definition.jobs.find((job) => job.id === "identity");
  for (const output of ["artifact-name", "image-name", "platform-list"]) {
    if (!identityJob?.raw.includes(`      ${output}: \${{ steps.identity.outputs.${output} }}\n`)) {
      issues.push(`release workflow is missing the validated ${output} job output`);
    }
  }
  for (const id of ["build", "publish-image", "image", "image-index"]) {
    const jobMetadata = jobSteps(definition, id).find((step) => step.name === "Generate version-only image metadata");
    if (!jobMetadata?.raw.includes("/${{ needs.identity.outputs.image-name }}")) {
      issues.push(`release workflow is missing the validated image identity in the ${id} job`);
    }
  }

  if (scenario.eventName !== "push" || !/^refs\/tags\/v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/.test(scenario.ref ?? "")) {
    issues.push("release publication requires a pushed version tag");
  }
  if (repositoryName !== scenario.actualRepositoryName) issues.push("repository name drift detected");
  if (!/^[0-9a-f]{40}$/.test(scenario.revision ?? "")) issues.push("image revision must be a full lowercase commit SHA");
  if (artifactVariant !== "" && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(artifactVariant)) {
    issues.push("artifact variant must be a lowercase hyphen-separated slug");
  }
  if (scenario.expectedImageName && scenario.expectedImageName !== imageName) issues.push("repository/image name drift detected");
  if (scenario.expectedArtifactName && scenario.expectedArtifactName !== artifactName) {
    issues.push("repository/artifact name drift detected");
  }

  const buildkit = validateBuildkitCacheMounts(call.inputs["buildkit-cache-mounts"], {
    imageName,
    runner: call.inputs["runner"],
  });
  issues.push(...buildkit.issues);
  for (const id of ["build", "image"]) {
    issues.push(...buildkitCacheIssues(definition.jobs.find((job) => job.id === id), buildkit.mounts));
  }
  if (buildkit.mounts.length > 0 && call.inputs["publish-image"] !== true) {
    issues.push("buildkit-cache-mounts requires publish-image");
  }

  const publishImage = call.inputs["publish-image"] === true;
  const platforms = resolveReleasePlatforms(call.inputs.platforms, {
    publishImage,
    runner: call.inputs.runner,
    arm64Runner: call.inputs["arm64-runner"],
  });
  issues.push(...platforms.issues);

  const evidence = releaseEvidence(definition, publishImage, platforms.multiPlatform);
  const requiredEvidence = ["checksums", "legal-notices", "sbom", "artifact-provenance"];
  if (publishImage) requiredEvidence.push("image-sbom-provenance", "image-registry-attestation");
  if (publishImage && platforms.multiPlatform) {
    requiredEvidence.push("native-platform-builds", "platform-registry-attestation", "multi-platform-index");
  }
  for (const item of requiredEvidence) {
    if (!evidence.has(item)) issues.push(`missing release evidence: ${item}`);
  }

  const actor = scenario.actor ?? "synthetic-developer";
  const jobs = definition.jobs
    .filter((job) => conditionApplies(job.condition, call.inputs, actor))
    .map((job) => ({
      id: job.id,
      name: job.name,
      needs: job.needs,
      steps: job.steps.filter((step) => conditionApplies(step.condition, call.inputs, actor)).map((step) => step.name),
    }));
  const renderedSteps = jobs.flatMap((job) => job.steps);
  const rendersJob = (id) => jobs.some((job) => job.id === id);
  const buildSteps = jobs.find((job) => job.id === "build")?.steps ?? [];
  if (publishImage && platforms.multiPlatform) {
    if (buildSteps.includes("Build versioned image as an OCI layout") || rendersJob("publish-image")) {
      issues.push("a multi-platform release must not also publish the single-platform image");
    }
    if (!rendersJob("image") || !rendersJob("image-index")) {
      issues.push("a multi-platform release must render the native image and index jobs");
    }
  } else {
    if (rendersJob("image") || rendersJob("image-index")) {
      issues.push("a single-platform release must not render the multi-platform image jobs");
    }
    if (publishImage && (!rendersJob("publish-image") || !buildSteps.includes("Build versioned image as an OCI layout"))) {
      issues.push("a single-platform image release must build in the build job and publish in the publish-image job");
    }
  }

  // A caller's image test gates publication: it must run on the job that builds each platform image,
  // after the layout is verified and before that job hands the layout off to be pushed.
  const imageTest = `${call.inputs["image-test-command"] ?? ""}`.trim() !== "";
  if (imageTest && !publishImage) issues.push("image-test-command requires publish-image");
  if (imageTest && publishImage) {
    const builder = jobs.find((job) => job.id === (platforms.multiPlatform ? "image" : "build"));
    const handoff = platforms.multiPlatform ? "Hand off the unpublished platform image" : "Hand off the unpublished image";
    const order = ["Verify image layout", "Load image for testing", "Test image before publication", handoff];
    const positions = order.map((name) => builder?.steps.indexOf(name) ?? -1);
    if (positions.some((position) => position < 0) || positions.some((position, i) => i > 0 && position <= positions[i - 1])) {
      issues.push(`image-test-command must run its image test between the layout check and the hand-off in the ${builder?.id} job`);
    }
  }

  return {
    issues,
    inputs: call.inputs,
    artifactName,
    imageName,
    evidence: [...evidence].sort(),
    jobs,
    steps: renderedSteps,
    imagePlatforms: publishImage ? platforms.platforms : [],
    buildkitCacheMounts: buildkit.mounts,
    buildkitCacheMap: buildkit.cacheMap,
    buildkitCachePaths: buildkit.paths,
    buildkitCacheKeyPrefix: buildkit.keyPrefix,
  };
}

// The github-actions entry must scan the root and every composite action directory. A bare
// `directory: /` only reaches .github/workflows and a root action.yml, so the composite actions go unchecked.
export function validateDependabotActionDirectories(content) {
  const start = content.match(/^  - package-ecosystem:\s*github-actions\s*$/m);
  if (!start) return ["Dependabot github-actions entry is missing"];
  const rest = content.slice(start.index + start[0].length);
  const block = rest.slice(0, rest.search(/^  - package-ecosystem:/m) === -1 ? rest.length : rest.search(/^  - package-ecosystem:/m));
  if (/^    directory:/m.test(block)) return ["Dependabot github-actions must use directories, not directory"];
  const listed = block.match(/^    directories:\s*\n((?:      - .*\n?)*)/m);
  if (!listed) return ["Dependabot github-actions must declare directories"];
  const entries = listed[1].split("\n").map((line) => line.replace(/^      - /, "").trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
  const missing = ["/", "/.github/actions/*"].filter((directory) => !entries.includes(directory));
  return missing.map((directory) => `Dependabot github-actions directories must include ${directory}`);
}

export function validateDependabotLabels(content, expectedLabels) {
  const issues = [];
  const starts = [...content.matchAll(/^  - package-ecosystem:\s*([^\s#]+)/gm)];
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index];
    const ecosystem = start[1];
    const block = content.slice(start.index, starts[index + 1]?.index ?? content.length);
    const labelLine = block.match(/^    labels:\s*\[([^\]]*)\]\s*$/m);
    if (!labelLine) {
      issues.push(`Dependabot ${ecosystem} labels must use the declared exact set`);
      continue;
    }
    const actual = labelLine[1].split(",").map((label) => label.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
    const expected = [...expectedLabels];
    if (actual.length !== new Set(actual).size || actual.sort().join("\0") !== expected.sort().join("\0")) {
      issues.push(`Dependabot ${ecosystem} labels must be exactly: ${expectedLabels.join(", ")}`);
    }
  }
  return issues;
}
