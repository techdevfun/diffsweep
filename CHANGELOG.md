# Changelog

## 0.1.5 - 2027-01-02

- README examples now match the baseline-optional prose: the bare
  check/receipt/SARIF commands come first with no baseline needed,
  the `--baseline` example is labelled optional (only if you
  maintain one like a lockfile), and the GitHub Action example
  annotates the commented-out `baseline:` line as optional, to omit
  for the no-baseline default. The Action input description says
  the same. Documentation only: no behaviour change. Thanks to
  cekuu35 on dev.to for reading the examples, not just the prose.

## 0.1.4 - 2027-01-02

- Baseline guidance is now explicit in the README, `explain` model
  text and playbook: a baseline is optional and the default path
  needs none to maintain, because the diff itself is the receipt and
  the variance check earns its keep at the commit boundary
  (untracked to tracked), not on a timer. Where a baseline does
  exist, treat it like a lockfile: committed, regenerated
  deliberately, reviewed as a diff, because an unreviewed baseline
  is how suppression becomes invisible. No behaviour change:
  severity, verdict, exit code, JSON receipt and SARIF output are
  unchanged, and no session state or silent suppression was added.
  Thanks to cekuu35 on dev.to for the default-path framing.

## 0.1.3 - 2027-01-02

- The verdict summary line now repeats the pre-commit INFO count
  (`INFO (pre-commit): N known tool config file(s) about to enter the
  repo unreviewed`) so the decision-state fact survives a skim of the
  text report, not only a full read of the findings. It stays labelled
  INFO, never error-shaped; suppressed and baseline-known findings are
  not counted, tracked-and-changed is not repeated. Severity, verdict,
  exit code, JSON receipt and SARIF output are unchanged. Thanks to
  cekuu35 on dev.to for the receipt-vs-summary split.

## 0.1.2 - 2027-01-02

- Untracked DS007 findings are now surfaced louder as pre-commit
  warnings: untracked is the decision point before a known tool
  config first enters the repo, the cheap moment to check it for a
  live token. Text report tag becomes `INFO (pre-commit)`, the JSON
  receipt gains `preCommit: true`, and the message names the decision
  point. Tracked-and-changed stays plain INFO. Severity, verdict,
  exit code, SARIF output and .gitignore suggestions are unchanged.
  Thanks to cekuu35 on dev.to for the untracked-vs-tracked axis.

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
