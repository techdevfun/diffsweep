#!/usr/bin/env bash
# Capture the demo transcript from real CLI output. Temp paths are
# normalised so the transcript is stable; nothing else is edited.
set -eu
cd "$(dirname "$0")/.."
{
  echo '$ node dist/cli.js replay'
  node dist/cli.js replay
} | sed -E 's#/tmp/diffsweep-replay-[A-Za-z0-9]+#/tmp/replay#g' > demo/transcript.txt
echo "wrote demo/transcript.txt ($(wc -l < demo/transcript.txt) lines)"
