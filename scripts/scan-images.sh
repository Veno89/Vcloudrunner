#!/usr/bin/env bash
# Looks for known security holes in every image of Vcloudrunner.
#
# Fails when one of its own images has a critical hole that has a fix. The ready-made ones are only listed: they are
# the newest there are, so nobody can do more than wait for their publisher and choose Update.
# The scanner gets a copy of each image as a file, never the control of Docker.
set -euo pipefail
scanner='anchore/grype:v0.124.0@sha256:4a04a5aa499cf7b31034a7a64adc098d642ab35b76535db878503dfacf8e9a77'
# With the tag: after an update, the version before is stored as well.
own='vcloudrunner-platform/api:latest vcloudrunner-platform/worker:latest vcloudrunner-platform/dashboard:latest'
ready_made='postgres:16-alpine redis:7-alpine caddy:2.11 cloudflare/cloudflared:latest'
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
chmod 755 "$folder"

scan() {
  echo "== $1"
  docker save "$1" --output "$folder/image.tar"
  chmod 644 "$folder/image.tar"
  docker run --rm --volume "$folder:/scan:ro" --volume vcloudrunner-scan-database:/cache --env GRYPE_DB_CACHE_DIR=/cache --env GRYPE_CHECK_FOR_APP_UPDATE=false \
    "$scanner" docker-archive:/scan/image.tar --only-fixed "${@:2}"
}

failed=0
for image in ${OWN_IMAGES:-$own}; do
  result=0
  scan "$image" --fail-on critical || result=$?
  case $result in
    0) ;;
    2) failed=1; echo "$image has a critical hole with a fix. Raise the version of the package, or of the image it starts from." ;;
    *) failed=1; echo "$image could not be checked." ;;
  esac
done
for image in ${READY_MADE_IMAGES-$ready_made}; do scan "$image" || echo "$image could not be checked."; done
exit $failed
