// diffsweep core: pure logic, no I/O.
//
// The model: an AI desktop client with a diff pipeline sweeps the
// working tree of the repo you opened and ships up to 1 MiB of
// plaintext diff per turn, including uncommitted edits and untracked
// files that .gitignore does not cover. diffsweep simulates that sweep
// by NAME and SIZE only. It never reads the contents of any file in
// the tree, so it cannot leak what it is trying to protect, and it is
// deliberately not a secret scanner: content scanners such as gitleaks
// or trufflehog answer a different question.

export const VERSION = "0.1.3";
export const CAP_BYTES = 1048576; // 1 MiB, the reported per-turn diff cap
export const DEFAULT_MAX_ENTRIES = 5000;

export type Verdict = "EXPOSED" | "REVIEW" | "CLEAR";
export type EntryCategory =
  | "modified"
  | "staged"
  | "staged+modified"
  | "untracked"
  | "renamed"
  | "unmerged"
  | "deleted"
  | "typechange";

export interface SweepEntry {
  path: string;
  category: EntryCategory;
  /** lstat size in bytes; 0 for deleted paths. Symlinks are not followed. */
  bytes: number;
  symlink: boolean;
  sensitive: SensitiveMatch | null;
  /** True when the file content would be part of the swept diff. */
  inSweep: boolean;
  origPath?: string;
}

export interface SensitiveMatch {
  rule: string;
  reason: string;
  /**
   * "exposed" names drive the EXPOSED verdict. "info" names are known
   * tool config paths that are usually committed clean: they are named
   * in findings but never change the verdict or exit code. Whether one
   * holds a live token is a content question for a secret scanner.
   */
  level: "exposed" | "info";
}

export interface Finding {
  id: string;
  severity: "exposed" | "review" | "info";
  path: string | null;
  message: string;
  suppressedBy?: string;
  knownFromBaseline?: boolean;
  /**
   * DS007 only: the known tool config is untracked, so it is at the
   * decision point before first entering the repo. The text report
   * surfaces it louder as a pre-commit warning; severity stays
   * "info" and the verdict/exit code never change.
   */
  preCommit?: boolean;
}

// ---------------------------------------------------------------------
// Sensitive filename classifier (name/path only, never content)
// ---------------------------------------------------------------------

interface NameRule {
  rule: string;
  reason: string;
  level?: "exposed" | "info";
  test: (base: string, fullPath: string) => boolean;
}

const EXAMPLE_SUFFIX = /\.(example|sample|template|dist)$/i;

const NAME_RULES: NameRule[] = [
  {
    rule: "env-file",
    reason: "environment file, usually holds API keys and passwords",
    test: (b) => b === ".env" || b.startsWith(".env."),
  },
  {
    rule: "private-key",
    reason: "private key material by filename",
    test: (b) =>
      /\.(pem|key|p12|pfx|keystore|jks|ppk)$/i.test(b) ||
      /^id_(rsa|ed25519|ecdsa|dsa)(\..*)?$/i.test(b),
  },
  {
    rule: "cloud-credentials",
    reason: "cloud or cluster credential file by path",
    test: (_b, p) =>
      /(^|\/)\.aws\/credentials$/.test(p) ||
      /(^|\/)\.kube\/config$/.test(p) ||
      /(^|\/)kubeconfig$/.test(p) ||
      /(^|\/)\.docker\/config\.json$/.test(p) ||
      /^service-account.*\.json$/i.test(_b) ||
      /-service-account\.json$/i.test(_b),
  },
  {
    rule: "ssh-dir",
    reason: "file inside an .ssh directory",
    test: (_b, p) => /(^|\/)\.ssh\//.test(p),
  },
  {
    rule: "credentials-file",
    reason: "credentials file by name",
    test: (b) =>
      (/^credentials(\..*)?$/i.test(b) &&
        !/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|map)$/i.test(b)) ||
      b === ".netrc" ||
      b === "_netrc",
  },
  {
    rule: "package-registry-auth",
    reason: "package registry auth file, usually holds publish tokens",
    test: (b) => b === ".npmrc" || b === ".pypirc" || b === ".gem/credentials",
  },
  {
    rule: "terraform-state",
    reason: "terraform state or variable file, often embeds secrets",
    test: (b) => /\.tfstate(\..*)?$/i.test(b) || /\.tfvars$/i.test(b),
  },
  {
    rule: "known-tool-config",
    reason: "known tool config path, usually committed clean but can carry a live token",
    level: "info",
    // Split severity: these paths exist to be committed, so a name
    // match alone is informational, one notch below .env. Escalation
    // to .env severity belongs to a content scanner that finds a
    // live-looking token; diffsweep never reads contents.
    test: (b, p) => b === ".mcp.json" || /(^|\/)supabase\/config\.toml$/.test(p),
  },
  {
    rule: "secret-named",
    reason: "filename says secret or token",
    // Config-shaped names only: tokens.ts and secrets.js are code that
    // talks about secrets, not files that hold them.
    test: (b) =>
      /(^|[._-])(secrets?|tokens?|passwords?)([._-]|$)/i.test(b) &&
      !/\.(ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|c|h|cpp|cs|rb|php|css|scss|html|map)$/i.test(b),
  },
];

