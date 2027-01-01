#!/usr/bin/env bash
# Runs a command with TEST_DATABASE_URL pointing at a throwaway local Postgres.
# Needs initdb/pg_ctl on PATH (Homebrew, apt) or Postgres.app.
set -euo pipefail
PATH="$PATH:/Applications/Postgres.app/Contents/Versions/latest/bin"
dir="$(mktemp -d)"
port="${TEST_DATABASE_PORT:-55433}"
trap 'pg_ctl -D "$dir/db" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"' EXIT
initdb -D "$dir/db" -U test -A trust --no-sync >/dev/null
pg_ctl -D "$dir/db" -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c fsync=off" -l "$dir/log" -w start >/dev/null
export TEST_DATABASE_URL="postgresql://test@127.0.0.1:$port/postgres"
DATABASE_URL="$TEST_DATABASE_URL" npx prisma migrate deploy >/dev/null
"$@"
