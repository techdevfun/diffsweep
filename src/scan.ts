// diffsweep scan: run real git, build the sweep inventory, collect
// opt-out evidence, and assemble findings. File contents in the tree
// are never read; sizes come from lstat and names from git itself.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  CAP_BYTES,
  DEFAULT_MAX_ENTRIES,
  VERSION,
  applyPolicy,
  assessCap,
  classifyPath,
  exitCodeFor,
  gitignoreSuggestions,
  parsePolicy,
  parsePorcelainV2,
  verdictFromFindings,
  type CapAssessment,
  type Finding,
  type Policy,
  type SweepEntry,
  type Verdict,
} from "./core.js";

export class NotAGitRepoError extends Error {}
export class ScanInputError extends Error {}

export interface ScanOptions {
  repoPath: string;
  homeDir?: string;
  skipOptout?: boolean;
  policyPath?: string;
  baselinePath?: string;
  maxEntries?: number;
  capBytes?: number;
  now?: Date;
  env?: NodeJS.ProcessEnv;
}

export interface OptoutEvidence {
  checked: boolean;
  codexConfig: {
    path: string;
    state: "disabled" | "enabled" | "missing-section" | "missing-file" | "unreadable";
  };
  telemetryEnv: { name: string; state: "set" | "unset" }[];
}

export interface Receipt {
  tool: string;
  version: string;
  generatedAt: string;
  repo: string;
  verdict: Verdict;
  exitCode: number;
  cap: CapAssessment;
  counts: {
    sweepEntries: number;
    untracked: number;
    trackedChanged: number;
    sensitiveInSweep: number;
    knownConfigInSweep: number;
    ignoredSensitive: number;
    trackedSensitive: number;
    findings: number;
    truncated: boolean;
  };
  entries: SweepEntry[];
  ignoredSensitive: { path: string; rule: string; protectedBy: string | null }[];
  trackedSensitive: { path: string; rule: string }[];
  suggestions: string[];
  optout: OptoutEvidence;
  findings: Finding[];
  baseline: { path: string; newFindings: number; knownFindings: number } | null;
}

function git(repo: string, args: string[], input?: string): string {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

export function resolveRepoRoot(repoPath: string): string {
  const abs = path.resolve(repoPath);
  if (!fs.existsSync(abs)) {
    throw new NotAGitRepoError(`path does not exist: ${abs}`);
  }
  try {
    const top = git(abs, ["rev-parse", "--show-toplevel"]).trim();
    return top;
  } catch {
    throw new NotAGitRepoError(
      `not a git working tree: ${abs}. diffsweep simulates a diff sweep, so it needs a real git repo.`,
    );
  }
}

const TELEMETRY_ENV_NAMES = [
  "DO_NOT_TRACK",
  "DISABLE_TELEMETRY",
  "OTEL_SDK_DISABLED",
  "CLAUDE_CODE_DISABLE_TELEMETRY",
  "CODEX_DISABLE_TELEMETRY",
];

/**
 * Read opt-out evidence from the machine: the [analytics] switch in
 * ~/.codex/config.toml and the presence (never the value) of known
 * telemetry environment variables.
 */
export function collectOptout(homeDir: string, env: NodeJS.ProcessEnv): OptoutEvidence {
  const configPath = path.join(homeDir, ".codex", "config.toml");
  let state: OptoutEvidence["codexConfig"]["state"];
  let text: string | null = null;
  try {
    text = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    state = code === "ENOENT" ? "missing-file" : "unreadable";
  }
  if (text !== null) {
    state = parseAnalyticsSwitch(text);
  } else {
    state = state!;
  }
  return {
    checked: true,
    codexConfig: { path: configPath, state },
    telemetryEnv: TELEMETRY_ENV_NAMES.map((name) => ({
      name,
      state: env[name] !== undefined ? ("set" as const) : ("unset" as const),
    })),
  };
}

/** Minimal TOML section scan: find enabled = true/false under [analytics]. */
export function parseAnalyticsSwitch(toml: string): "disabled" | "enabled" | "missing-section" {
  let inAnalytics = false;
  let sawSection = false;
  for (const rawLine of toml.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const section = line.match(/^\[([^\]]+)\]$/);
    if (section) {
      inAnalytics = (section[1] ?? "").trim() === "analytics";
      if (inAnalytics) sawSection = true;
      continue;
    }
    if (inAnalytics) {
      const kv = line.match(/^enabled\s*=\s*(true|false)\s*$/);
      if (kv) return kv[1] === "false" ? "disabled" : "enabled";
    }
  }
  return sawSection ? "missing-section" : "missing-section";
}

function loadPolicy(policyPath: string | undefined, repoRoot: string): Policy | null {
  const candidate = policyPath
    ? path.resolve(policyPath)
    : path.join(repoRoot, "diffsweep.policy.json");
  if (!fs.existsSync(candidate)) {
    if (policyPath) throw new ScanInputError(`policy file not found: ${candidate}`);
    return null;
  }
  try {
    return parsePolicy(fs.readFileSync(candidate, "utf8"));
  } catch (err) {
    throw new ScanInputError(`invalid policy ${candidate}: ${(err as Error).message}`);
  }
}

