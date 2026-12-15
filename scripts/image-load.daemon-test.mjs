// Replays reusable-release.yml's image-test steps against a real Docker daemon, with the workflow's own
// step text: build a tiny FROM scratch image as the release does (type=oci, tar=false, provenance
// mode=max), verify the layout, load it for testing, and run an image test that reads a file back out
// of the loaded image. Nothing is pulled and nothing is pushed.
//
// The release builds with `sbom: true`; this test leaves SBOM out because BuildKit would pull its
// scanner image to produce it, and the SBOM is an attestation manifest the load step skips anyway.
//
// `just image-load-test` runs it; ci.yml runs that on ubuntu-24.04, whose Docker 28 uses the classic
// image store. Without a reachable daemon it reports a skip locally and fails in CI (`CI` set).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stepRunProgram } from "./workflow-contract.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RELEASE = readFileSync(resolve(ROOT, ".github/workflows/reusable-release.yml"), "utf8");
const GITHUB_BASH = ["--noprofile", "--norc", "-eo", "pipefail", "-c"];
const REQUIRED = Boolean(process.env.CI);
const CONTENT = "groovemap image-load test\n";

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: "utf8", ...options });
}

function fail(message, result) {
  console.error(`image-load test failed: ${message}`);
  if (result) console.error(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  process.exit(1);
}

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
  return JSON.stringify(entries);
}

const info = run("docker", ["info", "--format", "{{json .}}"]);
if (info.error || info.status !== 0) {
  if (REQUIRED) fail("no Docker daemon is reachable, and CI must run this test", { stderr: info.stderr ?? String(info.error) });
  console.log("image-load test SKIPPED: no Docker daemon is reachable (CI is not set, so this is not a failure)");
  process.exit(0);
}
const daemon = JSON.parse(info.stdout);
const version = run("docker", ["version", "--format", "{{.Server.Version}} {{.Server.Os}}/{{.Server.Arch}}"]).stdout.trim();
const snapshotter = (daemon.DriverStatus ?? []).find(([key]) => key === "driver-type")?.[1];
const store = snapshotter ? `containerd image store (${snapshotter})` : "classic image store";
const builder = run("docker", ["buildx", "inspect"]).stdout.match(/^Driver:\s*(\S+)/m)?.[1] ?? "unknown";
console.log(`Docker server ${version}; storage driver ${daemon.Driver}; ${store}; buildx builder ${process.env.BUILDX_BUILDER || "(current)"} with driver ${builder}`);
const architecture = version.split("/").at(-1);
if (!["amd64", "arm64"].includes(architecture)) fail(`unsupported daemon architecture ${architecture}`);
const platform = `linux/${architecture}`;

const directory = mkdtempSync(resolve(tmpdir(), "groovemap-image-load-"));
const references = [];
try {
  const context = resolve(directory, "context");
  mkdirSync(resolve(context, "data"), { recursive: true });
  writeFileSync(resolve(context, "hello.txt"), CONTENT);
  writeFileSync(resolve(context, "data/second.txt"), "a second layer\n");
  writeFileSync(resolve(context, "Dockerfile"), "FROM scratch\nCOPY hello.txt /hello.txt\nCOPY data/ /data/\n");
  const layoutDirectory = resolve(directory, "image-layout");
  const build = run("docker", [
    "buildx", "build", "--progress", "plain", "--platform", platform,
    "--output", `type=oci,dest=${layoutDirectory},tar=false`, "--provenance", "mode=max", context,
  ]);
  if (build.status !== 0) fail("docker buildx build could not export the OCI layout", build);

  // The build job serves linux/amd64 alone; each image job serves its matrix platform.
  const jobs = platform === "linux/amd64" ? [["build", ""], ["image", platform]] : [["image", platform]];
  for (const [jobId, verifyPlatform] of jobs) {
    const output = resolve(directory, `${jobId}-github-output`);
    writeFileSync(output, "");
    const env = { ...process.env, GITHUB_OUTPUT: output, LAYOUT_DIRECTORY: layoutDirectory };
    const verify = run("bash", [...GITHUB_BASH, stepRunProgram(RELEASE, jobId, "Verify image layout")], { env: { ...env, PLATFORM: verifyPlatform } });
    if (verify.status !== 0) fail(`${jobId}: Verify image layout failed`, verify);
    const digest = readFileSync(output, "utf8").match(/^digest=(.*)$/m)?.[1];
    if (!digest) fail(`${jobId}: Verify image layout reported no digest`, verify);

    const before = treeDigests(layoutDirectory);
    const archive = resolve(directory, "image-test.tar");
    const loadEnv = { ...env, IMAGE_DIGEST: digest, IMAGE_PLATFORM: platform, ARCHIVE: archive };
    const load = run("bash", [...GITHUB_BASH, stepRunProgram(RELEASE, jobId, "Load image for testing")], { env: loadEnv });
    process.stdout.write(load.stdout);
    process.stderr.write(load.stderr);
    if (load.status !== 0) fail(`${jobId}: Load image for testing failed on ${version} (${store})`);
    const reference = readFileSync(output, "utf8").match(/^reference=(.*)$/m)?.[1];
    if (reference !== `groovemap-image-test:${digest.slice("sha256:".length)}`) fail(`${jobId}: unexpected reference ${reference}`);
    references.push(reference);
    if (treeDigests(layoutDirectory) !== before) fail(`${jobId}: the load step changed the layout that is handed off`);
    if (existsSync(archive)) fail(`${jobId}: the load archive was left behind`);

    // A caller's image test: read a file back out of the loaded image and compare it with the source.
    const command = [
      'container="$(docker create "${IMAGE_REFERENCE}" /none)"',
      'trap \'docker rm "${container}" >/dev/null\' EXIT',
      `test "$(docker cp "\${container}:/hello.txt" - | tar -xO)" = "${CONTENT.trim()}"`,
      'echo "image test passed for ${IMAGE_PLATFORM} ${IMAGE_DIGEST}"',
    ].join("\n");
    const program = stepRunProgram(RELEASE, jobId, "Test image before publication").replace("${{ inputs.image-test-command }}", command);
    const imageTest = run("bash", [...GITHUB_BASH, program], { env: { ...loadEnv, IMAGE_REFERENCE: reference } });
    process.stdout.write(imageTest.stdout);
    if (imageTest.status !== 0) fail(`${jobId}: the image test could not read its file back from ${reference}`, imageTest);
    const failing = run("bash", [...GITHUB_BASH, program.replace(command, "exit 7")], { env: { ...loadEnv, IMAGE_REFERENCE: reference } });
    if (failing.status !== 7) fail(`${jobId}: a failing image test must fail its step (exit ${failing.status})`);
    console.log(`${jobId}: loaded and tested ${platform} ${digest} on Docker ${version} (${store})`);
  }
  console.log("image-load test passed");
} finally {
  for (const reference of new Set(references)) run("docker", ["image", "rm", "--force", reference]);
  rmSync(directory, { recursive: true, force: true });
}
