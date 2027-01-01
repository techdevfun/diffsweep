# Changelog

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
