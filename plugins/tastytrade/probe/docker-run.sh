#!/bin/sh
# Runs the check script (cli.js) for one mode when El Dorado runs in Docker, where the first
# Admin's credentials are in the `terminal-data` volume rather than on the host. It starts a
# throwaway container from the API image with this checkout mounted read-only at /repo, the
# volume at /eldata (DATA_DIR), and only data/probe/ writable, so records land in this
# checkout's data/probe/ as with a plain run. The image holds no plugin sources, which is why
# the checkout is mounted; run `npm ci` in it first. Records are handed back to the user who
# ran this, since the container writes as root.
#
#   sh plugins/tastytrade/probe/docker-run.sh market-data
#   sh plugins/tastytrade/probe/docker-run.sh sandbox-orders
#
# ELDORADO_DATA_VOLUME names the volume if your Compose project isn't called el-dorado
# (default el-dorado_terminal-data); ELDORADO_API_IMAGE names the image (default el-dorado-api).
set -eu

if [ "$#" -ne 1 ]; then
  echo "usage: $0 market-data|sandbox-orders" >&2
  exit 2
fi

repo=$(cd "$(dirname "$0")/../../.." && pwd)
volume=${ELDORADO_DATA_VOLUME:-el-dorado_terminal-data}
image=${ELDORADO_API_IMAGE:-el-dorado-api}
owner="$(id -u):$(id -g)"
mkdir -p "$repo/data/probe"

exec docker run --rm \
  -v "$repo:/repo:ro" \
  -v "$repo/data/probe:/repo/data/probe" \
  -v "$volume:/eldata" \
  -e DATA_DIR=/eldata \
  -w /repo \
  --entrypoint sh \
  "$image" -c 'node plugins/tastytrade/probe/cli.js "$1"; code=$?; chown -R "$2" /repo/data/probe; exit $code' sh "$1" "$owner"
