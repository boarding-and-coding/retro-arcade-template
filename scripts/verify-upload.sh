#!/usr/bin/env bash
# Confirms local staging folder matches the bucket.
# Usage: ./scripts/verify-upload.sh my-arcade-dev
set -euo pipefail

PROJECT="${1:?Usage: verify-upload.sh <project-id>}"
BUCKET="gs://${PROJECT}.firebasestorage.app"
STAGING="${STAGING:-$HOME/retro-staging}"

echo "Local files:  $(find "$STAGING" -type f ! -name '.DS_Store' | wc -l | tr -d ' ')"
echo "Bucket files: $(gcloud storage ls -r "$BUCKET/roms/**" | grep -v '/$' | wc -l | tr -d ' ')"
echo
echo "Bucket size by system:"
gcloud storage du -s -r "$BUCKET/roms/*" 2>/dev/null || gcloud storage du "$BUCKET/roms" --summarize
echo
echo "Missing or changed files (empty = complete):"
gcloud storage rsync -r --dry-run --exclude='.*\.DS_Store$' "$STAGING" "$BUCKET/roms"
