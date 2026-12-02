#!/usr/bin/env bash
#
# Start Postgres and Redis locally, without Docker.
#
# For environments where Docker is unavailable. Creates a self-contained cluster
# under .local/ so a system-wide Postgres you already run is never touched, and
# listens on 127.0.0.1 only.
#
# PostGIS is enabled when the extension is installed and skipped when it is not:
# the application falls back to numeric coordinates. See ADR-0005.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE="$ROOT/.local"
PGDATA="$STATE/pgdata"
PGPORT="${PGPORT:-5432}"
REDIS_PORT="${REDIS_PORT:-6379}"
DB_USER="${DB_USER:-pmtp}"

PGBIN="$(dirname "$(command -v pg_ctl 2>/dev/null || true)")"
if [[ -z "$PGBIN" || ! -x "$PGBIN/pg_ctl" ]]; then
  for candidate in /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@16/bin /usr/local/opt/postgresql@16/bin; do
    if [[ -x "$candidate/pg_ctl" ]]; then PGBIN="$candidate"; break; fi
  done
fi

if [[ -z "${PGBIN:-}" || ! -x "$PGBIN/pg_ctl" ]]; then
  echo "PostgreSQL binaries not found. Install PostgreSQL 16, or use 'pnpm db:up' with Docker." >&2
  exit 1
fi

mkdir -p "$STATE"

# ------------------------------------------------------------------ postgres

if [[ ! -d "$PGDATA" ]]; then
  echo "Creating a PostgreSQL cluster in $PGDATA"
  "$PGBIN/initdb" -D "$PGDATA" -U "$DB_USER" --auth=trust >/dev/null
fi

if "$PGBIN/pg_ctl" -D "$PGDATA" status >/dev/null 2>&1; then
  echo "PostgreSQL already running on port $PGPORT"
else
  echo "Starting PostgreSQL on port $PGPORT"
  "$PGBIN/pg_ctl" -D "$PGDATA" \
    -o "-p $PGPORT -k /tmp -c listen_addresses=127.0.0.1" \
    -l "$STATE/postgres.log" start -w -t 60 >/dev/null
fi

create_database() {
  local name="$1"
  if ! "$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U "$DB_USER" -d postgres \
      -tAc "SELECT 1 FROM pg_database WHERE datname='$name'" | grep -q 1; then
    "$PGBIN/createdb" -h 127.0.0.1 -p "$PGPORT" -U "$DB_USER" "$name"
    echo "  created database $name"
  fi

  # btree_gist is required: it is what lets an exclusion constraint mix unit
  # equality with a date range, which is how no-double-booking is enforced.
  "$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U "$DB_USER" -d "$name" -q \
    -c "CREATE EXTENSION IF NOT EXISTS pgcrypto;" \
    -c "CREATE EXTENSION IF NOT EXISTS btree_gist;" \
    -c "CREATE EXTENSION IF NOT EXISTS pg_trgm;" >/dev/null

  if "$PGBIN/psql" -h 127.0.0.1 -p "$PGPORT" -U "$DB_USER" -d "$name" -q \
      -c "CREATE EXTENSION IF NOT EXISTS postgis;" >/dev/null 2>&1; then
    echo "  $name: PostGIS enabled"
  else
    echo "  $name: PostGIS unavailable, geo uses the numeric fallback (ADR-0005)"
  fi
}

create_database pmtp_dev
create_database pmtp_test

# --------------------------------------------------------------------- redis

if command -v redis-server >/dev/null 2>&1; then
  if redis-cli -p "$REDIS_PORT" ping >/dev/null 2>&1; then
    echo "Redis already running on port $REDIS_PORT"
  else
    echo "Starting Redis on port $REDIS_PORT"
    redis-server --daemonize yes --port "$REDIS_PORT" --dir "$STATE" --save '' \
      --logfile "$STATE/redis.log"
    sleep 1
  fi
else
  echo "Redis not installed. The API will report degraded readiness but still work." >&2
fi

cat <<EOF

Services are up.

  DATABASE_URL=postgresql://$DB_USER@127.0.0.1:$PGPORT/pmtp_dev
  REDIS_URL=redis://127.0.0.1:$REDIS_PORT

Next:
  pnpm db:fresh && pnpm db:seed && pnpm dev

Stop with:
  bash infra/local/stop-services.sh
EOF
