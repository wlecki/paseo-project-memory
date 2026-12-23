#!/usr/bin/env sh
# Typechecks and tests the plugin against one or more versions of @getpaseo/plugin, each in its own
# scratch copy. The working folder and its node_modules are not touched.
#
#   sh scripts/check-sdk.sh                  the pinned (minimum) SDK, then the latest stable one
#   sh scripts/check-sdk.sh 0.22.3           one version
#   sh scripts/check-sdk.sh pinned 0.22.3    several
#
# "pinned" is the version in package.json, the oldest Paseo the plugin supports. Needs git, npm,
# bun and network access. Set KEEP=1 to keep the scratch copies.
set -u
root="$(cd "$(dirname "$0")/.." && pwd)"
[ "$#" -gt 0 ] || set -- pinned latest
scratch="$(mktemp -d "${TMPDIR:-/tmp}/project-memory-sdk.XXXXXX")" || exit 1
cleanup() {
  if [ "${KEEP:-}" = 1 ]; then echo "Scratch copies kept in $scratch"; else rm -rf "$scratch"; fi
}
trap cleanup EXIT

status=0
summary=""
count=0
for version in "$@"; do
  count=$((count + 1))
  # A fresh subshell per version, so one failing step skips the rest of that version only.
  (
    set -e
    # Named by its place in the list: the argument is never part of a path.
    copy="$scratch/$count"
    mkdir -p "$copy"
    cd "$root"
    # Tracked files and new ones that aren't ignored, so a suite that isn't committed yet runs too.
    git ls-files -co --exclude-standard -z >"$scratch/$count.files"
    # A file deleted from the working folder is still listed, so those are skipped.
    xargs -0 sh -c '
      for file in "$@"; do
        [ -e "$file" ] || continue
        mkdir -p "$0/$(dirname "$file")" && cp "$file" "$0/$file" || exit 1
      done' "$copy" <"$scratch/$count.files"
    cd "$copy"
    if [ "$version" = pinned ]; then
      wanted="$(node -p 'require("./package.json").devDependencies["@getpaseo/plugin"]')"
      npm ci --no-audit --no-fund --ignore-scripts >/dev/null
    else
      # A tag like "latest" is looked up first. With the tag itself, npm can keep the version that
      # the lockfile already has, and the check would test the pinned SDK twice.
      wanted="$(npm view "@getpaseo/plugin@$version" version --json | node -p '[].concat(JSON.parse(require("fs").readFileSync(0, "utf8"))).pop()')"
      npm pkg set "devDependencies.@getpaseo/plugin=$wanted"
      npm install --no-audit --no-fund --ignore-scripts >/dev/null
    fi
    installed="$(node -p 'require("./node_modules/@getpaseo/plugin/package.json").version')"
    echo "== @getpaseo/plugin $installed ($version)"
    echo "$installed" >"$scratch/$count.version"
    if [ "$installed" != "$wanted" ]; then
      echo "Wanted $wanted, but $installed is installed." >&2
      exit 1
    fi
    npm run --silent typecheck
    npm test --silent
  )
  if [ "$?" -eq 0 ]; then result=ok; else result=FAILED; status=1; fi
  summary="$summary
  $version ($(cat "$scratch/$count.version" 2>/dev/null || echo "not installed")): $result"
done
echo "SDK check:$summary"
exit "$status"
