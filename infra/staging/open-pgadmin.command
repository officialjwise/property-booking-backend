#!/bin/bash
# Opens staging's pgAdmin in the browser. Double-click it in Finder, or run it.
#
# pgAdmin listens on the VM's loopback only, so this holds an SSH tunnel through
# Google's Identity-Aware Proxy while the window is open. Ctrl-C, or closing the
# window, ends it. docs/operations/deployment.md, "pgAdmin", says how it is set up.
set -euo pipefail

export CLOUDSDK_ACTIVE_CONFIG_NAME="${CLOUDSDK_ACTIVE_CONFIG_NAME:-pmtp}"
PORT="${PGADMIN_PORT:-5050}"
URL="http://localhost:${PORT}"

if lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port ${PORT} is already in use. If that is this tunnel, open ${URL}."
  echo "Otherwise choose another: PGADMIN_PORT=5051 $0"
  exit 1
fi

# Open the browser once pgAdmin answers through the tunnel.
(
  for _ in $(seq 1 60); do
    if curl -s -o /dev/null --max-time 2 "${URL}/misc/ping"; then
      echo "pgAdmin is at ${URL}. Keep this window open while you use it."
      [ -n "${NO_BROWSER:-}" ] || open "${URL}"
      exit 0
    fi
    sleep 1
  done
  echo "pgAdmin did not answer within a minute."
) &

gcloud compute ssh pmtp-staging --zone europe-west1-b --project pmtp-staging \
  --tunnel-through-iap --quiet -- \
  -N -o ExitOnForwardFailure=yes -L "127.0.0.1:${PORT}:127.0.0.1:5050"
