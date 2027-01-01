# Changelog

## 0.1.1 - 2027-01-02

- Split severity for known tool config paths: `.mcp.json` and
  `supabase/config.toml` in the sweep are now named as INFO findings
  (DS007) that never change the verdict or exit code, one notch below
  `.env`, with no .gitignore suggestion. Tracked copies no longer count
  as tracked sensitive names. Escalation stays with content scanners
  that find a live-looking token. Thanks to cekuu35 on dev.to for the
  severity split.
- Receipt counts gain `knownConfigInSweep`; `sensitiveInSweep` now
  counts exposed-level names only. `classifyPath` matches gain a
  `level` field (`"exposed"` or `"info"`).

## 0.1.0 - 2027-01-01

- First release. Pre-egress diff sweep simulation for git working trees:
  modified, staged and untracked-not-ignored files by name and size
  against the 1 MiB payload cap, sensitive filename rules, .gitignore
  suggestions with protecting-rule evidence, opt-out config evidence,
  policy allowlists with mandatory expiry, baseline diffs, JSON receipt
  and SARIF 2.1.0 output.
- CLI (`scan`, `check`, `inventory`, `explain`, `init`, `playbook`,
  `replay`, `mcp`), stdio MCP server (scan/check/explain), composite
  GitHub Action. Zero runtime dependencies, Node >= 20.
- File contents are never read.
