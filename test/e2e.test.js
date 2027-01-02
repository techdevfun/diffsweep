import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "dist", "cli.js");

function tmpRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-e2e-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (args) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "e2e@example.invalid"]);
  git(["config", "user.name", "diffsweep e2e"]);
  git(["config", "commit.gpgsign", "false"]);
  return { dir, git };
}

function commitAll(git) {
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "init"]);
}

function run(args, opts = {}) {
  const res = spawnSync("node", [cli, ...args], { encoding: "utf8", ...opts });
  return { code: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

test("replay: EXPOSED then protected then CLEAR then REVIEW, exit 0", () => {
  const res = run(["replay"]);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /verdict: EXPOSED \(exit 2\)/);
  assert.match(res.stdout, /protected by \.gitignore:3:\.env\.\*/);
  assert.match(res.stdout, /replay clean-with-optout: expected CLEAR, got CLEAR \(exit 0\) OK/);
  assert.match(res.stdout, /replay clean-no-optout-evidence: expected REVIEW, got REVIEW \(exit 1\) OK/);
});

test("check on untracked .env.local is EXPOSED exit 2 with suggestions", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, ".env.local"), "PLACEHOLDER=1\n");
  const res = run(["check", dir, "--skip-optout"]);
  assert.equal(res.code, 2);
  assert.match(res.stdout, /SENSITIVE:env-file/);
  assert.match(res.stdout, /\.env\.\*/);
  assert.match(res.stdout, /verdict: EXPOSED/);
});

test("check --json receipt shape and counts", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, "app.js"), "2\n");
  fs.writeFileSync(path.join(dir, "notes.txt"), "hello\n");
  const res = run(["scan", dir, "--skip-optout", "--json"]);
  assert.equal(res.code, 0, res.stderr);
  const receipt = JSON.parse(res.stdout);
  assert.equal(receipt.tool, "diffsweep");
  assert.equal(receipt.verdict, "CLEAR");
  assert.equal(receipt.cap.capBytes, 1048576);
  assert.equal(receipt.counts.sweepEntries, 2);
  assert.equal(receipt.counts.untracked, 1);
  assert.ok(receipt.entries.every((e) => typeof e.bytes === "number"));
});

test("over-cap sweep is REVIEW exit 1", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, "big.bin"), Buffer.alloc(1100000, 65));
  const res = run(["check", dir, "--skip-optout"]);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /OVER CAP/);
  assert.match(res.stdout, /DS002/);
});

test("not a git repo is an input error exit 3, not a verdict", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-nogit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const res = run(["check", dir]);
  assert.equal(res.code, 3);
  assert.match(res.stderr, /not a git working tree/);
});

test("tracked sensitive name is REVIEW even when unmodified", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "credentials.json"), "{}\n");
  commitAll(git);
  const res = run(["check", dir, "--skip-optout"]);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /DS006/);
});

test("known tool config in sweep is INFO, verdict stays CLEAR", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, ".mcp.json"), "{}\n");
  fs.mkdirSync(path.join(dir, "supabase"));
  fs.writeFileSync(path.join(dir, "supabase", "config.toml"), "# clean\n");
  const res = run(["check", dir, "--skip-optout", "--json"]);
  assert.equal(res.code, 0, res.stdout);
  const receipt = JSON.parse(res.stdout);
  assert.equal(receipt.verdict, "CLEAR");
  assert.equal(receipt.counts.sensitiveInSweep, 0);
  assert.equal(receipt.counts.knownConfigInSweep, 2);
  assert.equal(receipt.findings.filter((f) => f.id === "DS007" && f.severity === "info").length, 2);
  // Both are untracked: decision point, so pre-commit warnings.
  assert.equal(receipt.findings.filter((f) => f.id === "DS007" && f.preCommit === true).length, 2);
  assert.match(receipt.findings.find((f) => f.id === "DS007").message, /decision point/);
  assert.deepEqual(receipt.suggestions, []);
  const text = run(["check", dir, "--skip-optout"]);
  assert.equal(text.code, 0, text.stdout);
  assert.match(text.stdout, /INFO \(pre-commit\)/);
  // Summary line repeats the count so it survives a skim, still INFO.
  assert.match(
    text.stdout,
    /verdict: CLEAR \(exit 0\) - INFO \(pre-commit\): 2 known tool config file\(s\) about to enter the repo unreviewed/,
  );
});

