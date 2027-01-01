// replay: build synthetic git repos in a temp dir, run the real scan
// against them, print verdicts, and clean up. No file contents here are
// real secrets; the .env.local fixture holds an obvious placeholder.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { scanRepo } from "./scan.js";
import { renderText } from "./report.js";

function gitInit(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  const run = (args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  run(["init", "-q", "-b", "main"]);
  run(["config", "user.email", "replay@example.invalid"]);
  run(["config", "user.name", "diffsweep replay"]);
  run(["config", "commit.gpgsign", "false"]);
}

function commitAll(dir: string, message: string): void {
  execFileSync("git", ["-C", dir, "add", "-A"], { stdio: "pipe" });
  execFileSync("git", ["-C", dir, "commit", "-q", "-m", message], { stdio: "pipe" });
}

export interface ReplayCase {
  name: string;
  expected: string;
  verdict: string;
  exitCode: number;
  ok: boolean;
}

export function runReplay(print: (s: string) => void): ReplayCase[] {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "diffsweep-replay-"));
  const cases: ReplayCase[] = [];
  try {
    // Case 1: .env.local untracked, .gitignore missing the line, one
    // uncommitted edit. This is the reported incident shape.
    const exposed = path.join(base, "exposed");
    gitInit(exposed);
    fs.writeFileSync(path.join(exposed, "app.js"), "console.log('v1');\n");
    fs.writeFileSync(path.join(exposed, ".gitignore"), "node_modules/\n");
    commitAll(exposed, "init");
    fs.writeFileSync(path.join(exposed, "app.js"), "console.log('v2');\n");
    fs.writeFileSync(
      path.join(exposed, ".env.local"),
      "EXAMPLE_ONLY_NOT_A_REAL_SECRET=placeholder\n",
    );
    const r1 = scanRepo({ repoPath: exposed, skipOptout: true });
    print("== replay case 1: untracked .env.local, .gitignore has no env line ==");
    print(renderText(r1, false));
    cases.push({
      name: "exposed-env-local",
      expected: "EXPOSED",
      verdict: r1.verdict,
      exitCode: r1.exitCode,
      ok: r1.verdict === "EXPOSED" && r1.exitCode === 2,
    });

    // Case 2: same tree after the suggested .gitignore lines land.
    fs.appendFileSync(path.join(exposed, ".gitignore"), ".env\n.env.*\n!.env.example\n");
    const r2 = scanRepo({ repoPath: exposed, skipOptout: true });
    print("== replay case 2: same tree, .gitignore now covers .env.* ==");
    print(renderText(r2, false));
    cases.push({
      name: "protected-by-gitignore",
      expected: "CLEAR",
      verdict: r2.verdict,
      exitCode: r2.exitCode,
      ok: r2.verdict === "CLEAR" && r2.exitCode === 0,
    });

    // Case 3: clean repo, opt-out evidence present in a fake home.
    const clean = path.join(base, "clean");
    const home = path.join(base, "home");
    gitInit(clean);
    fs.writeFileSync(path.join(clean, "README.md"), "# clean\n");
    fs.writeFileSync(path.join(clean, ".env.example"), "EXAMPLE=\n");
    commitAll(clean, "init");
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "config.toml"), "[analytics]\nenabled = false\n");
    const r3 = scanRepo({ repoPath: clean, homeDir: home, env: {} });
    print("== replay case 3: clean repo, opt-out evidence present ==");
    print(renderText(r3, false));
    cases.push({
      name: "clean-with-optout",
      expected: "CLEAR",
      verdict: r3.verdict,
      exitCode: r3.exitCode,
      ok: r3.verdict === "CLEAR" && r3.exitCode === 0,
    });

    // Case 4: clean repo but no opt-out evidence anywhere.
    const r4 = scanRepo({ repoPath: clean, homeDir: path.join(base, "empty-home"), env: {} });
    print("== replay case 4: clean repo, no opt-out evidence ==");
    print(renderText(r4, false));
    cases.push({
      name: "clean-no-optout-evidence",
      expected: "REVIEW",
      verdict: r4.verdict,
      exitCode: r4.exitCode,
      ok: r4.verdict === "REVIEW" && r4.exitCode === 1,
    });

    for (const c of cases) {
      print(`replay ${c.name}: expected ${c.expected}, got ${c.verdict} (exit ${c.exitCode}) ${c.ok ? "OK" : "MISMATCH"}`);
    }
    return cases;
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}
