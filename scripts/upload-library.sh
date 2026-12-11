#!/usr/bin/env bash
# Uploads an R36-style library: playable system folders -> roms/<folder>, bios/ -> bios/.
# Dry run by default (prints what would upload); pass --go to upload.
# One copy per game: functions/stage-library.js picks the best copy of each title (USA first,
# newest revision, English only), skipping titles the bucket already has. metadata/copies.txt
# adjusts the picks. Never deletes from the bucket (functions/dedupe.js does that).
# Works with macOS's bash 3.2. Needs gcloud (logged in) and node.
#
# Usage: ./scripts/upload-library.sh <project-id> [--go] [--only REGEX] [--all-copies] [--show-skipped] [folder ...]
#   LIBRARY=/path/to/library overrides the default ~/retro-library.
#   --only        uploads just games whose path matches REGEX (case-insensitive). Their art and
#                 every gamelist.xml come along.
#   --all-copies  skips the one-copy-per-game picking.
#   --show-skipped lists the copies that were skipped and why.
#   Folder args limit the run, e.g. `... my-arcade-dev --go --only 'pokemon|naruto' gba gbah`.
set -euo pipefail

PROJECT="${1:?Usage: upload-library.sh <project-id> [--go] [--only REGEX] [--all-copies] [--show-skipped] [folder ...]}"; shift
GO=0; STAGE_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --go) GO=1; shift ;;
    --only) STAGE_ARGS+=(--only "${2:?--only needs a regex}"); shift 2 ;;
    --all-copies|--show-skipped) STAGE_ARGS+=("$1"); shift ;;
    *) break ;;
  esac
done
FOLDERS=("$@")
ONLY=" $(echo "$*" | tr '[:upper:]' '[:lower:]') "

SRC="${LIBRARY:-$HOME/retro-library}"
BUCKET="gs://${PROJECT}.firebasestorage.app"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
[ -d "$SRC" ] || { echo "No library at $SRC (set LIBRARY=...)"; exit 1; }

# macOS/Windows junk, videos, manuals, and handheld saves (SRAM import is a separate job).
# Also passed to gcloud --exclude, which splits on commas, so this regex must not contain any.
export JUNK='(^|.*/)(\._[^/]*|\.DS_Store|Thumbs\.db)$|(^|.*/)(videos|manuals)/.*|.*\.(mp4|mkv|avi|srm|sav|auto|rtc|state[0-9]*)$'

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Reading what $BUCKET already has..."
gcloud storage ls -r "$BUCKET/roms/**" > "$TMP/bucket.txt" 2>/dev/null || true
echo

node "$REPO/functions/stage-library.js" --src "$SRC" --stage "$TMP/stage" --bucket-list "$TMP/bucket.txt" \
  ${STAGE_ARGS[@]+"${STAGE_ARGS[@]}"} ${FOLDERS[@]+"${FOLDERS[@]}"}

# BIOS files aren't games, so they upload whole (only junk is filtered).
BIOS=""
for dir in "$SRC"/*/; do
  name="$(basename "$dir")"
  [ "$(echo "$name" | tr '[:upper:]' '[:lower:]')" = "bios" ] || continue
  [ "$ONLY" = "  " ] || case "$ONLY" in *" bios "*) ;; *) continue ;; esac
  [ -n "$(find "$dir" -type f ! -name '.*' -print -quit)" ] && BIOS="$dir"
done
[ -z "$BIOS" ] || echo "bios: synced whole -> bios"

if [ "$GO" = 1 ]; then
  echo
  if [ -d "$TMP/stage" ]; then
    for dir in "$TMP/stage"/*/; do
      [ -d "$dir" ] || continue
      gcloud storage rsync -r --no-ignore-symlinks --exclude="$JUNK" "$dir" "$BUCKET/roms/$(basename "$dir")"
    done
  fi
  [ -z "$BIOS" ] || gcloud storage rsync -r --no-ignore-symlinks --exclude="$JUNK" "$BIOS" "$BUCKET/bios"
  echo; echo "Done. The indexer picks up new ROMs on its own. Then refresh descriptions/art:"
  echo "  node functions/import-gamelists.js $PROJECT --fetch-art"
else
  echo; echo "Dry run. Re-run with --go to upload."
fi
