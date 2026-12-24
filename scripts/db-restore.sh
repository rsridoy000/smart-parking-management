#!/usr/bin/env bash
# Restore a backup made by scripts/db-backup.sh; this replaces current data.
set -euo pipefail
cd "$(dirname "$0")/.."
file="${1:-}"
if [ -z "$file" ] || [ ! -f "$file" ]; then
  echo "Usage: bash scripts/db-restore.sh backups/smart-parking-YYYYMMDD-HHMMSS.dump" >&2
  exit 1
fi
read -r -p "Restore $file and replace current database data? Type yes: " answer
if [ "$answer" != "yes" ]; then
  echo "Restore cancelled."
  exit 1
fi
if [ -n "${DATABASE_URL:-}" ]; then
  pg_restore --clean --if-exists --no-owner --dbname="$DATABASE_URL" "$file"
else
  pg_restore --clean --if-exists --no-owner --host="${PGHOST:-localhost}" --port="${PGPORT:-5432}" \
    --username="${PGUSER:-postgres}" --dbname="${PGDATABASE:-smart_parking_db}" "$file"
fi
echo "Restore complete from: $file"
