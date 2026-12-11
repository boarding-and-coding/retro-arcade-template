#!/usr/bin/env bash
# One-time IAM for the rom-indexer function. Run once per project.
# Usage: ./scripts/setup-indexer.sh my-arcade-dev
set -euo pipefail

PROJECT="${1:?project id}"
BUCKET="gs://${PROJECT}.firebasestorage.app"
PN="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
INDEXER="rom-indexer@${PROJECT}.iam.gserviceaccount.com"
DEPLOYER="github-deployer@${PROJECT}.iam.gserviceaccount.com"
COMPUTE="${PN}-compute@developer.gserviceaccount.com"

bind() { # bind <member> <role>
  gcloud projects add-iam-policy-binding "$PROJECT" \
    --member="$1" --role="$2" --condition=None --quiet >/dev/null
  echo "  $2 -> $1"
}

bind_retry() { # Service agents can take minutes to appear.
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if bind "$1" "$2" 2>/dev/null; then return 0; fi
    echo "  Waiting for $1 ($i/10)..."; sleep 20
  done
  echo "  FAILED: $2 -> $1"; return 1
}

echo "Enabling APIs..."
gcloud services enable --project "$PROJECT" \
  compute.googleapis.com cloudfunctions.googleapis.com run.googleapis.com \
  cloudbuild.googleapis.com eventarc.googleapis.com pubsub.googleapis.com \
  artifactregistry.googleapis.com storage.googleapis.com \
  firebaseextensions.googleapis.com cloudbilling.googleapis.com

echo "Indexer service account..."
gcloud iam service-accounts create rom-indexer --project "$PROJECT" \
  --display-name="ROM indexer function" 2>/dev/null || true
bind "serviceAccount:$INDEXER" roles/datastore.user
bind "serviceAccount:$INDEXER" roles/eventarc.eventReceiver
bind "serviceAccount:$INDEXER" roles/run.invoker
gcloud storage buckets add-iam-policy-binding "$BUCKET" \
  --member="serviceAccount:$INDEXER" --role=roles/storage.objectViewer >/dev/null
echo "  roles/storage.objectViewer (bucket) -> $INDEXER"

echo "Google service agents..."
# Agents are created lazily. Force creation, then retry until they exist.
for SVC in pubsub.googleapis.com eventarc.googleapis.com storage.googleapis.com; do
  gcloud beta services identity create --service="$SVC" --project "$PROJECT" >/dev/null 2>&1 || true
done
GCS_AGENT="$(gcloud storage service-agent --project "$PROJECT")"
bind_retry "serviceAccount:$GCS_AGENT" roles/pubsub.publisher
bind_retry "serviceAccount:service-${PN}@gcp-sa-pubsub.iam.gserviceaccount.com" roles/iam.serviceAccountTokenCreator
# Eventarc validates the trigger bucket with storage.buckets.get.
EVENTARC_AGENT="service-${PN}@gcp-sa-eventarc.iam.gserviceaccount.com"
for i in 1 2 3 4 5 6 7 8 9 10; do
  if gcloud storage buckets add-iam-policy-binding "$BUCKET" \
    --member="serviceAccount:$EVENTARC_AGENT" --role=roles/storage.legacyBucketReader >/dev/null 2>&1; then
    echo "  roles/storage.legacyBucketReader (bucket) -> $EVENTARC_AGENT"; break
  fi
  [ "$i" = 10 ] && { echo "  FAILED: legacyBucketReader -> $EVENTARC_AGENT"; exit 1; }
  echo "  Waiting for $EVENTARC_AGENT ($i/10)..."; sleep 20
done
# Function builds run as the compute default SA. Org defaults give it no roles.
bind_retry "serviceAccount:$COMPUTE" roles/cloudbuild.builds.builder
# Firebase CLI pre-deploy check requires these on the compute SA too.
bind_retry "serviceAccount:$COMPUTE" roles/run.invoker
bind_retry "serviceAccount:$COMPUTE" roles/eventarc.eventReceiver

echo "Deployer extras for functions..."
bind "serviceAccount:$DEPLOYER" roles/firebaseextensions.viewer
bind "serviceAccount:$DEPLOYER" roles/cloudfunctions.developer
bind "serviceAccount:$DEPLOYER" roles/artifactregistry.reader
bind "serviceAccount:$DEPLOYER" roles/browser
gcloud storage buckets add-iam-policy-binding "$BUCKET" \
  --member="serviceAccount:$DEPLOYER" --role=roles/storage.legacyBucketReader >/dev/null
echo "  roles/storage.legacyBucketReader (bucket) -> $DEPLOYER"
for SA in "$INDEXER" "$COMPUTE" "${PROJECT}@appspot.gserviceaccount.com"; do
  gcloud iam service-accounts add-iam-policy-binding "$SA" --project "$PROJECT" \
    --member="serviceAccount:$DEPLOYER" --role=roles/iam.serviceAccountUser >/dev/null
  echo "  roles/iam.serviceAccountUser on $SA -> $DEPLOYER"
done

echo "Done. Wait 2 minutes for IAM to propagate."
