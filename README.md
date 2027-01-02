# diffsweep

**Your AI desktop client may sweep your whole working tree into a diff payload, including untracked files .gitignore does not cover. diffsweep simulates that sweep before anything leaves the machine: what would go, how big it is against the 1 MiB cap, and which filenames should never travel.**

In December 2026, a desktop AI client was reported uploading up to 1 MiB of plaintext local Git diff per turn, including uncommitted edits and untracked files such as `.env.local`, even with training and analytics opt-outs set. The vendor confirmed the bug and disabled the feature. The lesson outlives the incident: a toggle is a claim, and the sweep set is evidence. diffsweep computes that evidence from real git state, by filename and size only. It never reads the contents of any file in your tree.

![diffsweep demo](demo/diffsweep-demo.gif)

## What it checks

- **Sweep set**: tracked files with staged or unstaged changes plus untracked files not covered by `.gitignore` (`git status --porcelain=v2 --untracked-files=all`), each with its size. Symlinks are inventoried by link size, never followed. Deleted paths carry no content and are excluded from the sweep.
- **Sensitive filenames** in the sweep: `.env*`, private keys (`*.pem`, `id_rsa*`, ...), `credentials*`, `.npmrc`, `.aws/credentials`, anything under `.ssh/`, `*.tfstate`, and more. Example/sample/template variants are treated as shareable. Run `diffsweep explain names` for the full rule list.
- **Known tool config paths** (`.mcp.json`, `supabase/config.toml`) get split severity: they exist to be committed and are usually clean, so a name match is an INFO finding (DS007) that never changes the verdict or exit code, one notch below `.env`. A content scanner escalates only when it finds a live-looking token; diffsweep never reads contents. Untracked is the decision point before the file first enters the repo, so an untracked DS007 is surfaced louder as a pre-commit warning (`INFO (pre-commit)` in text, `preCommit: true` in JSON) and its count is repeated on the verdict summary line so it survives a skim, still labelled INFO; tracked-and-changed stays plain INFO and is not repeated.
- **Payload cap**: total sweep bytes against 1,048,576 (1 MiB). Over the cap is a REVIEW: which files fit is decided by the client, not by you.
- **.gitignore gaps**: suggested lines for every sensitive untracked file, and for ignored sensitive files, the exact rule that protects them (`git check-ignore`). Suggestions are advice; diffsweep never edits your `.gitignore`.
- **Opt-out evidence**: whether `[analytics] enabled = false` is actually present in `~/.codex/config.toml`, plus which known telemetry environment variable names are set. Names and states only, never values.
- **Tracked sensitive names**: a committed `credentials.json` enters the sweep whenever it changes, so it is flagged for review even when unmodified.

## Verdicts and exit codes

| Verdict | Exit | Meaning |
|---|---|---|
| `EXPOSED` | 2 | A sensitive filename is in the sweep set |
| `REVIEW` | 1 | Over the 1 MiB cap, opt-out evidence missing or enabled, expired policy entry, truncated inventory, or a tracked sensitive name |
| `CLEAR` | 0 | None of the above |
| input error | 3 | Not a git repo, bad flag, unreadable policy or baseline |

## Install from source

diffsweep is not published to npm yet. Build it from this repo (Node >= 20, git on PATH):

```bash
git clone https://github.com/techdevfun/diffsweep.git
cd diffsweep
npm ci --ignore-scripts
npm run build
node dist/cli.js check /path/to/your/repo
```

Zero runtime dependencies. The only dev dependencies are TypeScript and Node type definitions.

## Usage

```bash
# Gate a repo before opening it in an AI desktop client
node dist/cli.js check ~/work/my-repo

# Full inventory table (name and size only)
node dist/cli.js inventory ~/work/my-repo

# Machine-readable receipt and SARIF for code scanning (no baseline needed)
node dist/cli.js check . --json --out receipt.json
node dist/cli.js check . --sarif > diffsweep.sarif

# Optional, only if you maintain a baseline like a lockfile:
node dist/cli.js check . --baseline receipt.json   # optional; only new findings fail

# Policy allowlist (expiry is mandatory; expired entries stop suppressing)
node dist/cli.js init          # writes diffsweep.policy.json sample
node dist/cli.js check . --policy diffsweep.policy.json

# Learn the model, or rehearse the incident
node dist/cli.js explain            # model | names | optout | limits
node dist/cli.js replay             # synthetic repos: EXPOSED -> protected -> CLEAR
node dist/cli.js playbook           # first-hour steps after an EXPOSED verdict
```

A baseline is optional. The default path needs no baseline to maintain: the diff itself is the receipt, and the variance check earns its keep at the commit boundary (untracked to tracked), not on a timer. Where a baseline does exist, treat it like a lockfile - committed, regenerated deliberately, reviewed as a diff - because an unreviewed baseline is how suppression becomes invisible.

In CI there is no desktop client, so add `--skip-optout` there; the Action below does that by default.

## GitHub Action

```yaml
- uses: actions/checkout@v4
- uses: techdevfun/diffsweep@v0.1.1
  with:
    path: .
    fail-on: review   # review (default) | exposed | never
    # policy: diffsweep.policy.json
    # baseline: diffsweep-baseline.json   # optional; omit for the no-baseline default
```

Outputs: `verdict` and `findings`. Note that a fresh CI checkout has no untracked files, so in CI the Action mostly gates tracked sensitive names and sweep size; the untracked-file check earns its keep on developer machines and self-hosted runners with dirty trees. That asymmetry is stated here rather than hidden.

## MCP server

```bash
node dist/cli.js mcp   # stdio JSON-RPC
```

Tools: `scan` (full receipt), `check` (verdict, cap, findings), `explain` (model, names, optout, limits). Read-only.

## Examples

```bash
bash examples/run.sh
```

Builds two temp repos from templates: `examples/exposed` (untracked `.env.local`, no ignore line) verdict EXPOSED, and `examples/clean` (only `.env.example`, opt-out evidence present) verdict CLEAR.

## Where rivals beat us

- **gitleaks and trufflehog read contents; we do not.** If a secret sits inside `notes.txt`, diffsweep sees an innocent name and they see the key. They also scan history, verify live credentials (trufflehog), and cover hundreds of secret types. Run one of them alongside; diffsweep answers the earlier question of what would leave the machine at all, including files no scanner would flag.
- **git-secrets and pre-commit hooks stop commits; we stop nothing.** diffsweep is a simulation and a gate, not a blocker inside git. It cannot prevent a client from sending; it tells you what the client would take.
- **A packet capture is proof; we are a model.** The sweep set is reconstructed from git state and the reported 1 MiB behaviour of one client. File size is an upper-bound proxy for diff payload: a one-line edit to a 900 KiB file sweeps a small diff. If you need byte-level certainty about a specific client build, capture its traffic.
- **Vendor opt-outs, when they work, are the real control.** diffsweep only checks that the switch exists on disk. It cannot see server-side retention, training use, or a second pipeline that ignores the switch, which is exactly how the December 2026 incident happened.

## Limits

One repo and one working tree per run; submodules and nested checkouts need their own run. Filename rules are heuristics: a match is not proof of a live secret, and no match is not proof of safety. The inventory caps at 5,000 entries by default (`--max-entries`), and truncation is reported as a REVIEW finding rather than silently passing. `diffsweep explain limits` has the full list.

## Development

```bash
npm test            # build + unit, e2e and live-smoke tests (explicit file list)
npm run preflight   # public-content gate: ASCII only, no internal names, no secret shapes
```

## License

MIT. See [LICENSE](LICENSE).