test("tracked known tool config is not a REVIEW finding", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, ".mcp.json"), "{}\n");
  fs.mkdirSync(path.join(dir, "supabase"));
  fs.writeFileSync(path.join(dir, "supabase", "config.toml"), "# clean\n");
  commitAll(git);
  const res = run(["check", dir, "--skip-optout"]);
  assert.equal(res.code, 0, res.stdout);
  assert.doesNotMatch(res.stdout, /DS006/);
  // Tracked-and-changed: plain INFO, no pre-commit warning.
  fs.writeFileSync(path.join(dir, ".mcp.json"), "{\"changed\":true}\n");
  const changed = run(["check", dir, "--skip-optout", "--json"]);
  assert.equal(changed.code, 0, changed.stdout);
  const receipt = JSON.parse(changed.stdout);
  const ds007 = receipt.findings.filter((f) => f.id === "DS007");
  assert.equal(ds007.length, 1);
  assert.equal(ds007[0].preCommit, undefined);
  assert.doesNotMatch(ds007[0].message, /decision point/);
  const changedText = run(["check", dir, "--skip-optout"]);
  assert.equal(changedText.code, 0, changedText.stdout);
  assert.match(changedText.stdout, /verdict: CLEAR \(exit 0\)\n/);
  assert.doesNotMatch(changedText.stdout, /INFO \(pre-commit\):/);
});

test("symlink is inventoried by link size, never followed", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.symlinkSync("/etc/hostname", path.join(dir, "host-link"));
  const res = run(["inventory", dir, "--skip-optout", "--json"]);
  assert.equal(res.code, 0, res.stderr);
  const receipt = JSON.parse(res.stdout);
  const link = receipt.entries.find((e) => e.path === "host-link");
  assert.ok(link);
  assert.equal(link.symlink, true);
  assert.equal(link.bytes, "/etc/hostname".length);
});

test("entry cap truncation is a REVIEW finding", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), "x\n");
  const res = run(["check", dir, "--skip-optout", "--max-entries", "2"]);
  assert.equal(res.code, 1);
  assert.match(res.stdout, /DS005/);
  assert.match(res.stdout, /TRUNCATED/);
});

test("policy allowlist suppresses; expired entry becomes REVIEW", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.mkdirSync(path.join(dir, "fixtures"));
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, "fixtures", "test.pem"), "placeholder\n");
  const policyPath = path.join(dir, "policy.json");
  fs.writeFileSync(
    policyPath,
    JSON.stringify({
      allow: [{ pattern: "fixtures/*.pem", reason: "synthetic", expires: "2999-01-01" }],
    }),
  );
  // policy.json itself is untracked but not sensitive; verdict CLEAR.
  let res = run(["check", dir, "--skip-optout", "--policy", policyPath]);
  assert.equal(res.code, 0, res.stdout);
  assert.match(res.stdout, /suppressed by policy/);

  fs.writeFileSync(
    policyPath,
    JSON.stringify({
      allow: [{ pattern: "fixtures/*.pem", reason: "synthetic", expires: "2020-01-01" }],
    }),
  );
  res = run(["check", dir, "--skip-optout", "--policy", policyPath]);
  assert.equal(res.code, 2, res.stdout); // no longer suppressed: EXPOSED again
  assert.match(res.stdout, /DS004/);
});

test("baseline suppresses known findings, new exposure still fails", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, ".env.local"), "PLACEHOLDER=1\n");
  const baselinePath = path.join(dir, "baseline.json");
  let res = run(["check", dir, "--skip-optout", "--out", baselinePath]);
  assert.equal(res.code, 2);
  res = run(["check", dir, "--skip-optout", "--baseline", baselinePath]);
  assert.equal(res.code, 0, res.stdout);
  assert.match(res.stdout, /known from baseline/);
  fs.writeFileSync(path.join(dir, "id_rsa"), "placeholder\n");
  res = run(["check", dir, "--skip-optout", "--baseline", baselinePath]);
  assert.equal(res.code, 2, res.stdout);
});

test("SARIF output is 2.1.0 with rules and results", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, ".env.local"), "PLACEHOLDER=1\n");
  const res = run(["check", dir, "--skip-optout", "--sarif"]);
  assert.equal(res.code, 2);
  const sarif = JSON.parse(res.stdout);
  assert.equal(sarif.version, "2.1.0");
  const run0 = sarif.runs[0];
  assert.equal(run0.tool.driver.name, "diffsweep");
  assert.ok(run0.tool.driver.rules.some((r) => r.id === "DS001"));
  assert.ok(run0.results.some((r) => r.ruleId === "DS001" && r.level === "error"));
});

