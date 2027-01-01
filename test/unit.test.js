import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAP_BYTES,
  applyPolicy,
  assessCap,
  classifyPath,
  exitCodeFor,
  gitignoreSuggestions,
  globMatch,
  parsePolicy,
  parsePorcelainV2,
  verdictFromFindings,
} from "../dist/core.js";
import { parseAnalyticsSwitch } from "../dist/scan.js";

// --- sensitive filename classifier ---

test("classifier flags .env and .env.local", () => {
  assert.equal(classifyPath(".env").rule, "env-file");
  assert.equal(classifyPath(".env.local").rule, "env-file");
  assert.equal(classifyPath("apps/web/.env.production").rule, "env-file");
});

test("classifier spares env examples and templates", () => {
  assert.equal(classifyPath(".env.example"), null);
  assert.equal(classifyPath(".env.sample"), null);
  assert.equal(classifyPath("secrets.template"), null);
});

test("classifier flags private key filenames, spares public keys", () => {
  assert.equal(classifyPath("certs/server.pem").rule, "private-key");
  assert.equal(classifyPath("id_rsa").rule, "private-key");
  assert.equal(classifyPath("id_ed25519").rule, "private-key");
  assert.equal(classifyPath("id_rsa.pub"), null);
  assert.equal(classifyPath("keystore.jks").rule, "private-key");
});

test("classifier flags credentials and registry auth files", () => {
  assert.equal(classifyPath("credentials.json").rule, "credentials-file");
  assert.equal(classifyPath(".netrc").rule, "credentials-file");
  assert.equal(classifyPath(".npmrc").rule, "package-registry-auth");
  assert.equal(classifyPath(".pypirc").rule, "package-registry-auth");
});

test("classifier flags cloud credential paths and ssh dir", () => {
  assert.equal(classifyPath(".aws/credentials").rule, "cloud-credentials");
  assert.equal(classifyPath("deploy/kubeconfig").rule, "cloud-credentials");
  assert.equal(classifyPath("service-account-prod.json").rule, "cloud-credentials");
  assert.equal(classifyPath(".ssh/config").rule, "ssh-dir");
});

test("classifier flags terraform state and secret-named files", () => {
  assert.equal(classifyPath("infra/terraform.tfstate").rule, "terraform-state");
  assert.equal(classifyPath("prod.tfvars").rule, "terraform-state");
  assert.equal(classifyPath("app-secrets.yaml").rule, "secret-named");
  assert.equal(classifyPath("api_token.txt").rule, "secret-named");
});

test("classifier names known tool config paths at info level", () => {
  assert.equal(classifyPath(".mcp.json").rule, "known-tool-config");
  assert.equal(classifyPath(".mcp.json").level, "info");
  assert.equal(classifyPath("supabase/config.toml").rule, "known-tool-config");
  assert.equal(classifyPath("apps/web/supabase/config.toml").level, "info");
  assert.equal(classifyPath(".env").level, "exposed");
  assert.equal(classifyPath("config.toml"), null);
  assert.equal(classifyPath("other/config.toml"), null);
  assert.equal(classifyPath(".mcp.json.example"), null);
});

test("classifier leaves ordinary source files alone", () => {
  assert.equal(classifyPath("src/index.ts"), null);
  assert.equal(classifyPath("README.md"), null);
  assert.equal(classifyPath("environment.ts"), null);
  assert.equal(classifyPath("keyboard.js"), null);
});

// --- porcelain v2 parser ---

test("parser reads untracked, modified and staged entries", () => {
  const raw =
    "? .env.local\0" +
    "1 .M N... 100644 100644 100644 abc abc src/app.js\0" +
    "1 M. N... 100644 100644 100644 abc abc src/staged.js\0" +
    "1 MM N... 100644 100644 100644 abc abc src/both.js\0";
  const entries = parsePorcelainV2(raw);
  assert.deepEqual(
    entries.map((e) => [e.category, e.path]),
    [
      ["untracked", ".env.local"],
      ["modified", "src/app.js"],
      ["staged", "src/staged.js"],
      ["staged+modified", "src/both.js"],
    ],
  );
});

test("parser handles paths with spaces and unicode", () => {
  const raw = "? my notes (final).txt\0? caf\u00e9-menu.md\0";
  const entries = parsePorcelainV2(raw);
  assert.equal(entries[0].path, "my notes (final).txt");
  assert.equal(entries[1].path, "caf\u00e9-menu.md");
});

test("parser reads rename with origPath field", () => {
  const raw =
    "2 R. N... 100644 100644 100644 abc abc R100 new name.js\0old name.js\0" +
    "? after.txt\0";
  const entries = parsePorcelainV2(raw);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].category, "renamed");
  assert.equal(entries[0].path, "new name.js");
  assert.equal(entries[0].origPath, "old name.js");
  assert.equal(entries[1].path, "after.txt");
});

