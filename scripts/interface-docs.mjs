// Checks that keep the interface guide's copyable parts true to the reusable workflows: the input
// and secret tables, the minimal callers that open the guide, the pin form of every automation
// `uses:` line in the documentation, and the documentation index.

import {
  JUSTFILE_CAPABILITIES,
  parseWorkflowDefinition,
  referencedJustRecipes,
  renderCiContract,
  validateWorkflowCall,
} from "./workflow-contract.mjs";

export const MINIMAL_CALLER_LANGUAGES = Object.freeze(["python", "rust", "node"]);
export const MINIMAL_CALLER_MAX_LINES = 20;
export const INPUT_TABLE_HEADER = "| input | type | required | default | purpose |";
export const SECRET_TABLE_HEADER = "| secret | required | purpose |";

const CI_WORKFLOW = "reusable-ci.yml";
const CI_USES = /^\s*uses:\s*groovemap-music\/automation\/\.github\/workflows\/reusable-ci\.yml@(\S+)\s+#\s+(\S+)\s*$/;
const AUTOMATION_USES = /\buses:\s*groovemap-music\/automation\/\S+/;
// A documented pin is a full commit SHA, or the guide's `<40-character-sha>` placeholder, followed
// by the release it is: a real `vX.Y.Z` version or the literal `vX.Y.Z` placeholder.
const DOCUMENTED_PIN = /@(?:[0-9a-f]{40}|<40-character-sha>) # v(?:\d+\.\d+\.\d+|X\.Y\.Z)\s*$/;
const SEMVER_TAG = /^v\d+\.\d+\.\d+$/;
const FULL_SHA = /^[0-9a-f]{40}$/;

function markerIndex(documentation, marker) {
  return documentation.indexOf(`<!-- ${marker} -->`);
}

