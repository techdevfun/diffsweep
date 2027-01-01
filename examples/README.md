# Examples

Run both from the repo root after `npm run build`:

```bash
bash examples/run.sh
```

- `exposed/` - template for a repo whose .gitignore has no env line.
  The script copies it to a temp git repo, commits the baseline, then
  adds `.env.local` (from `env.local.txt`, so this repo never carries a
  live env file) and an uncommitted edit. Expected verdict: EXPOSED,
  exit 2, with suggested .gitignore lines.
- `clean/` - template with only `.env.example` committed and opt-out
  evidence in `clean/home/.codex/config.toml`. Expected verdict: CLEAR,
  exit 0.

The script exits non-zero if either verdict differs, so it doubles as a
smoke test in CI.