test("parser reads deleted, typechange and unmerged", () => {
  const raw =
    "1 .D N... 100644 100644 000000 abc abc gone.js\0" +
    "1 .T N... 100644 100644 120000 abc abc link.js\0" +
    "u UU N... 100644 100644 100644 100644 a b c conflict.js\0";
  const entries = parsePorcelainV2(raw);
  assert.deepEqual(
    entries.map((e) => e.category),
    ["deleted", "typechange", "unmerged"],
  );
});

test("parser ignores branch headers and empty output", () => {
  assert.deepEqual(parsePorcelainV2(""), []);
  assert.deepEqual(parsePorcelainV2("# branch.head main\0"), []);
});

// --- cap arithmetic ---

test("cap boundary: exactly 1 MiB fits, one byte over does not", () => {
  assert.equal(CAP_BYTES, 1048576);
  assert.equal(assessCap(CAP_BYTES).overCap, false);
  assert.equal(assessCap(CAP_BYTES + 1).overCap, true);
  assert.equal(assessCap(CAP_BYTES + 1).overflowBytes, 1);
  assert.equal(assessCap(0).headroomBytes, CAP_BYTES);
});

// --- gitignore suggestions ---

test("suggestions cover the env family with example exception", () => {
  assert.deepEqual(gitignoreSuggestions(".env.local"), [".env", ".env.*", "!.env.example"]);
  assert.deepEqual(gitignoreSuggestions("apps/web/.env"), [".env", ".env.*", "!.env.example"]);
});

test("suggestions use extension families for keys and state", () => {
  assert.deepEqual(gitignoreSuggestions("certs/server.PEM"), ["*.pem"]);
  assert.deepEqual(gitignoreSuggestions("infra/terraform.tfstate"), ["*.tfstate", "*.tfstate.*"]);
  assert.deepEqual(gitignoreSuggestions("config/credentials.json"), ["config/credentials.json"]);
});

// --- policy ---

test("policy requires an expiry date on every entry", () => {
  assert.throws(
    () => parsePolicy(JSON.stringify({ allow: [{ pattern: "x.pem" }] })),
    /expires/,
  );
  assert.throws(() => parsePolicy("{}"), /allow/);
});

test("unexpired policy entry suppresses, expired one does not", () => {
  const policy = parsePolicy(
    JSON.stringify({
      allow: [
        { pattern: "fixtures/*.pem", reason: "synthetic", expires: "2027-06-30" },
        { pattern: "old/*.key", reason: "stale", expires: "2026-01-01" },
      ],
    }),
  );
  const now = new Date("2027-01-01T00:00:00Z");
  assert.equal(applyPolicy(policy, "fixtures/a.pem", now).suppressedBy, "fixtures/*.pem");
  const expired = applyPolicy(policy, "old/a.key", now);
  assert.equal(expired.suppressedBy, null);
  assert.deepEqual(expired.expiredMatches, ["old/*.key"]);
});

test("glob: * stays in segment, ** crosses segments", () => {
  assert.equal(globMatch("fixtures/*.pem", "fixtures/a.pem"), true);
  assert.equal(globMatch("fixtures/*.pem", "fixtures/deep/a.pem"), false);
  assert.equal(globMatch("fixtures/**", "fixtures/deep/a.pem"), true);
  assert.equal(globMatch("**/.env.*", "apps/web/.env.local"), true);
});

// --- opt-out config parsing ---

test("analytics switch parser reads only the [analytics] section", () => {
  assert.equal(parseAnalyticsSwitch("[analytics]\nenabled = false\n"), "disabled");
  assert.equal(parseAnalyticsSwitch("[analytics]\nenabled = true\n"), "enabled");
  assert.equal(parseAnalyticsSwitch("[other]\nenabled = false\n"), "missing-section");
  assert.equal(parseAnalyticsSwitch(""), "missing-section");
  assert.equal(
    parseAnalyticsSwitch("# comment\n[analytics] # trailing\nenabled=false # off\n"),
    "disabled",
  );
});

// --- verdict assembly ---

test("verdict: exposed beats review, suppressed and known do not count", () => {
  const f = (severity, extra = {}) => ({ id: "X", severity, path: null, message: "", ...extra });
  assert.equal(verdictFromFindings([]), "CLEAR");
  assert.equal(verdictFromFindings([f("review")]), "REVIEW");
  assert.equal(verdictFromFindings([f("review"), f("exposed")]), "EXPOSED");
  assert.equal(verdictFromFindings([f("exposed", { suppressedBy: "p" })]), "CLEAR");
  assert.equal(verdictFromFindings([f("exposed", { knownFromBaseline: true })]), "CLEAR");
  assert.equal(verdictFromFindings([f("info")]), "CLEAR");
  assert.equal(exitCodeFor("EXPOSED"), 2);
  assert.equal(exitCodeFor("REVIEW"), 1);
  assert.equal(exitCodeFor("CLEAR"), 0);
});

test("secret-named spares code files that talk about secrets", () => {
  assert.equal(classifyPath("src/tokens.ts"), null);
  assert.equal(classifyPath("src/secrets.js"), null);
  assert.equal(classifyPath("config/secrets.yaml").rule, "secret-named");
  assert.equal(classifyPath("dev-auth-secret").rule, "secret-named");
});
