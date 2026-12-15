#!/bin/bash
# sbom.sh <image> [output]: a CycloneDX SBOM of a built image (P5-07 criterion 12, LOW-12; SECURITY §10).
# `pnpm sbom:image <image>` on a laptop writes .artifacts/sbom.cdx.json (git-ignored); the production deploy runs it on the
# image it ships and keeps the file as a run artifact. Same Trivy as scripts/image-check.sh: v0.76.1, the release
# binary pinned by checksum (no trivy-action, no new npm dependency). An SBOM lists components only: the script
# refuses a file that carries vulnerability findings (the repo is public, MED-5).
set -Eeuo pipefail
image=${1:?usage: sbom.sh <image> [output (default .artifacts/sbom.cdx.json)]}
out=${2:-.artifacts/sbom.cdx.json}
if [ -n "${RUNNER_TEMP:-}" ]; then
  tmp=$RUNNER_TEMP
else
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
fi

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) asset=Linux-64bit sum=c7cbe3137fb8a48a17574bede3dd6beb16742d1e9772929940fc90082c39d9c0 ;;
  Linux-aarch64 | Linux-arm64) asset=Linux-ARM64 sum=e174dff2a6dba5e3ae41f8d0537a6324405bd08132497340304c6b20e0f16a1f ;;
  Darwin-arm64) asset=macOS-ARM64 sum=11a9b6cd2752011b54f01ea4bd0dbfa9f0c41dc6538d5a3f9d23955f471bf4e5 ;;
  *) echo "sbom.sh: no pinned Trivy for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
tgz="$tmp/trivy_0.76.1_$asset.tar.gz"
# Reuse a download already on disk (image-check.sh ran first in the deploy job) only when it still matches the pin.
if ! { [ -f "$tgz" ] && echo "$sum  $tgz" | sha256sum -c --quiet - 2>/dev/null; }; then
  curl -sSfL -o "$tgz" "https://github.com/aquasecurity/trivy/releases/download/v0.76.1/trivy_0.76.1_$asset.tar.gz"
fi
echo "$sum  $tgz" | sha256sum -c -
tar -xzf "$tgz" -C "$tmp" trivy

mkdir -p "$(dirname "$out")"
# CycloneDX output lists components only unless a scanner is asked for; --scanners is left at that default.
"$tmp/trivy" image --format cyclonedx --output "$out" --no-progress --quiet "$image"

findings=$(jq '(.vulnerabilities // []) | length' "$out")
if [ "$findings" != 0 ]; then
  rm -f "$out"
  echo "sbom.sh: the SBOM carried $findings vulnerability entries; refusing to keep it (public repo, MED-5)" >&2
  exit 1
fi
echo "SBOM: $(jq '(.components // []) | length' "$out") components → $out (sha256 $(sha256sum "$out" | cut -d' ' -f1))"
