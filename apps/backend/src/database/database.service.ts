import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  private readonly pool: Pool;

  constructor(private readonly configService: ConfigService) {
    // No hard-coded fallback connection string: without DATABASE_URL in production the app will not boot.
    const connectionString = this.configService.get<string>('DATABASE_URL');
    if (!connectionString) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error('DATABASE_URL must be set in production.');
      }
      this.logger.warn(
        'DATABASE_URL is not set — using passwordless localhost fallback (dev only). Set DATABASE_URL in .env if PostgreSQL needs a password.'
      );
    }

    this.pool = new Pool({
      connectionString:
        connectionString || 'postgresql://postgres@localhost:5432/smart_parking_db',
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      statement_timeout: 15000,
      query_timeout: 15000,
    });

    this.pool.on('error', (err) => {
      this.logger.error(`Unexpected PostgreSQL pool error: ${err.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    const status = await this.ping();
    if (status.connected) {
      void this.selfHealSchema().catch(() => undefined);
      this.logger.log(
        `Connected to PostgreSQL database successfully (${status.database || 'smart_parking_db'})`
      );
    } else {
      this.logger.warn(
        `PostgreSQL connection check failed: ${status.error}. Check DATABASE_URL in .env.`
      );
    }
  }

  // Old databases miss newer columns/tables and every query on them 500s; heal idempotently at boot.
  private async selfHealSchema(): Promise<void> { const c = await this.pool.connect(); try { const lock = await c.query('SELECT pg_try_advisory_lock(727272) AS ok'); if (lock.rows[0]?.ok) await this.selfHealSchemaLocked(); } finally { try { await c.query('SELECT pg_advisory_unlock(727272)'); } catch { /* ignore */ } c.release(); } } private async selfHealSchemaLocked(): Promise<void> { try { const m = await this.pool.query<{ ok: boolean }>(`SELECT to_regclass('public.schema_heal_v1') IS NOT NULL AS ok`); if (m.rows[0]?.ok) return; } catch { /* fall through to full heal */ }
    const statements: string[] = [
      `ALTER TABLE users
         ADD COLUMN IF NOT EXISTS owner_code VARCHAR(20),
         ADD COLUMN IF NOT EXISTS staff_code VARCHAR(20),
         ADD COLUMN IF NOT EXISTS building_name VARCHAR(150),
         ADD COLUMN IF NOT EXISTS avatar_color VARCHAR(20) NOT NULL DEFAULT '#0891b2',
         ADD COLUMN IF NOT EXISTS avatar_url TEXT,
         ADD COLUMN IF NOT EXISTS bio TEXT,
         ADD COLUMN IF NOT EXISTS note TEXT,
         ADD COLUMN IF NOT EXISTS notification_sms BOOLEAN NOT NULL DEFAULT TRUE,
         ADD COLUMN IF NOT EXISTS notification_email BOOLEAN NOT NULL DEFAULT TRUE,
         ADD COLUMN IF NOT EXISTS sound_alerts BOOLEAN NOT NULL DEFAULT TRUE,
         ADD COLUMN IF NOT EXISTS auto_print_receipt BOOLEAN NOT NULL DEFAULT FALSE,
         ADD COLUMN IF NOT EXISTS is_email_verified BOOLEAN NOT NULL DEFAULT TRUE,
         ADD COLUMN IF NOT EXISTS failed_attempts INT NOT NULL DEFAULT 0,
         ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ,
         ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0`,
      // A login phone is optional, so an account without one stores NULL instead of a fake number.
      `ALTER TABLE users ALTER COLUMN phone DROP NOT NULL`,
      `ALTER TABLE packages ADD COLUMN IF NOT EXISTS owner_id UUID`,
      `ALTER TABLE entry_exit_logs ADD COLUMN IF NOT EXISTS record_amount NUMERIC(10, 2)`,
      // Old rows without record_amount stay NULL and read as 0, never as an invented package price.
      `ALTER TABLE registrations
         ADD COLUMN IF NOT EXISTS other_type_detail VARCHAR(60),
         ADD COLUMN IF NOT EXISTS vehicle_model VARCHAR(100),
         ADD COLUMN IF NOT EXISTS assigned_slot VARCHAR(30),
         ADD COLUMN IF NOT EXISTS qr_code_data TEXT`,
      `ALTER TABLE payments
         ADD COLUMN IF NOT EXISTS customer_name VARCHAR(100),
         ADD COLUMN IF NOT EXISTS vehicle_number VARCHAR(40),
         ADD COLUMN IF NOT EXISTS token VARCHAR(30),
         ADD COLUMN IF NOT EXISTS package_type VARCHAR(10)`,
      `CREATE TABLE IF NOT EXISTS invoices (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         invoice_no VARCHAR(40) NOT NULL UNIQUE,
         registration_id UUID NULL REFERENCES registrations(id) ON DELETE SET NULL,
         owner_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
         token VARCHAR(30) NOT NULL,
         customer_name VARCHAR(100) NOT NULL,
         mobile_number VARCHAR(20) NOT NULL,
         vehicle_number VARCHAR(40) NOT NULL,
         vehicle_type VARCHAR(40) NOT NULL,
         package_type VARCHAR(10) NOT NULL CHECK (package_type IN ('Daily', 'Monthly')),
         duration_days INTEGER NOT NULL DEFAULT 1,
         amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
         payment_method VARCHAR(10) NOT NULL DEFAULT 'Cash',
         transaction_id VARCHAR(100) NULL,
         assigned_slot VARCHAR(30) NULL,
         issued_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
         issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`,
      `CREATE TABLE IF NOT EXISTS entry_exit_logs (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         registration_id UUID NULL REFERENCES registrations(id) ON DELETE SET NULL,
         owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
         token VARCHAR(30) NOT NULL,
         vehicle_number VARCHAR(40) NOT NULL,
         vehicle_type VARCHAR(40) NOT NULL,
         package_type VARCHAR(10) NOT NULL CHECK (package_type IN ('Daily', 'Monthly')),
         floor_name VARCHAR(80) NULL,
         zone_name VARCHAR(80) NULL,
         slot_code VARCHAR(30) NULL,
         entry_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         exit_time TIMESTAMPTZ NULL,
         status VARCHAR(10) NOT NULL DEFAULT 'Parked' CHECK (status IN ('Parked', 'Exited')),
         entry_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
         exit_by UUID NULL REFERENCES users(id) ON DELETE SET NULL
       )`,
      `CREATE TABLE IF NOT EXISTS audit_logs (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
         action VARCHAR(80) NOT NULL,
         entity_type VARCHAR(80) NOT NULL,
         entity_id VARCHAR(100) NULL,
         details JSONB NOT NULL DEFAULT '{}'::jsonb,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`,
      `CREATE TABLE IF NOT EXISTS revoked_tokens (
         jti VARCHAR(100) PRIMARY KEY,
         token_type VARCHAR(20) NOT NULL DEFAULT 'access',
         user_id UUID NULL REFERENCES users(id) ON DELETE SET NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         revoked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`,
      `CREATE TABLE IF NOT EXISTS password_reset_tokens (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         otp_hash VARCHAR(64) NOT NULL,
         expires_at TIMESTAMPTZ NOT NULL,
         used_at TIMESTAMPTZ NULL,
         attempts INT NOT NULL DEFAULT 0,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
       )`,
      `CREATE TABLE IF NOT EXISTS floors (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
         name VARCHAR(80) NOT NULL,
         floor_order INTEGER NOT NULL DEFAULT 0 CHECK (floor_order >= 0),
         is_default BOOLEAN NOT NULL DEFAULT FALSE,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         CONSTRAINT uq_floors_owner_name UNIQUE (owner_id, name)
       )`,
      `CREATE TABLE IF NOT EXISTS zones (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         floor_id UUID NOT NULL REFERENCES floors(id) ON DELETE RESTRICT,
         owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
         name VARCHAR(80) NOT NULL,
         code VARCHAR(10) NOT NULL,
         total_slots INTEGER NOT NULL CHECK (total_slots > 0),
         allowed_vehicle_types TEXT[] NOT NULL DEFAULT '{}',
         slot_ranges JSONB NOT NULL DEFAULT '[]'::jsonb,
         is_maintenance BOOLEAN NOT NULL DEFAULT FALSE,
         is_custom BOOLEAN NOT NULL DEFAULT FALSE,
         created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         CONSTRAINT uq_zones_floor_code UNIQUE (floor_id, code)
       )`,
      `CREATE TABLE IF NOT EXISTS slot_allocations (
         id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
         owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
         zone_id UUID NOT NULL REFERENCES zones(id) ON DELETE RESTRICT,
         registration_id UUID NULL REFERENCES registrations(id) ON DELETE SET NULL,
         slot_code VARCHAR(30) NOT NULL,
         vehicle_number VARCHAR(40) NOT NULL,
         vehicle_type VARCHAR(40) NOT NULL,
         start_unit INTEGER NOT NULL CHECK (start_unit > 0),
         unit_span INTEGER NOT NULL DEFAULT 1 CHECK (unit_span > 0),
         sub_slot VARCHAR(5) NOT NULL DEFAULT 'FULL',
         status VARCHAR(15) NOT NULL DEFAULT 'OCCUPIED',
         allocated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         released_at TIMESTAMPTZ NULL,
         token VARCHAR(40) NULL,
         driver_name VARCHAR(120) NULL,
         customer_name VARCHAR(120) NULL,
         is_monthly BOOLEAN NOT NULL DEFAULT FALSE,
         vehicle_icon VARCHAR(60) NULL
       )`,
      // Same parking tables and columns as schema.sql, so runtime repair and the schema file stay in sync.
      `CREATE TABLE IF NOT EXISTS parking_settings (
         owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         key VARCHAR(60) NOT NULL,
         value JSONB NOT NULL,
         updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
         PRIMARY KEY (owner_id, key)
       )`,
      `ALTER TABLE slot_allocations
         ADD COLUMN IF NOT EXISTS token VARCHAR(40),
         ADD COLUMN IF NOT EXISTS driver_name VARCHAR(120),
         ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120),
         ADD COLUMN IF NOT EXISTS is_monthly BOOLEAN NOT NULL DEFAULT FALSE,
         ADD COLUMN IF NOT EXISTS vehicle_icon VARCHAR(60)`,
      `ALTER TABLE entry_exit_logs ADD COLUMN IF NOT EXISTS record_amount NUMERIC(10, 2)`,
      `ALTER TABLE registrations ADD COLUMN IF NOT EXISTS other_type_detail VARCHAR(60)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_slot_active_registration
         ON slot_allocations (registration_id)
         WHERE registration_id IS NOT NULL AND status IN ('OCCUPIED', 'RESERVED')`,
    ];
    let failed = 0;
    for (const statement of statements) {
      try {
        await this.pool.query(statement);
      } catch (err) {
        // One unhealable table must never stop the backend from booting.
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Schema self-heal skipped one statement: ${message}`);
      }
    }
    await this.healOrphanOwnerRows();
    await this.ensurePhoneUniqueIndex();
    await this.ensureSlotUniqueIndex();
    await this.ensureZonePackageUniqueIndexes();
    if (failed === 0) { try { await this.pool.query('CREATE TABLE IF NOT EXISTS schema_heal_v1 (id INT PRIMARY KEY)'); } catch { /* marker is best-effort */ }
      this.logger.log('Schema self-heal complete: all known columns/tables present.');
    }
  }

  // Legacy rows owned by a super-admin id belong to no owner; with exactly one owner they move to that owner.
  private async healOrphanOwnerRows(): Promise<void> {
    const orphanWhere = (alias: string) =>
      `NOT EXISTS (SELECT 1 FROM users u WHERE u.id = ${alias}.owner_id AND u.role = 'owner')`;
    try {
      const owners = await this.pool.query<{ id: string }>(
        `SELECT id FROM users WHERE role = 'owner'`,
      );
      const orphan = await this.pool.query<{ n: string }>(
        `SELECT ((SELECT COUNT(*) FROM registrations r WHERE ${orphanWhere('r')})
                + (SELECT COUNT(*) FROM entry_exit_logs e WHERE ${orphanWhere('e')}))::text AS n`,
      );
      const orphanCount = Number(orphan.rows[0]?.n || 0);
      if (orphanCount === 0) return;
      if (owners.rows.length !== 1) {
        this.logger.warn(
          `Orphan owner rows kept: ${orphanCount} registration/log row(s) have a non-owner owner_id and ${owners.rows.length} owner account(s) exist, so no owner can be guessed.`,
        );
        return;
      }
      const ownerId = owners.rows[0].id;
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        // Moved registrations renumber after the owner's last serial; (owner_id, serial_no) is unique.
        const regs = await client.query(
          `WITH moved AS (
             SELECT r.id,
                    ROW_NUMBER() OVER (ORDER BY r.created_at, r.id) AS rn,
                    (SELECT COALESCE(MAX(serial_no), 0) FROM registrations WHERE owner_id = $1) AS base
               FROM registrations r
              WHERE ${orphanWhere('r')}
           )
           UPDATE registrations r
              SET owner_id = $1, serial_no = moved.base + moved.rn
             FROM moved
            WHERE r.id = moved.id`,
          [ownerId],
        );
        const logs = await client.query(
          `UPDATE entry_exit_logs e SET owner_id = $1 WHERE ${orphanWhere('e')}`,
          [ownerId],
        );
        const payments = await client.query(
          `UPDATE payments p SET owner_id = $1 WHERE ${orphanWhere('p')}`,
          [ownerId],
        );
        const invoices = await client.query(
          `UPDATE invoices i SET owner_id = $1
            WHERE i.owner_id IS NOT NULL AND ${orphanWhere('i')}`,
          [ownerId],
        );
        let refunds = 0;
        const refundTable = await client.query<{ reg: string | null }>(
          `SELECT to_regclass('public.refund_requests')::text AS reg`,
        );
        if (refundTable.rows[0]?.reg) {
          const res = await client.query(
            `UPDATE refund_requests rr SET owner_id = $1 WHERE ${orphanWhere('rr')}`,
            [ownerId],
          );
          refunds = res.rowCount || 0;
        }
        await client.query('COMMIT');
        this.logger.log(
          `Orphan owner rows healed to the sole owner: registrations=${regs.rowCount || 0}, entry_exit_logs=${logs.rowCount || 0}, payments=${payments.rowCount || 0}, invoices=${invoices.rowCount || 0}, refund_requests=${refunds}.`,
        );
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Orphan owner heal skipped: ${message}`);
    }
  }

  // Phone is a login identifier, so the DB itself must reject duplicates; old duplicates skip the index with a safe count-only warning.
  private async ensurePhoneUniqueIndex(): Promise<void> {
    const normalizedPhone = `(CASE
      WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '+880%'
        THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 5)
      WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '880%'
        THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 4)
      ELSE REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g')
    END)`;
    try {
      // NULL/empty phones are not login identifiers, so they never count as duplicates.
      const dup = await this.pool.query<{ groups: string; rows: string }>(
        `SELECT COUNT(*)::text AS groups, COALESCE(SUM(c), 0)::text AS rows
           FROM (SELECT COUNT(*) AS c FROM users
                  WHERE phone IS NOT NULL AND BTRIM(phone) <> ''
                  GROUP BY ${normalizedPhone} HAVING COUNT(*) > 1) d`,
      );
      const groups = Number(dup.rows[0]?.groups || 0);
      if (groups > 0) {
        this.logger.warn(
          `Phone unique index skipped: ${groups} duplicate phone group(s) covering ${dup.rows[0]?.rows} user(s) must be fixed first; the app-level duplicate check still applies.`,
        );
        return;
      }
      // An older non-partial index would reject a second NULL/empty phone, so replace it with the partial one.
      const existing = await this.pool.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE tablename = 'users' AND indexname = 'uq_users_phone_normalized'`,
      );
      if (existing.rows[0] && !/ WHERE /i.test(existing.rows[0].indexdef)) {
        await this.pool.query(`DROP INDEX IF EXISTS uq_users_phone_normalized`);
      }
      await this.pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_normalized ON users (${normalizedPhone})
          WHERE phone IS NOT NULL AND BTRIM(phone) <> ''`,
      );
      this.logger.log('Phone unique index ready: duplicate login phones are rejected by the database.');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Phone unique index skipped: ${message}`);
    }
  }

  // One occupied row per zone unit/sub-slot in the DB too; old duplicates skip with a count-only warning.
  private async ensureSlotUniqueIndex(): Promise<void> {
    try {
      const dup = await this.pool.query<{ groups: string }>(
        `SELECT COUNT(*)::text AS groups FROM (
           SELECT COUNT(*) AS c FROM slot_allocations
            WHERE status = 'OCCUPIED'
            GROUP BY zone_id, start_unit, sub_slot HAVING COUNT(*) > 1
         ) d`,
      );
      if (Number(dup.rows[0]?.groups || 0) > 0) {
        this.logger.warn(
          `Occupied-slot unique index skipped: ${dup.rows[0].groups} duplicate occupied slot group(s) must be fixed first; the park lock still applies.`,
        );
        return;
      }
      await this.pool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_slot_occupied_unit
           ON slot_allocations (zone_id, start_unit, sub_slot)
           WHERE status = 'OCCUPIED'`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Occupied-slot unique index skipped: ${message}`);
    }
  }

  // Zone code owner-unique and one active package per type/scope in the DB too; old duplicates skip with a warning.
  private async ensureZonePackageUniqueIndexes(): Promise<void> {
    try {
      const zoneDup = await this.pool.query<{ groups: string }>(
        `SELECT COUNT(*)::text AS groups FROM (
           SELECT COUNT(*) AS c FROM zones
            GROUP BY owner_id, UPPER(code) HAVING COUNT(*) > 1
         ) d`,
      );
      if (Number(zoneDup.rows[0]?.groups || 0) > 0) {
        this.logger.warn(
          `Zone-code unique index skipped: ${zoneDup.rows[0]?.groups} duplicate zone-code group(s) for one owner must be renamed first; the app-level check still applies.`,
        );
      } else {
        await this.pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_zones_owner_code
             ON zones (owner_id, UPPER(code))`,
        );
      }
      const pkgDup = await this.pool.query<{ groups: string }>(
        `SELECT COUNT(*)::text AS groups FROM (
           SELECT COUNT(*) AS c FROM packages
            WHERE is_active = TRUE
            GROUP BY owner_id, LOWER(BTRIM(vehicle_type)) HAVING COUNT(*) > 1
         ) d`,
      );
      if (Number(pkgDup.rows[0]?.groups || 0) > 0) {
        this.logger.warn(
          `Package-type unique index skipped: ${pkgDup.rows[0]?.groups} duplicate active package group(s) must be deactivated first; pricing blocks duplicates with a clear message.`,
        );
      } else {
        await this.pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_packages_active_owner_type
             ON packages (owner_id, LOWER(BTRIM(vehicle_type)))
             WHERE is_active = TRUE AND owner_id IS NOT NULL`,
        );
        await this.pool.query(
          `CREATE UNIQUE INDEX IF NOT EXISTS uq_packages_active_global_type
             ON packages (LOWER(BTRIM(vehicle_type)))
             WHERE is_active = TRUE AND owner_id IS NULL`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Zone/package unique index skipped: ${message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  async query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params: unknown[] = []
  ): Promise<QueryResult<T>> {
    return this.pool.query<T>(text, params);
  }

  async getClient(): Promise<PoolClient> {
    return this.pool.connect();
  }

  async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async ping(): Promise<{
    connected: boolean;
    database?: string;
    tableCount?: number;
    timestamp?: string;
    error?: string;
  }> {
    try {
      const res = await this.pool.query<{
        db: string;
        now: string;
        table_count: string;
      }>(
        `SELECT
          current_database() AS db,
          NOW()::text AS now,
          (SELECT COUNT(*)::text FROM information_schema.tables WHERE table_schema = 'public') AS table_count`
      );
      const row = res.rows[0];
      return {
        connected: true,
        database: row?.db,
        tableCount: Number(row?.table_count || 0),
        timestamp: row?.now,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        connected: false,
        error: message,
      };
    }
  }
}