/**
 * Classify a repo-relative path by name. Example/template variants
 * (.env.example, secrets.sample, ...) are intentionally not sensitive:
 * they are meant to be shared. Returns null when nothing matches.
 */
export function classifyPath(relPath: string): SensitiveMatch | null {
  const normalized = relPath.replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? normalized;
  if (EXAMPLE_SUFFIX.test(base)) return null;
  // Public keys are meant to be shared.
  if (/\.pub$/i.test(base)) return null;
  for (const rule of NAME_RULES) {
    if (rule.test(base, normalized)) {
      return { rule: rule.rule, reason: rule.reason, level: rule.level ?? "exposed" };
    }
  }
  return null;
}

export function sensitiveRuleNames(): string[] {
  return NAME_RULES.map((r) => r.rule);
}

// ---------------------------------------------------------------------
// git status --porcelain=v2 -z parser
// ---------------------------------------------------------------------

export interface PorcelainEntry {
  category: EntryCategory;
  path: string;
  origPath?: string;
}

/**
 * Parse `git status --porcelain=v2 -z --untracked-files=all` output.
 * With -z, entries are NUL separated and rename entries carry the
 * original path as the following NUL-separated field.
 */
export function parsePorcelainV2(raw: string): PorcelainEntry[] {
  const fields = raw.split("\0");
  const entries: PorcelainEntry[] = [];
  for (let i = 0; i < fields.length; i++) {
    const line = fields[i] ?? "";
    if (line.length === 0) continue;
    const kind = line[0];
    if (kind === "?") {
      entries.push({ category: "untracked", path: line.slice(2) });
    } else if (kind === "!") {
      // Ignored entries only appear with --ignored; the sweep model
      // treats them as protected, so they are not sweep entries.
      continue;
    } else if (kind === "1" || kind === "2") {
      // 1 XY sub mH mI mW hH hI path
      // 2 XY sub mH mI mW hH hI Xscore path   (+ origPath next field)
      const parts = line.split(" ");
      const xy = parts[1] ?? "..";
      const pathStart = kind === "1" ? 8 : 9;
      const path = parts.slice(pathStart).join(" ");
      const entry: PorcelainEntry = {
        category: categoryFromXY(xy, kind === "2"),
        path,
      };
      if (kind === "2") {
        const orig = fields[i + 1] ?? "";
        entry.origPath = orig;
        i++; // consume origPath field
      }
      entries.push(entry);
    } else if (kind === "u") {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const parts = line.split(" ");
      entries.push({ category: "unmerged", path: parts.slice(10).join(" ") });
    }
    // Branch headers (# ...) only appear with --branch; ignored here.
  }
  return entries;
}

function categoryFromXY(xy: string, isRename: boolean): EntryCategory {
  const x = xy[0] ?? ".";
  const y = xy[1] ?? ".";
  if (isRename) return "renamed";
  if (x === "D" || y === "D") return "deleted";
  if (x === "T" || y === "T") return "typechange";
  const staged = x !== "." && x !== "?";
  const modified = y !== "." && y !== "?";
  if (staged && modified) return "staged+modified";
  if (staged) return "staged";
  return "modified";
}

// ---------------------------------------------------------------------
// .gitignore suggestions
// ---------------------------------------------------------------------

/**
 * Suggest .gitignore lines that would have kept a sensitive untracked
 * file out of the sweep. Family patterns where a family exists, exact
 * path otherwise. Suggestions are advice only; diffsweep never edits
 * .gitignore itself.
 */