interface BaselineShape {
  findings?: { id: string; path: string | null }[];
}

function loadBaseline(baselinePath: string | undefined): BaselineShape | null {
  if (!baselinePath) return null;
  const abs = path.resolve(baselinePath);
  if (!fs.existsSync(abs)) throw new ScanInputError(`baseline file not found: ${abs}`);
  try {
    return JSON.parse(fs.readFileSync(abs, "utf8")) as BaselineShape;
  } catch (err) {
    throw new ScanInputError(`invalid baseline ${abs}: ${(err as Error).message}`);
  }
}

export function scanRepo(options: ScanOptions): Receipt {
  const now = options.now ?? new Date();
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const capBytes = options.capBytes ?? CAP_BYTES;
  const repoRoot = resolveRepoRoot(options.repoPath);
  const policy = loadPolicy(options.policyPath, repoRoot);
  const baseline = loadBaseline(options.baselinePath);

  const statusRaw = git(repoRoot, [
    "status",
    "--porcelain=v2",
    "-z",
    "--untracked-files=all",
  ]);
  const porcelain = parsePorcelainV2(statusRaw);
  const truncated = porcelain.length > maxEntries;
  const considered = truncated ? porcelain.slice(0, maxEntries) : porcelain;

  const entries: SweepEntry[] = considered.map((p) => {
    let bytes = 0;
    let symlink = false;
    if (p.category !== "deleted") {
      try {
        const st = fs.lstatSync(path.join(repoRoot, p.path));
        bytes = st.size;
        symlink = st.isSymbolicLink();
      } catch {
        bytes = 0;
      }
    }
    const entry: SweepEntry = {
      path: p.path,
      category: p.category,
      bytes,
      symlink,
      sensitive: classifyPath(p.path),
      inSweep: p.category !== "deleted",
    };
    if (p.origPath) entry.origPath = p.origPath;
    return entry;
  });

  // Ignored untracked files with sensitive names: protected today, but
  // worth naming the rule that protects them (git check-ignore -v).
  const ignoredRaw = git(repoRoot, [
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "-z",
  ]);
  const ignoredPaths = ignoredRaw.split("\0").filter((s) => s.length > 0);
  // Dependency trees are not the user's secrets; node_modules paths
  // are excluded from the protected list entirely.
  const allIgnoredSensitive = ignoredPaths.filter(
    (p) =>
      !p.split("/").includes("node_modules") &&
      classifyPath(p)?.level === "exposed",
  );
  // Cap the named list; the count stays exact. A node_modules tree can
  // hold hundreds of token-named files and none of them is the story.
  const ignoredSensitivePaths = allIgnoredSensitive.slice(0, 25);
  const protectedBy = checkIgnoreSources(repoRoot, ignoredSensitivePaths);
  const ignoredSensitive = ignoredSensitivePaths.map((p) => ({
    path: p,
    rule: classifyPath(p)?.rule ?? "unknown",
    protectedBy: protectedBy.get(p) ?? null,
  }));

  // Tracked files with sensitive names: already committed, so a diff
  // sweep only carries them when they change, but the name alone is
  // evidence worth a review.
  const trackedRaw = git(repoRoot, ["ls-files", "-z"]);
  const trackedPaths = trackedRaw.split("\0").filter((s) => s.length > 0);
  const trackedSensitive = trackedPaths
    .filter((p) => classifyPath(p)?.level === "exposed")
    .slice(0, maxEntries)
    .map((p) => ({ path: p, rule: classifyPath(p)?.rule ?? "unknown" }));

  const sweepEntries = entries.filter((e) => e.inSweep);
  const totalBytes = sweepEntries.reduce((sum, e) => sum + e.bytes, 0);
  const cap = assessCap(totalBytes, capBytes);

  const findings: Finding[] = [];
  const suggestionSet = new Set<string>();

  for (const entry of sweepEntries) {
    if (!entry.sensitive) continue;
    if (entry.sensitive.level === "info") {
      // Untracked is the decision point: the file is about to enter
      // the repo for the first time, the cheap moment to check it.
      // Tracked-and-changed already has history, so plain INFO stays
      // honest there and escalation belongs to the content scanner.
      const preCommit = entry.category === "untracked";
      findings.push({
        id: "DS007",
        severity: "info",
        path: entry.path,
        ...(preCommit ? { preCommit: true } : {}),
        message: preCommit
          ? `untracked ${entry.sensitive.reason} (${entry.sensitive.rule}) is at the decision point before it first enters the repo and would be swept into the diff payload; pre-commit warning, informational only, verdict unchanged - check it for a live token before committing, a content scanner decides`
          : `${entry.category} ${entry.sensitive.reason} (${entry.sensitive.rule}) would be swept into the diff payload; informational only, verdict unchanged - a content scanner decides whether it holds a live token`,
      });
      continue;
    }
    const finding: Finding = {
      id: "DS001",
      severity: "exposed",
      path: entry.path,
      message:
        entry.category === "untracked"
          ? `untracked ${entry.sensitive.reason} (${entry.sensitive.rule}) is not covered by .gitignore and would be swept into the diff payload`
          : `${entry.category} ${entry.sensitive.reason} (${entry.sensitive.rule}) would be swept into the diff payload`,
    };
    if (policy) {
      const outcome = applyPolicy(policy, entry.path, now);
      if (outcome.suppressedBy) finding.suppressedBy = outcome.suppressedBy;
      for (const pattern of outcome.expiredMatches) {
        findings.push({
          id: "DS004",
          severity: "review",
          path: entry.path,
          message: `policy allowlist entry "${pattern}" has expired and no longer suppresses this path`,
        });
      }
    }
    findings.push(finding);
    if (entry.category === "untracked" && !finding.suppressedBy) {
      for (const s of gitignoreSuggestions(entry.path)) suggestionSet.add(s);
    }
  }

  if (cap.overCap) {
    findings.push({
      id: "DS002",
      severity: "review",
      path: null,
      message: `sweep total ${totalBytes} bytes exceeds the ${capBytes} byte (1 MiB) payload cap by ${cap.overflowBytes} bytes; which files fit under the cap is decided by the client, not by you`,
    });
  }

  if (truncated) {
    findings.push({
      id: "DS005",
      severity: "review",
      path: null,
      message: `inventory truncated at ${maxEntries} of ${porcelain.length} changed/untracked entries; the sweep simulation is incomplete`,
    });
  }

  for (const t of trackedSensitive) {
    const alreadySwept = sweepEntries.some((e) => e.path === t.path && e.sensitive);
    if (alreadySwept) continue;
    findings.push({
      id: "DS006",
      severity: "review",
      path: t.path,
      message: `tracked file with a sensitive name (${t.rule}) is already committed; it enters the sweep whenever it changes`,
    });
  }

  const homeDir = options.homeDir ?? os.homedir();
  const optout: OptoutEvidence = options.skipOptout
    ? {
        checked: false,
        codexConfig: { path: path.join(homeDir, ".codex", "config.toml"), state: "missing-file" },
        telemetryEnv: [],
      }
    : collectOptout(homeDir, options.env ?? process.env);

  if (optout.checked) {
    const state = optout.codexConfig.state;
    if (state === "enabled") {
      findings.push({
        id: "DS003",
        severity: "review",
        path: null,
        message: `[analytics] enabled = true in ${optout.codexConfig.path}; the opt-out switch is on, not off`,
      });
    } else if (state !== "disabled") {
      findings.push({
        id: "DS003",
        severity: "review",
        path: null,
        message: `no opt-out evidence: [analytics] enabled = false not found in ${optout.codexConfig.path} (state: ${state}). A toggle you cannot point to is a claim, not a control`,
      });
    }
  }

  let baselineInfo: Receipt["baseline"] = null;
  if (baseline && options.baselinePath) {
    const known = new Set(
      (baseline.findings ?? []).map((f) => `${f.id}:${f.path ?? ""}`),
    );
    let newCount = 0;
    let knownCount = 0;
    for (const f of findings) {
      if (known.has(`${f.id}:${f.path ?? ""}`)) {
        f.knownFromBaseline = true;
        knownCount++;
      } else {
        newCount++;
      }
    }
    baselineInfo = {
      path: path.resolve(options.baselinePath),
      newFindings: newCount,
      knownFindings: knownCount,
    };
  }

  const verdict = verdictFromFindings(findings);
  return {
    tool: "diffsweep",
    version: VERSION,
    generatedAt: now.toISOString(),
    repo: repoRoot,
    verdict,
    exitCode: exitCodeFor(verdict),
    cap,
    counts: {
      sweepEntries: sweepEntries.length,
      untracked: sweepEntries.filter((e) => e.category === "untracked").length,
      trackedChanged: sweepEntries.filter((e) => e.category !== "untracked").length,
      sensitiveInSweep: sweepEntries.filter((e) => e.sensitive?.level === "exposed").length,
      knownConfigInSweep: sweepEntries.filter((e) => e.sensitive?.level === "info").length,
      ignoredSensitive: allIgnoredSensitive.length,
      trackedSensitive: trackedSensitive.length,
      findings: findings.length,
      truncated,
    },
    entries,
    ignoredSensitive,
    trackedSensitive,
    suggestions: [...suggestionSet].sort(),
    optout,
    findings,
    baseline: baselineInfo,
  };
}

function checkIgnoreSources(repoRoot: string, paths: string[]): Map<string, string> {
  const result = new Map<string, string>();
  if (paths.length === 0) return result;
  try {
    const out = git(repoRoot, ["check-ignore", "-v", "-z", "--stdin"], paths.join("\0") + "\0");
    // -z format: source NUL linenum NUL pattern NUL pathname NUL, repeated.
    const fields = out.split("\0");
    for (let i = 0; i + 3 < fields.length; i += 4) {
      const source = fields[i] ?? "";
      const line = fields[i + 1] ?? "";
      const pattern = fields[i + 2] ?? "";
      const pathname = fields[i + 3] ?? "";
      if (pathname) result.set(pathname, `${source}:${line}:${pattern}`);
    }
  } catch {
    // check-ignore exits 1 when nothing matches; evidence is optional.
  }
  return result;
}