// The table that directly follows `<!-- <marker> -->`: its header line and its data rows as cells.
function tableAfter(documentation, marker) {
  const start = markerIndex(documentation, marker);
  if (start < 0) return null;
  const lines = documentation.slice(start).split("\n").slice(1);
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  const table = [];
  for (const line of lines) {
    if (!line.startsWith("|")) break;
    table.push(line);
  }
  const cells = (line) => line.replace(/^\|/, "").replace(/\|\s*$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
  return { header: table[0] ?? "", separator: table[1] ?? "", rows: table.slice(2).map(cells) };
}

// How a declared default reads in the default column.
export function documentedDefault(declaration) {
  if (declaration.required || declaration.default === undefined) return "—";
  if (declaration.default === "") return "empty";
  return `\`${declaration.default}\``;
}

function tableShapeIssues(label, table, header) {
  const issues = [];
  if (table.header !== header) issues.push(`${label}: table header must be ${header}`);
  const columns = header.split("|").length - 2;
  if (!new RegExp(`^\\|(?: --- \\|){${columns}}$`).test(table.separator)) issues.push(`${label}: table separator row is malformed`);
  return issues;
}

function rowName(label, cell, issues) {
  const name = cell.match(/^`([A-Za-z0-9_-]+)`$/)?.[1];
  if (!name) issues.push(`${label}: first cell must be one backticked name: ${cell}`);
  return name;
}

// The `<!-- inputs: <workflow> -->` and `<!-- secrets: <workflow> -->` tables must list exactly the
// workflow's declared inputs and secrets, each once, with the declared type, required flag and default.
export function interfaceTableIssues(documentation, workflowFile, workflowSource) {
  const issues = [];
  const definition = parseWorkflowDefinition(workflowSource);
  for (const [kind, declared, header] of [
    ["inputs", definition.inputs, INPUT_TABLE_HEADER],
    ["secrets", definition.secrets, SECRET_TABLE_HEADER],
  ]) {
    if (declared.size === 0) continue;
    const label = `${kind} table for ${workflowFile}`;
    const table = tableAfter(documentation, `${kind}: ${workflowFile}`);
    if (!table) {
      issues.push(`${label}: missing <!-- ${kind}: ${workflowFile} --> table`);
      continue;
    }
    issues.push(...tableShapeIssues(label, table, header));
    const seen = new Set();
    for (const row of table.rows) {
      const name = rowName(label, row[0] ?? "", issues);
      if (!name) continue;
      if (seen.has(name)) issues.push(`${label}: ${name} is listed more than once`);
      seen.add(name);
      const declaration = declared.get(name);
      if (!declaration) {
        issues.push(`${label}: ${name} is not declared by the workflow`);
        continue;
      }
      const expected = kind === "inputs"
        ? [declaration.type ?? "", declaration.required ? "yes" : "no", documentedDefault(declaration)]
        : [declaration.required ? "yes" : "no"];
      const documented = row.slice(1, 1 + expected.length);
      if (JSON.stringify(documented) !== JSON.stringify(expected)) {
        const columns = kind === "inputs" ? "type, required, default" : "required";
        issues.push(`${label}: ${name} must read ${expected.join(" | ")} (${columns}), not ${documented.join(" | ")}`);
      }
      if (row.length !== expected.length + 2 || !row[expected.length + 1]) {
        issues.push(`${label}: ${name} needs exactly one nonempty purpose cell`);
      }
    }
    for (const name of declared.keys()) {
      if (!seen.has(name)) issues.push(`${label}: workflow ${kind.slice(0, -1)} ${name} is missing from the table`);
    }
  }
  return issues;
}

// The `with:` mapping of a caller job, read with just enough YAML for a documented caller: plain
// scalars, `true`/`false`, and `|` or `>-` block scalars.
export function parseCallerInputs(yaml) {
  const lines = yaml.split("\n");
  const start = lines.findIndex((line) => /^\s*with:\s*$/.test(line));
  if (start < 0) return { issues: ["caller has no with: mapping"], inputs: {} };
  const indent = lines[start].match(/^ */)[0].length + 2;
  const inputs = {};
  const issues = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === "") continue;
    const lead = line.match(/^ */)[0].length;
    if (lead < indent) break;
    const entry = line.slice(indent).match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (lead !== indent || !entry) {
      issues.push(`caller with: line is not a key: ${line.trim()}`);
      continue;
    }
    const [, name, raw] = entry;
    if (Object.hasOwn(inputs, name)) issues.push(`caller supplies ${name} more than once`);
    if (raw === "|" || raw === ">-") {
      const body = [];
      while (index + 1 < lines.length && (lines[index + 1].trim() === "" || lines[index + 1].match(/^ */)[0].length > indent)) {
        index += 1;
        body.push(lines[index].trim());
      }
      while (body.length > 0 && body.at(-1) === "") body.pop();
      inputs[name] = raw === "|" ? `${body.join("\n")}\n` : body.join(" ");
    } else {
      const value = raw.replace(/\s+#.*$/, "").trim();
      inputs[name] = value === "true" ? true : value === "false" ? false : value.replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return { issues, inputs };
}

function fencedBlockAfter(documentation, marker) {
  const start = markerIndex(documentation, marker);
  if (start < 0) return null;
  const match = documentation.slice(start).match(/^<!-- [^\n]* -->\n```yaml\n([\s\S]*?)\n```$/m);
  return match ? match[1] : null;
}

// The guide opens with one minimal caller per language, before its second `##` section: each pins
// reusable CI as `@<sha> # vX.Y.Z` to a released version, supplies only the required inputs, names
// only shared Justfile capabilities, and renders a valid CI contract against the current workflow.
export function minimalCallerIssues(documentation, ciSource, changelog) {
  const issues = [];
  const headings = [...documentation.matchAll(/^## (.+)$/gm)];
  if (headings[0]?.[1] !== "Quick start") issues.push("the interface guide must open with a ## Quick start section");
  const quickStartEnd = headings[1]?.index ?? documentation.length;
  const definition = parseWorkflowDefinition(ciSource);
  const required = [...definition.inputs.values()].filter((input) => input.required).map((input) => input.name);
  const pins = new Set();

  for (const language of MINIMAL_CALLER_LANGUAGES) {
    const marker = `minimal-caller: ${language}`;
    const label = `minimal ${language} caller`;
    const yaml = fencedBlockAfter(documentation, marker);
    if (yaml === null) {
      issues.push(`${label}: missing <!-- ${marker} --> followed by a yaml block`);
      continue;
    }
    if (markerIndex(documentation, marker) > quickStartEnd) issues.push(`${label}: must be in the Quick start section`);
    const lineCount = yaml.split("\n").length;
    if (lineCount > MINIMAL_CALLER_MAX_LINES) issues.push(`${label}: ${lineCount} lines, more than ${MINIMAL_CALLER_MAX_LINES}`);

    const uses = yaml.split("\n").map((line) => line.match(CI_USES)).filter(Boolean);
    if (uses.length !== 1) {
      issues.push(`${label}: must call ${CI_WORKFLOW} exactly once as @<40-character sha> # vX.Y.Z`);
    } else {
      const [, sha, version] = uses[0];
      if (!FULL_SHA.test(sha)) issues.push(`${label}: pin must be a full lowercase commit SHA: ${sha}`);
      if (!SEMVER_TAG.test(version)) {
        issues.push(`${label}: pin comment must name a released vX.Y.Z version: ${version}`);
      } else if (!new RegExp(`^## ${version.replaceAll(".", "\\.")}(?: |$)`, "m").test(changelog)) {
        issues.push(`${label}: ${version} is not a released version in CHANGELOG.md`);
      }
      pins.add(`${sha} # ${version}`);
    }

    const parsed = parseCallerInputs(yaml);
    issues.push(...parsed.issues.map((issue) => `${label}: ${issue}`));
    if (parsed.inputs.language !== language) issues.push(`${label}: must set language: ${language}`);
    for (const name of Object.keys(parsed.inputs)) {
      if (definition.inputs.has(name) && !definition.inputs.get(name).required) {
        issues.push(`${label}: supplies optional input ${name}; a minimal caller supplies only required inputs`);
      }
    }
    for (const name of required) {
      if (!Object.hasOwn(parsed.inputs, name)) issues.push(`${label}: does not supply required input ${name}`);
    }
    for (const [name, value] of Object.entries(parsed.inputs)) {
      if (typeof value !== "string" || !name.endsWith("-command")) continue;
      for (const recipe of referencedJustRecipes(value)) {
        if (!Object.hasOwn(JUSTFILE_CAPABILITIES, recipe)) issues.push(`${label}: ${name} runs ${recipe}, which is not a shared Justfile capability`);
      }
    }
    issues.push(...renderCiContract(ciSource, { inputs: parsed.inputs }).issues.map((issue) => `${label}: ${issue}`));
  }
  if (pins.size > 1) issues.push(`minimal callers must share one pin, not ${[...pins].join(", ")}`);
  return { issues, pins: [...pins] };
}

// Every complete caller in the documentation (a yaml block with `jobs:` that calls a reusable
// workflow) supplies inputs the current workflow accepts; CI callers must also render a valid contract.
export function documentedCallerIssues(path, content, workflowSources) {
  const issues = [];
  for (const block of content.matchAll(/^```yaml\n([\s\S]*?)\n```$/gm)) {
    const yaml = block[1];
    const workflow = yaml.match(/^\s*uses:\s*groovemap-music\/automation\/\.github\/workflows\/([a-z-]+\.yml)@/m)?.[1];
    if (!workflow || !/^jobs:\s*$/m.test(yaml)) continue;
    const label = `${path}:${content.slice(0, block.index).split("\n").length}: documented ${workflow} caller`;
    const source = workflowSources[workflow];
    if (!source) {
      issues.push(`${label}: calls an unknown reusable workflow`);
      continue;
    }
    const parsed = parseCallerInputs(yaml);
    const found = workflow === CI_WORKFLOW
      ? renderCiContract(source, { inputs: parsed.inputs }).issues
      : validateWorkflowCall(parseWorkflowDefinition(source), parsed.inputs).issues;
    issues.push(...[...parsed.issues, ...found].map((issue) => `${label}: ${issue}`));
  }
  return issues;
}

// Every automation `uses:` line in the documentation follows the documented pin form.
export function documentedPinIssues(path, content) {
  const issues = [];
  content.split("\n").forEach((line, index) => {
    if (AUTOMATION_USES.test(line) && !DOCUMENTED_PIN.test(line)) {
      issues.push(`${path}:${index + 1}: automation uses: must pin @<40-character sha> # vX.Y.Z`);
    }
  });
  return issues;
}

// Every top-level docs/*.md page except the index itself is linked from docs/README.md.
export function docsIndexIssues(indexContent, docNames, extractLinks) {
  const linked = new Set(extractLinks(indexContent).map((link) => decodeURIComponent(link.split("#", 1)[0])));
  return docNames
    .filter((name) => name !== "README.md" && !linked.has(name))
    .map((name) => `docs/README.md: docs/${name} is missing from the documentation index`);
}
