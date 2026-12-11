#!/usr/bin/env bash
# Keyless GitHub Actions -> GCP auth. Run once per project.
# Usage: ./scripts/setup-wif.sh <project-id> <github-owner/repo> <branch>
#   ./scripts/setup-wif.sh my-arcade-dev  your-user/retro-arcade-template develop
#   ./scripts/setup-wif.sh my-arcade-prod your-user/retro-arcade-template main
set -euo pipefail

PROJECT="${1:?project id}"
REPO="${2:?owner/repo}"
BRANCH="${3:?branch}"
SA="github-deployer@${PROJECT}.iam.gserviceaccount.com"
PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"

gcloud config set project "$PROJECT"

gcloud services enable \
  iamcredentials.googleapis.com sts.googleapis.com \
  firebase.googleapis.com firebasehosting.googleapis.com \
  firebaserules.googleapis.com firestore.googleapis.com \
  firebasestorage.googleapis.com

# Deployer service account. No keys created.
gcloud iam service-accounts create github-deployer \
  --display-name="GitHub Actions deployer" || true

for ROLE in \
  roles/firebasehosting.admin \
  roles/firebaserules.admin \
  roles/datastore.indexAdmin \
  roles/firebasestorage.viewer \
  roles/serviceusage.serviceUsageConsumer; do
  gcloud projects add-iam-policy-binding "$PROJECT" \
    --member="serviceAccount:${SA}" --role="$ROLE" --condition=None --quiet >/dev/null
done

# Pool + provider. Only this repo AND this branch can authenticate.
gcloud iam workload-identity-pools create github \
  --location=global --display-name="GitHub" || true

gcloud iam workload-identity-pools providers create-oidc github \
  --location=global --workload-identity-pool=github \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository,attribute.ref=assertion.ref" \
  --attribute-condition="assertion.repository=='${REPO}' && assertion.ref=='refs/heads/${BRANCH}'" || true

gcloud iam service-accounts add-iam-policy-binding "$SA" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github/attribute.repository/${REPO}"

echo
echo "Set these GitHub environment variables:"
echo "  WIF_PROVIDER     = projects/${PROJECT_NUMBER}/locations/global/workloadIdentityPools/github/providers/github"
echo "  DEPLOY_SA        = ${SA}"
echo "  FIREBASE_PROJECT = ${PROJECT}"
