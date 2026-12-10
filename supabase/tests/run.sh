#!/usr/bin/env bash
# Runs the migration and acceptance tests against a throwaway local Postgres.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="$(mktemp -d)"; chmod 777 "$DATA"
RUN_AS=""; [ "$(id -u)" = 0 ] && RUN_AS="runuser -u postgres --"
$RUN_AS "$PGBIN/initdb" -D "$DATA/db" -U postgres >/dev/null
$RUN_AS "$PGBIN/pg_ctl" -D "$DATA/db" -o "-p 54329 -k $DATA" -l "$DATA/log" start >/dev/null
trap '$RUN_AS "$PGBIN/pg_ctl" -D "$DATA/db" stop -m fast >/dev/null; rm -rf "$DATA"' EXIT
PSQL="psql -h $DATA -p 54329 -U postgres -v ON_ERROR_STOP=1 -q"
$PSQL -f "$HERE/shim.sql"
for f in "$HERE"/../migrations/*.sql; do grep -vE "^create extension if not exists (pg_cron|pg_net)" "$f" | $PSQL -f -; done
$PSQL -f "$HERE/acceptance.sql" 2>&1 | sed -n "s/.*NOTICE:  //p; /passed/p; /ERROR/p"
