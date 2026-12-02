#!/usr/bin/env bash
#
# Stop the local Postgres and Redis started by start-services.sh.
# Data under .local/ is left in place; delete that directory to start clean.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PGDATA="$ROOT/.local/pgdata"
REDIS_PORT="${REDIS_PORT:-6379}"

PGBIN="$(dirname "$(command -v pg_ctl 2>/dev/null || true)")"
if [[ -z "$PGBIN" || ! -x "$PGBIN/pg_ctl" ]]; then
  for candidate in /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@16/bin; do
    if [[ -x "$candidate/pg_ctl" ]]; then PGBIN="$candidate"; break; fi
  done
fi

if [[ -n "${PGBIN:-}" && -x "$PGBIN/pg_ctl" && -d "$PGDATA" ]]; then
  if "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
    "$PGBIN/pg_ctl" -D "$PGDATA" stop -m fast >/dev/null
    echo "PostgreSQL stopped"
  else
    echo "PostgreSQL was not running"
  fi
fi

if command -v redis-cli >/dev/null 2>&1 && redis-cli -p "$REDIS_PORT" ping >/dev/null 2>&1; then
  redis-cli -p "$REDIS_PORT" shutdown nosave >/dev/null 2>&1 || true
  echo "Redis stopped"
fi

echo "Data is preserved in .local/. Remove that directory to start from scratch."
