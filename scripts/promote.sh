#!/usr/bin/env bash
# Promote what's been checked on the TEST site (dev branch) to the LIVE site (main).
# Only a fast-forward: main becomes exactly what was tested on dev — nothing else sneaks in.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
git fetch -q origin
dev=$(git rev-parse origin/dev); main=$(git rev-parse origin/main)
if [ "$dev" = "$main" ]; then echo "Live already matches the test site — nothing to promote."; exit 0; fi
if ! git merge-base --is-ancestor origin/main origin/dev; then
  echo "✗ main has changes that aren't on dev. Merge main into dev, test it on staging, then promote."; exit 1; fi
echo "Promoting to LIVE:"; git log --oneline origin/main..origin/dev | sed 's/^/  /'
git push origin origin/dev:main
echo "✓ Pushed. Railway is deploying the live site — run: cd frontend && npm run postflight"
