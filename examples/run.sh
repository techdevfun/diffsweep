#!/usr/bin/env bash
# Runnable examples. Each template is copied into a temp git repo so
# the example itself never carries a live .env file or a nested .git.
#   examples/exposed -> EXPOSED (untracked .env.local, no ignore line)
#   examples/clean   -> CLEAR   (only .env.example, opt-out evidence)
set -u
here="$(cd "$(dirname "$0")" && pwd)"
cli="${DIFFSWEEP_CLI:-$here/../dist/cli.js}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

setup_repo() {
  git -C "$1" init -q -b main
  git -C "$1" config user.email "examples@example.invalid"
  git -C "$1" config user.name "diffsweep examples"
  git -C "$1" config commit.gpgsign false
}

# --- exposed ---
mkdir -p "$work/exposed"
cp "$here/exposed/app.js" "$here/exposed/.gitignore" "$work/exposed/"
setup_repo "$work/exposed"
git -C "$work/exposed" add -A
git -C "$work/exposed" commit -q -m init
cp "$here/exposed/env.local.txt" "$work/exposed/.env.local"
echo "console.log('edited, uncommitted');" >> "$work/exposed/app.js"
node "$cli" check "$work/exposed" --skip-optout
code=$?
echo "examples/exposed verdict: EXPOSED (exit $code)"
[ "$code" -eq 2 ] || { echo "unexpected exit for exposed example"; exit 1; }

# --- clean ---
mkdir -p "$work/clean"
cp "$here/clean/README.md" "$here/clean/.env.example" "$work/clean/"
setup_repo "$work/clean"
git -C "$work/clean" add -A
git -C "$work/clean" commit -q -m init
node "$cli" check "$work/clean" --home "$here/clean/home"
code=$?
echo "examples/clean verdict: CLEAR (exit $code)"
[ "$code" -eq 0 ] || { echo "unexpected exit for clean example"; exit 1; }

echo "examples OK"
