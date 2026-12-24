#!/usr/bin/env bash
# Back up the Smart Parking PostgreSQL database to backups/ (custom format).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
stamp="$(date +%Y%m%d-%H%M%S)"
out="backups/smart-parking-${stamp}.dump"
if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump --format=custom --no-owner --file="$out" "$DATABASE_URL"
else
  pg_dump --format=custom --no-owner --host="${PGHOST:-localhost}" --port="${PGPORT:-5432}" \
    --username="${PGUSER:-postgres}" --file="$out" "${PGDATABASE:-smart_parking_db}"
fi
echo "Backup saved: $out"
