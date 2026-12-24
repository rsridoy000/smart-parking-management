# Database Backup and Restore

Backups are PostgreSQL custom-format dumps saved in `backups/` (git-ignored, never commit them).

## Backup

```bash
bash scripts/db-backup.sh
```

If `DATABASE_URL` is set in the shell it is used; otherwise the script connects to
`smart_parking_db` on localhost as user `postgres` (override with `PGHOST`, `PGPORT`,
`PGUSER`, `PGDATABASE`). PostgreSQL asks for the password when one is needed.

## Restore

```bash
bash scripts/db-restore.sh backups/smart-parking-YYYYMMDD-HHMMSS.dump
```

Restore replaces current data (`pg_restore --clean --if-exists`) and asks for a typed
`yes` first. Stop the backend before restoring, then start it again afterwards.

## Routine

- Take a backup before any schema change, branch merge, or PC maintenance.
- Copy `backups/` to another disk or drive regularly; a backup on the same PC does
  not survive a disk failure.
- Test a restore on a spare database before relying on it.
