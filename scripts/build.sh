#!/usr/bin/env bash
# Input: worker/index.js, public hosting template, ordered drizzle migrations.
# Output: deterministic generated dist/ directory (no production credentials).
# Any failed command stops the build immediately.
set -euo pipefail

# Resolve paths from the script, so the output belongs to this checkout only.
project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dist_root="$project_root/dist"

# Replace generated output, never the checked-in source.
rm -rf "$dist_root"
mkdir -p "$dist_root/server" "$dist_root/.openai"
# Package the standalone Worker, manifest and SQL migration files.
"$project_root/node_modules/.bin/esbuild" "$project_root/worker/index.js" --bundle --format=esm --platform=browser --target=es2022 --outfile="$dist_root/server/index.js"
cp "$project_root/.openai/hosting.json" "$dist_root/.openai/hosting.json"
cp -r "$project_root/drizzle" "$dist_root/drizzle"

echo "Built $dist_root"