test("opt-out evidence: disabled is CLEAR, enabled and missing are REVIEW", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-home-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });

  fs.writeFileSync(path.join(home, ".codex", "config.toml"), "[analytics]\nenabled = false\n");
  assert.equal(run(["check", dir, "--home", home]).code, 0);

  fs.writeFileSync(path.join(home, ".codex", "config.toml"), "[analytics]\nenabled = true\n");
  const enabled = run(["check", dir, "--home", home]);
  assert.equal(enabled.code, 1);
  assert.match(enabled.stdout, /DS003/);

  const missing = run(["check", dir, "--home", path.join(home, "nope")]);
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /no opt-out evidence/);
});

test("paths with spaces survive the whole pipeline", (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, "my secret notes.txt"), "x\n");
  const res = run(["check", dir, "--skip-optout", "--json"]);
  const receipt = JSON.parse(res.stdout);
  assert.ok(receipt.entries.some((e) => e.path === "my secret notes.txt"));
});

test("init writes a policy sample and refuses to overwrite", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-init-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = run(["init"], { cwd: dir });
  assert.equal(first.code, 0, first.stderr);
  const policy = JSON.parse(fs.readFileSync(path.join(dir, "diffsweep.policy.json"), "utf8"));
  assert.ok(policy.allow[0].expires);
  assert.equal(run(["init"], { cwd: dir }).code, 3);
  assert.equal(run(["init", "--force"], { cwd: dir }).code, 0);
});

test("explain and playbook render; unknown command exits 3", () => {
  assert.match(run(["explain"]).stdout, /sweep model/);
  assert.match(run(["explain", "names"]).stdout, /env-file/);
  assert.match(run(["explain", "limits"]).stdout, /Simulation, not capture/);
  assert.match(run(["playbook"]).stdout, /Rotate first/);
  assert.match(run(["explain"]).stdout, /baseline receipt is optional/);
  assert.match(run(["explain"]).stdout, /treat it like a lockfile/);
  assert.match(run(["playbook"]).stdout, /never refreshed silently/);
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  assert.match(readme, /--baseline receipt\.json\s+# optional; only new findings fail/);
  assert.match(readme, /# baseline: diffsweep-baseline\.json\s+# optional; omit for the no-baseline default/);
  assert.equal(run(["frobnicate"]).code, 3);
});

test("examples script: exposed example EXPOSED, clean example CLEAR", () => {
  const res = spawnSync("bash", [path.join(root, "examples", "run.sh")], {
    encoding: "utf8",
    env: { ...process.env, DIFFSWEEP_CLI: cli },
  });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /examples\/exposed verdict: EXPOSED \(exit 2\)/);
  assert.match(res.stdout, /examples\/clean verdict: CLEAR \(exit 0\)/);
});

test("preflight is clean on this repo and catches a planted violation", (t) => {
  const clean = spawnSync("node", [path.join(root, "scripts", "preflight.js")], {
    encoding: "utf8",
  });
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-preflight-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Planted non-ASCII text, built from an escape so this test file
  // itself stays clean under preflight.
  fs.writeFileSync(path.join(dir, "bad.md"), "caf\u00e9\n");
  const dirty = spawnSync("node", [path.join(root, "scripts", "preflight.js"), dir], {
    encoding: "utf8",
  });
  assert.equal(dirty.status, 1);
  assert.match(dirty.stdout + dirty.stderr, /bad\.md/);
});

test("MCP handshake, tools/list and tools/call check", async (t) => {
  const { dir, git } = tmpRepo(t);
  fs.writeFileSync(path.join(dir, "app.js"), "1\n");
  commitAll(git);
  fs.writeFileSync(path.join(dir, ".env.local"), "PLACEHOLDER=1\n");

  const proc = spawn("node", [cli, "mcp"], { stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => proc.kill());
  const lines = [];
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk) => {
    for (const line of chunk.split("\n")) if (line.trim()) lines.push(JSON.parse(line));
  });
  const send = (obj) => proc.stdin.write(JSON.stringify(obj) + "\n");
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "check", arguments: { path: dir, skipOptout: true } },
  });
  send({
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: { name: "explain", arguments: { topic: "limits" } },
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
  proc.stdin.end();

  const byId = new Map(lines.map((l) => [l.id, l]));
  assert.equal(byId.get(1).result.serverInfo.name, "diffsweep");
  const toolNames = byId.get(2).result.tools.map((tool) => tool.name);
  assert.deepEqual(toolNames, ["scan", "check", "explain"]);
  const checkText = byId.get(3).result.content[0].text;
  assert.equal(JSON.parse(checkText).verdict, "EXPOSED");
  assert.match(byId.get(4).result.content[0].text, /Limits/);
});
