#!/bin/bash
set -euo pipefail

if [ -z "${GITHUB_STEP_SUMMARY:-}" ]; then
    GITHUB_STEP_SUMMARY="/dev/stdout"
fi

current=$(git rev-parse --abbrev-ref HEAD)
version=$(node -e "import fs from 'fs'; console.log(JSON.parse(fs.readFileSync('./package.json','utf8')).version);")
dist="plugins/v$version"

echo "Publishing plugins: $current -> $dist (v$version)"

rm -rf .js .dist total.svg

echo "Compiling TypeScript..."
npx tsc --project tsconfig.production.json

echo "Building plugin manifest..."
BRANCH="$dist" npm run build:manifest 2>> "$GITHUB_STEP_SUMMARY"

if [ ! -d ".dist" ] || [ -z "$(ls -A .dist)" ]; then
    echo "❌ ERROR: Manifest generation failed - .dist is missing or empty"
    exit 1
fi

# Copy plugins to legacy path (.js/src/plugins) for LNReader app compatibility
echo "Copying .js/plugins -> .js/src/plugins"
mkdir -p .js/src
cp -r .js/plugins .js/src/plugins

# Stage built artifacts outside git branch switch
tmpdir=$(mktemp -d)
trap 'rm -rf "$tmpdir"' EXIT
cp -r public .dist .js total.svg "$tmpdir/"

if git show-ref --quiet "refs/heads/$dist"; then
    git branch -D "$dist"
fi

git checkout --orphan "$dist"
git rm -rf . >/dev/null 2>&1 || true

cp -r "$tmpdir/public" "$tmpdir/.dist" "$tmpdir/.js" "$tmpdir/total.svg" .
git add -f public/static .dist .js/src/plugins total.svg
git commit -m "chore: Publish Plugins"
git push -f origin "$dist"

if [ "$current" != "HEAD" ] && [ -n "$current" ]; then
    git checkout -f "$current"
fi
rm -rf .js .dist total.svg
echo "✅ Published to $dist"
