#!/usr/bin/env bash
# Spins up a throwaway local Postgres, applies the migration and seed on top of
# a small stand-in for Supabase's auth schema, and runs tests/db.test.ts.
# Needs Postgres server binaries (initdb, pg_ctl) on this machine.
set -euo pipefail
cd "$(dirname "$0")/.."

PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
PORT="${TEST_PG_PORT:-54329}"
DIR="$(mktemp -d)"
RUN_AS=()
if [ "$(id -u)" = "0" ]; then
  chown postgres "$DIR"
  RUN_AS=(su postgres -c)
fi
run() { if [ ${#RUN_AS[@]} -gt 0 ]; then "${RUN_AS[@]}" "$*"; else bash -c "$*"; fi; }

cleanup() { run "$PGBIN/pg_ctl -D $DIR/data -m immediate stop" >/dev/null 2>&1 || true; rm -rf "$DIR"; }
trap cleanup EXIT

run "$PGBIN/initdb -D $DIR/data -A trust -U postgres" >/dev/null
run "$PGBIN/pg_ctl -D $DIR/data -o '-p $PORT -k $DIR -c listen_addresses=localhost' -l $DIR/log -w start" >/dev/null

PSQL=(psql -h localhost -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q)
"${PSQL[@]}" -d postgres -c "create database pm_test"
for f in supabase/tests/auth_stub.sql supabase/migrations/*.sql supabase/seed.sql; do
  "${PSQL[@]}" -d pm_test -f "$f"
done

TEST_DATABASE_URL="postgres://postgres@localhost:$PORT/pm_test" npx vitest run tests/db.test.ts
