import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// Live smoke, read-only: scan a real git repo on this machine.
// DIFFSWEEP_LIVE_REPO overrides the target; default is this checkout
// itself (in CI that is the real repository under test). The verdict
// is whatever the tree says; we assert shape and a verdict exit code,
// never a fabricated CLEAR.
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(root, "dist", "cli.js");
const target = process.env.DIFFSWEEP_LIVE_REPO || root;

test("live smoke: scan a real repo read-only", (t) => {
  let scanTarget = target;
  const probe = spawnSync("git", ["-C", scanTarget, "rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  if (probe.status !== 0 && !process.env.DIFFSWEEP_LIVE_REPO) {
    // Local build tree without .git (CI checkouts always have one):
    // fall back to a temp repo so the suite still exercises a real
    // git working tree end to end.
    scanTarget = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-live-"));
    t.after(() => fs.rmSync(scanTarget, { recursive: true, force: true }));
    execFileSync("git", ["-C", scanTarget, "init", "-q", "-b", "main"]);
    fs.writeFileSync(path.join(scanTarget, "README.md"), "# live fallback\n");
  }
  const res = spawnSync("node", [cli, "scan", scanTarget, "--skip-optout", "--json"], {
    encoding: "utf8",
  });
  assert.ok([0, 1, 2].includes(res.status), `exit ${res.status}: ${res.stderr}`);
  const receipt = JSON.parse(res.stdout);
  assert.equal(receipt.tool, "diffsweep");
  assert.ok(["EXPOSED", "REVIEW", "CLEAR"].includes(receipt.verdict));
  assert.equal(receipt.exitCode, res.status);
  assert.ok(Array.isArray(receipt.entries));
  assert.ok(receipt.cap.totalBytes >= 0);
});