export function gitignoreSuggestions(relPath: string): string[] {
  const normalized = relPath.replace(/\\/g, "/");
  const base = normalized.split("/").pop() ?? normalized;
  const dir = normalized.slice(0, normalized.length - base.length);
  if (base === ".env" || base.startsWith(".env.")) {
    return [".env", ".env.*", "!.env.example"];
  }
  if (/\.(pem|key|p12|pfx|keystore|jks|ppk)$/i.test(base)) {
    const ext = base.split(".").pop() ?? "";
    return [`*.${ext.toLowerCase()}`];
  }
  if (/^id_(rsa|ed25519|ecdsa|dsa)/i.test(base)) return ["id_rsa*", "id_ed25519*", "id_ecdsa*", "id_dsa*"];
  if (/\.tfstate/i.test(base)) return ["*.tfstate", "*.tfstate.*"];
  if (/\.tfvars$/i.test(base)) return ["*.tfvars"];
  return [dir + base];
}

// ---------------------------------------------------------------------
// Policy: allowlist with mandatory expiry
// ---------------------------------------------------------------------

export interface PolicyEntry {
  pattern: string;
  reason: string;
  expires: string; // ISO date
}

export interface Policy {
  allow: PolicyEntry[];
}

export function parsePolicy(raw: string): Policy {
  const data = JSON.parse(raw) as unknown;
  if (typeof data !== "object" || data === null) {
    throw new Error("policy must be a JSON object");
  }
  const allow = (data as { allow?: unknown }).allow;
  if (!Array.isArray(allow)) {
    throw new Error('policy must have an "allow" array');
  }
  const entries: PolicyEntry[] = [];
  for (const item of allow) {
    const e = item as Partial<PolicyEntry>;
    if (typeof e.pattern !== "string" || e.pattern.length === 0) {
      throw new Error("every policy entry needs a non-empty pattern");
    }
    if (typeof e.expires !== "string" || Number.isNaN(Date.parse(e.expires))) {
      throw new Error(
        `policy entry "${e.pattern}" needs a valid expires date; permanent allowlists are not accepted`,
      );
    }
    entries.push({
      pattern: e.pattern,
      reason: typeof e.reason === "string" ? e.reason : "",
      expires: e.expires,
    });
  }
  return { allow: entries };
}

/** Minimal glob: * matches within a path segment, ** across segments. */
export function globMatch(pattern: string, value: string): boolean {
  const escaped = pattern
    .split("**")
    .map((chunk) =>
      chunk
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, "[^/]*")
        .replace(/\?/g, "[^/]"),
    )
    .join(".*");
  return new RegExp(`^${escaped}$`).test(value);
}

export interface PolicyOutcome {
  /** pattern that suppresses this path, when an unexpired entry matches */
  suppressedBy: string | null;
  /** patterns that match but have expired */
  expiredMatches: string[];
}

export function applyPolicy(policy: Policy, relPath: string, now: Date): PolicyOutcome {
  let suppressedBy: string | null = null;
  const expiredMatches: string[] = [];
  for (const entry of policy.allow) {
    if (!globMatch(entry.pattern, relPath)) continue;
    if (Date.parse(entry.expires) >= now.getTime()) {
      suppressedBy = entry.pattern;
    } else {
      expiredMatches.push(entry.pattern);
    }
  }
  return { suppressedBy, expiredMatches };
}

// ---------------------------------------------------------------------
// Cap arithmetic
// ---------------------------------------------------------------------

export interface CapAssessment {
  totalBytes: number;
  capBytes: number;
  overCap: boolean;
  /** bytes that would not fit under the cap, 0 when under */
  overflowBytes: number;
  headroomBytes: number;
}

export function assessCap(totalBytes: number, capBytes: number = CAP_BYTES): CapAssessment {
  return {
    totalBytes,
    capBytes,
    overCap: totalBytes > capBytes,
    overflowBytes: Math.max(0, totalBytes - capBytes),
    headroomBytes: Math.max(0, capBytes - totalBytes),
  };
}

// ---------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------

export function verdictFromFindings(findings: Finding[]): Verdict {
  let verdict: Verdict = "CLEAR";
  for (const f of findings) {
    if (f.suppressedBy || f.knownFromBaseline) continue;
    if (f.severity === "exposed") return "EXPOSED";
    if (f.severity === "review") verdict = "REVIEW";
  }
  return verdict;
}

export function exitCodeFor(verdict: Verdict): number {
  return verdict === "EXPOSED" ? 2 : verdict === "REVIEW" ? 1 : 0;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}
