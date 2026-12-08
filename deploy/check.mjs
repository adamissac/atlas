// Static check of the Atlas 2.0 container files for machines without Docker. It builds and starts nothing.
//   node deploy/check.mjs            parse compose, check paths and required limits, check pinned image digests
//   node deploy/check.mjs --offline  skip the two registry lookups (and use a cached yaml parser if npx has one)
// Not a substitute for "docker compose config" and a real build; docs/atlas2/ci-proposed.yml runs those.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const at = (...p) => resolve(root, ...p);
const read = (p) => readFileSync(at(p), "utf8");
const done = [];
const ok = (m) => { done.push(m); console.log(`ok  ${m}`); };

// 1. The compose file is valid YAML. No YAML parser is a dependency of this repo, so the "yaml" package's own CLI is used.
const [compose] = JSON.parse(execFileSync("npx", ["-y", "yaml@2.9.1", "--json"], { input: read("deploy/compose.yml"), encoding: "utf8" }));
ok("deploy/compose.yml parses as YAML");

// 2. Every path the compose file names exists.
for (const [name, s] of Object.entries(compose.services)) {
  const ctx = resolve(at("deploy"), s.build.context);
  assert(existsSync(resolve(ctx, s.build.dockerfile)), `${name}: Dockerfile missing`);
  for (const o of s.security_opt ?? []) if (o.startsWith("seccomp=")) {
    const p = resolve(at("deploy"), o.slice(8));
    assert(existsSync(p), `${name}: seccomp profile missing`);
    assert.equal(JSON.parse(readFileSync(p, "utf8")).defaultAction, "SCMP_ACT_ERRNO", "seccomp profile must deny by default");
  }
  for (const n of s.networks) assert(compose.networks[n], `${name}: network ${n} is not defined`);
}
ok("compose build contexts, Dockerfiles, seccomp profile and networks exist");

// 3. The runner keeps the limits the mandate asks for.
const w = compose.services["browser-worker"];
assert.deepEqual(w.cap_drop, ["ALL"]);
assert(w.security_opt.includes("no-new-privileges:true") && w.security_opt.some((o) => o.startsWith("seccomp=")));
assert.equal(w.read_only, true);
assert(w.tmpfs.some((t) => t.startsWith("/tmp:")), "profile must live on tmpfs");
assert(w.mem_limit && w.cpus && w.pids_limit, "memory, cpu and pids limits");
assert(w.user && w.user !== "root" && w.user !== "0");
for (const k of ["ports", "volumes", "privileged", "network_mode", "cap_add", "devices", "extra_hosts", "pid", "ipc"]) assert(!(k in w), `browser-worker must not set ${k}`);
assert.equal(w.environment.ATLAS_BROWSER_CHANNEL, "bundled");
const inf = compose.services.inference;
assert(inf.volumes.every((v) => v.endsWith(":ro")), "weights are mounted read-only");
assert(inf.ports.every((p) => /^\$\{ATLAS_INFERENCE_BIND_IP:\?/.test(p)), "inference port is published on one named address only");
assert(/\$\{ATLAS_INFERENCE_KEY:\?/.test(inf.environment.VLLM_API_KEY), "inference key is required");
ok("browser-worker: cap_drop ALL, no-new-privileges, seccomp, read-only root, tmpfs, mem/cpu/pids limits, non-root, no ports/volumes; inference: key required, private bind, read-only weights");

// 4. Every variable compose asks for is in the example file, and the example holds no values.
const example = Object.fromEntries(read("deploy/env.example").split("\n").filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
for (const v of new Set([...read("deploy/compose.yml").matchAll(/\$\{([A-Z0-9_]+)/g)].map((m) => m[1]))) assert(v in example, `${v} is missing from deploy/env.example`);
for (const [k, v] of Object.entries(example)) assert(v === "" || k === "ATLAS_MAX_MODEL_LEN", `deploy/env.example must not carry a value for ${k}`);
ok("deploy/env.example lists every variable and holds no secrets");

// 5. Every COPY source in the Dockerfiles exists, and nothing copies the whole tree.
const images = {};
for (const [df, ctx] of [["services/browser-worker/Dockerfile", "."], ["services/inference/Dockerfile", "services/inference"]]) {
  const text = read(df);
  for (const line of text.split("\n").filter((l) => /^COPY\s/.test(l))) {
    const parts = line.split(/\s+/).slice(1).filter((p) => !p.startsWith("--"));
    for (const src of parts.slice(0, -1)) { assert(src !== ".", `${df}: never COPY the whole context`); assert(existsSync(at(ctx, src)), `${df}: COPY source ${src} missing`); }
  }
  const from = text.match(/^FROM\s+(\S+):(\S+)@(sha256:[0-9a-f]{64})$/m);
  assert(from, `${df}: base image must be pinned by tag and digest`);
  images[df] = from.slice(1);
}
const bw = read("services/browser-worker/Dockerfile");
assert(/^USER\s+pwuser$/m.test(bw) && /ATLAS_BROWSER_CHANNEL=bundled/.test(bw) && /^HEALTHCHECK\s/m.test(bw));
assert(/^HEALTHCHECK\s/m.test(read("services/inference/Dockerfile")));
ok("Dockerfiles: COPY sources exist, bases pinned by digest, non-root user, bundled channel, health checks");

// 6. The Playwright image matches the playwright-core version this repo locks.
const versions = new Set([...read("pnpm-lock.yaml").matchAll(/playwright-core@(\d+\.\d+\.\d+)/g)].map((m) => m[1]));
assert.equal(versions.size, 1, `expected one playwright-core version, found ${[...versions]}`);
assert(images["services/browser-worker/Dockerfile"][1].startsWith(`v${[...versions][0]}-`), "Playwright image tag must match playwright-core");
ok(`Playwright image tag matches playwright-core ${[...versions][0]} in pnpm-lock.yaml`);

// 7. The pinned tags still exist with the pinned digests (read-only registry queries).
if (!process.argv.includes("--offline")) {
  const [, pwTag, pwDigest] = images["services/browser-worker/Dockerfile"];
  const r = await fetch(`https://mcr.microsoft.com/v2/playwright/manifests/${pwTag}`, { method: "HEAD", headers: { accept: "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json" } });
  assert.equal(r.headers.get("docker-content-digest"), pwDigest, "Playwright image digest changed");
  const [, vTag, vDigest] = images["services/inference/Dockerfile"];
  const hub = await (await fetch(`https://hub.docker.com/v2/repositories/vllm/vllm-openai/tags/${vTag}`)).json();
  assert.equal(hub.digest, vDigest, "vLLM image digest changed");
  ok(`registry: playwright:${pwTag} and vllm/vllm-openai:${vTag} exist with the pinned digests`);
}
console.log(`\n${done.length} checks passed. Not checked: the builds, and anything at run time (no Docker here).`);
