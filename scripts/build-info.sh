#!/bin/sh
# Prints {"sha":"...","builtAt":"..."} for the Docker images (eodgooch/OpenTerminal#164), so a running
# container can say which commit it was built from. Run by both Dockerfiles with the
# repo bind-mounted; needs no git binary.
#
# The SHA comes from $GIT_SHA if set, else from <repo>/.git (HEAD, then the loose ref
# or packed-refs it points at). Anything that doesn't look like a commit SHA, such as a
# missing .git or a worktree whose .git is a pointer file outside the build context,
# falls back to "dev" instead of failing the build.
set -eu

repo="${1:-.}"
sha="${GIT_SHA:-}"

if [ -z "$sha" ] && [ -f "$repo/.git/HEAD" ]; then
  head="$(cat "$repo/.git/HEAD")"
  case "$head" in
    "ref: "*)
      ref="${head#ref: }"
      if [ -f "$repo/.git/$ref" ]; then
        sha="$(cat "$repo/.git/$ref")"
      elif [ -f "$repo/.git/packed-refs" ]; then
        sha="$(grep " $ref\$" "$repo/.git/packed-refs" | cut -d' ' -f1 || true)"
      fi
      ;;
    *) sha="$head" ;;
  esac
fi

if ! printf '%s' "$sha" | grep -Eq '^[0-9a-f]{7,64}$'; then
  sha="dev"
fi

built_at="${BUILD_TIME:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"
# BUILD_TIME is caller-supplied, so keep it to characters that need no JSON escaping.
if ! printf '%s' "$built_at" | grep -Eq '^[0-9A-Za-z:.+-]+$'; then
  built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi

printf '{"sha":"%s","builtAt":"%s"}\n' "$sha" "$built_at"
