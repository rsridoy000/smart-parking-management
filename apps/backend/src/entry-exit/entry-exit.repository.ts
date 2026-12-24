import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../database/database.service';
import { lockSlotAssignment, validateAssignedSlot } from '../common/slot-validation';
import type { AuthUser } from '../common/guards/jwt-auth.guard';

export interface DbEntryExitRow {
  id: string;
  registration_id: string | null;
  owner_id: string;
  token: string;
  vehicle_number: string;
  vehicle_type: string;
  package_type: 'Daily' | 'Monthly';
  floor_name: string | null;
  zone_name: string | null;
  slot_code: string | null;
  entry_time: Date | string;
  exit_time: Date | string | null;
  status: 'Parked' | 'Exited';
  customer_name: string | null;
  mobile_number: string | null;
  amount: string | number | null;
  serial_no?: string | number | null;
}

export interface DbRegistrationForGate {
  id: string;
  owner_id: string;
  token: string;
  customer_name: string;
  mobile_number: string;
  vehicle_number: string;
  vehicle_type: string;
  other_type_detail?: string | null;
  package_type: 'Daily' | 'Monthly';
  assigned_slot: string | null;
  status: string;
  start_date: Date | string | null;
  end_date: Date | string;
  package_price: string | number;
}

export interface EntryExitLogFilter {
  search?: string;
  vehicleType?: string;
  packageType?: 'Daily' | 'Monthly';
  status?: 'Parked' | 'Exited';
  startDate?: string;
  endDate?: string;
}

// Serial is the chronological position inside the caller's scope, so search/filter never renumbers a row.
const logSelect = (scopeAllOwners: boolean) => `
  SELECT e.id, e.registration_id, e.owner_id, e.token, e.vehicle_number,
         e.vehicle_type, e.package_type,
         COALESCE(NULLIF(e.floor_name, ''), alloc.floor_name) AS floor_name,
         COALESCE(NULLIF(e.zone_name, ''), alloc.zone_name) AS zone_name,
         e.slot_code,
         e.entry_time, e.exit_time, e.status,
         r.customer_name, r.mobile_number,
         COALESCE(e.record_amount, 0) AS amount,
         (SELECT COUNT(*) FROM entry_exit_logs e2
           WHERE ${scopeAllOwners ? "e2.owner_id IN (SELECT id FROM users WHERE role = 'owner')" : 'e2.owner_id = e.owner_id'}
             AND (e2.entry_time < e.entry_time
                  OR (e2.entry_time = e.entry_time AND e2.id <= e.id))) AS serial_no
    FROM entry_exit_logs e
    LEFT JOIN registrations r ON r.id = e.registration_id
    LEFT JOIN LATERAL (
      SELECT f.name AS floor_name, z.name AS zone_name
        FROM slot_allocations sa
        JOIN zones z ON z.id = sa.zone_id
        JOIN floors f ON f.id = z.floor_id
       WHERE sa.owner_id = e.owner_id
         AND ((e.registration_id IS NOT NULL AND sa.registration_id = e.registration_id)
              OR (sa.registration_id IS NULL AND sa.token IS NOT NULL AND sa.token <> ''
                  AND UPPER(sa.token) = UPPER(e.token)))
       ORDER BY CASE WHEN sa.status IN ('OCCUPIED', 'RESERVED') THEN 0 ELSE 1 END,
                sa.allocated_at DESC
       LIMIT 1
    ) alloc ON TRUE`;

// Entry-exit queries only; gate rules live in EntryExitService.
@Injectable()
export class EntryExitRepository {
  constructor(private readonly db: DatabaseService) {}

  // Owner scope: super-admin sees all owners, everyone else only their owner's gate data.
  async resolveOwnerId(caller: AuthUser): Promise<string | null> {
    if (caller.role === 'super-admin') return null;
    if (caller.role === 'owner') return caller.sub;
    if (caller.ownerId) return caller.ownerId;
    const res = await this.db.query<{ owner_id: string | null }>(
      `SELECT owner_id FROM users WHERE id = $1`,
      [caller.sub],
    );
    return res.rows[0]?.owner_id || caller.sub;
  }

  async getClient(): Promise<PoolClient> {
    return this.db.getClient();
  }

  // One shared WHERE for records list, count and collection so filters never drift apart.
  private logFilter(ownerId: string | null, filter: EntryExitLogFilter = {}) {
    const params: unknown[] = [ownerId];
    const where = ["(($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))"];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where.push(clause.replace('?', `$${params.length}`));
    };
    if (filter.search) {
      const like = `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
      params.push(like);
      const n = `$${params.length}`;
      where.push(
        `(e.token ILIKE ${n} ESCAPE '\\' OR e.vehicle_number ILIKE ${n} ESCAPE '\\'` +
          ` OR e.vehicle_type ILIKE ${n} ESCAPE '\\' OR COALESCE(e.slot_code, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.customer_name, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.mobile_number, '') ILIKE ${n} ESCAPE '\\')`,
      );
    }
    if (filter.vehicleType) add('LOWER(e.vehicle_type) = LOWER(?)', filter.vehicleType);
    if (filter.packageType) add('e.package_type = ?', filter.packageType);
    if (filter.status) add('e.status = ?', filter.status);
    // A record belongs to the range when it entered or exited inside it (Dhaka day).
    if (filter.startDate || filter.endDate) {
      const from = filter.startDate || '0001-01-01';
      const to = filter.endDate || '9999-12-31';
      params.push(from, to);
      const a = `$${params.length - 1}`;
      const b = `$${params.length}`;
      where.push(
        `(((e.entry_time AT TIME ZONE 'Asia/Dhaka')::date BETWEEN ${a}::date AND ${b}::date)` +
          ` OR (e.exit_time IS NOT NULL` +
          ` AND (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date BETWEEN ${a}::date AND ${b}::date))`,
      );
    }
    return { where: where.join(' AND '), params };
  }

  // Movement records page by page, filtered in the database; default page keeps 1000 rows.
  async listLogs(
    ownerId: string | null,
    limit = 1000,
    offset = 0,
    filter: EntryExitLogFilter = {},
  ): Promise<DbEntryExitRow[]> {
    const { where, params } = this.logFilter(ownerId, filter);
    const res = await this.db.query<DbEntryExitRow>(
      `${logSelect(ownerId === null)}
        WHERE ${where}
        ORDER BY e.entry_time DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return res.rows;
  }

  async countLogs(ownerId: string | null, filter: EntryExitLogFilter = {}): Promise<number> {
    const { where, params } = this.logFilter(ownerId, filter);
    const res = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
         FROM entry_exit_logs e
         LEFT JOIN registrations r ON r.id = e.registration_id
        WHERE ${where}`,
      params,
    );
    return Number(res.rows[0]?.total || 0);
  }

  // Ridoy rule: a date range (incl. today's Records view) shows payments received in that range, so a refund never changes it; only the all-dates Total Collection nets completed refunds.
  async filteredCollection(
    ownerId: string | null,
    filter: EntryExitLogFilter = {},
  ): Promise<number> {
    const params: unknown[] = [ownerId];
    const payWhere = [
      "(($1::uuid IS NOT NULL AND p.owner_id = $1) OR ($1::uuid IS NULL AND p.owner_id IN (SELECT id FROM users WHERE role = 'owner')))",
      "p.payment_status IN ('Paid', 'Refunded')",
    ];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      payWhere.push(clause.replace('?', `$${params.length}`));
    };
    if (filter.search) {
      const like = `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
      params.push(like);
      const n = `$${params.length}`;
      payWhere.push(
        `(p.token ILIKE ${n} ESCAPE '\\' OR p.vehicle_number ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.vehicle_type, '') ILIKE ${n} ESCAPE '\\' OR COALESCE(r.assigned_slot, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR EXISTS (SELECT 1 FROM entry_exit_logs e WHERE e.registration_id = p.registration_id AND COALESCE(e.slot_code, '') ILIKE ${n} ESCAPE '\\')` +
          ` OR p.customer_name ILIKE ${n} ESCAPE '\\' OR COALESCE(r.mobile_number, '') ILIKE ${n} ESCAPE '\\')`,
      );
    }
    if (filter.vehicleType) add('LOWER(r.vehicle_type) = LOWER(?)', filter.vehicleType);
    if (filter.packageType) add('p.package_type = ?', filter.packageType);
    if (filter.status) {
      add(
        "EXISTS (SELECT 1 FROM entry_exit_logs e WHERE e.registration_id = p.registration_id AND e.status = ?)",
        filter.status,
      );
    }
    const hasDateRange = !!(filter.startDate || filter.endDate);
    let payDate = '';
    if (hasDateRange) {
      params.push(filter.startDate || '0001-01-01', filter.endDate || '9999-12-31');
      const a = `$${params.length - 1}`;
      const b = `$${params.length}`;
      payDate = ` AND (p.paid_at AT TIME ZONE 'Asia/Dhaka')::date BETWEEN ${a}::date AND ${b}::date`;
    }
    const where = payWhere.join(' AND ');
    // All-dates is the Total Collection, so completed refunds come off it; a dated view is that period's received payments only.
    const refundPart = hasDateRange
      ? '0'
      : `COALESCE((SELECT SUM(rr.refund_amount) FROM refund_requests rr
                            JOIN payments p ON p.id = rr.payment_id
                            LEFT JOIN registrations r ON r.id = p.registration_id
                           WHERE ${where} AND rr.status = 'Completed'), 0)`;
    const res = await this.db.query<{ total: string }>(
      `SELECT (COALESCE((SELECT SUM(p.amount) FROM payments p
                           LEFT JOIN registrations r ON r.id = p.registration_id
                          WHERE ${where}${payDate}), 0)
              - ${refundPart})::text AS total`,
      params,
    );
    return Number(res.rows[0]?.total || 0);
  }

  // Parked means an open entry log from any day; the daily reset never drops these rows.
  async listParkedLogs(ownerId: string | null): Promise<DbEntryExitRow[]> {
    const res = await this.db.query<DbEntryExitRow>(
      `${logSelect(ownerId === null)}
        WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
          AND e.status = 'Parked'
        ORDER BY e.entry_time DESC`,
      [ownerId],
    );
    return res.rows;
  }

  // Today's rows use the Asia/Dhaka day: entered today, or exited today after any entry day.
  async listTodayLogs(ownerId: string | null): Promise<DbEntryExitRow[]> {
    const res = await this.db.query<DbEntryExitRow>(
      `${logSelect(ownerId === null)}
        WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
          AND ((e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date
               OR (e.status = 'Exited'
                   AND (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date))
        ORDER BY COALESCE(e.exit_time, e.entry_time) DESC`,
      [ownerId],
    );
    return res.rows;
  }

  // Today counts use the Asia/Dhaka day; super-admin scope is every real owner, matching the dashboard sum.
  async getSummary(ownerId: string | null) {
    const res = await this.db.query<{
      today_in: string;
      today_out: string;
      currently_parked: string;
      today_records: string;
      today_daily: string;
      today_monthly: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE (e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_in,
         COUNT(*) FILTER (WHERE e.status = 'Exited' AND (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_out,
         COUNT(*) FILTER (WHERE e.status = 'Parked')::text AS currently_parked,
         COUNT(*) FILTER (WHERE (e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date
                             OR (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_records,
         COUNT(*) FILTER (WHERE ((e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date
                             OR (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)
                             AND e.package_type = 'Daily')::text AS today_daily,
         COUNT(*) FILTER (WHERE ((e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date
                             OR (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)
                             AND e.package_type = 'Monthly')::text AS today_monthly
       FROM entry_exit_logs e
       LEFT JOIN registrations r ON r.id = e.registration_id
       WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1)
              OR ($1::uuid IS NULL
                  AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))`,
      [ownerId],
    );
    return res.rows[0];
  }

  // Today Collection is today's received payments only; a refund never changes it (Total Collection nets refunds).
  async getTodayCollection(ownerId: string | null): Promise<number> {
    const res = await this.db.query<{ total: string }>(
      `SELECT COALESCE(SUM(p.amount), 0)::text AS total
         FROM payments p
        WHERE (($1::uuid IS NOT NULL AND p.owner_id = $1) OR ($1::uuid IS NULL AND p.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
          AND p.payment_status IN ('Paid', 'Refunded')
          AND (p.paid_at AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date`,
      [ownerId],
    );
    return Number(res.rows[0]?.total || 0);
  }

  // Token or plate lookup inside the caller's owner scope, locked for the gate transaction.
  async findRegistrationForGate(
    client: PoolClient,
    ownerId: string | null,
    identifier: string,
  ): Promise<DbRegistrationForGate | null> {
    const res = await client.query<DbRegistrationForGate>(
      `SELECT id, owner_id, token, customer_name, mobile_number, vehicle_number,
              vehicle_type, other_type_detail, package_type, assigned_slot, status, start_date, end_date, package_price
         FROM registrations
        WHERE ($1::uuid IS NULL OR owner_id = $1)
          AND (UPPER(token) = UPPER($2) OR UPPER(vehicle_number) = UPPER($2))
        ORDER BY created_at DESC
        LIMIT 1
        FOR UPDATE`,
      [ownerId, identifier],
    );
    return res.rows[0] ?? null;
  }

  // A parked row for this token, plate or registration means the vehicle is already inside.
  async findParkedLog(
    client: PoolClient,
    ownerId: string | null,
    identifier: string,
    registrationId: string | null,
  ): Promise<DbEntryExitRow | null> {
    const res = await client.query<DbEntryExitRow>(
      `${logSelect(ownerId === null)}
        WHERE ($1::uuid IS NULL OR e.owner_id = $1)
          AND e.status = 'Parked'
          AND (UPPER(e.token) = UPPER($2)
               OR UPPER(e.vehicle_number) = UPPER($2)
               OR ($3::uuid IS NOT NULL AND e.registration_id = $3))
        ORDER BY e.entry_time DESC
        LIMIT 1
        FOR UPDATE OF e`,
      [ownerId, identifier, registrationId],
    );
    return res.rows[0] ?? null;
  }

  // A prior gate log means the pass price was already recorded once, so later entries add 0.
  async hasPriorLog(client: PoolClient, registrationId: string): Promise<boolean> {
    const res = await client.query<{ id: string }>(
      `SELECT id FROM entry_exit_logs WHERE registration_id = $1 LIMIT 1`,
      [registrationId],
    );
    return !!res.rows[0];
  }

  // Gate check-in slot must be a real free zone unit for the pass owner, never arbitrary client text.
  async validateGateSlot(
    client: PoolClient,
    registration: DbRegistrationForGate,
    rawSlot: string | null,
  ): Promise<string | null> {
    await lockSlotAssignment(client, registration.owner_id);
    return validateAssignedSlot(client, {
      ownerId: registration.owner_id,
      rawSlot,
      vehicleNumber: registration.vehicle_number,
      vehicleType:
        registration.vehicle_type.toLowerCase() === 'other' && registration.other_type_detail
          ? registration.other_type_detail
          : registration.vehicle_type,
      excludeRegistrationId: registration.id,
      allowLabelWhenNoZones: true,
      packageType: registration.package_type,
      existingSlot: registration.assigned_slot,
    });
  }

  // Floor and zone come from the real allocation or zone row in the DB, never from client text alone.
  async resolveGateLocation(
    client: PoolClient,
    input: {
      ownerId: string;
      registrationId: string;
      token: string;
      slotCode: string | null;
      zoneId?: string;
      floorName?: string;
      zoneName?: string;
    },
  ): Promise<{ floorName: string | null; zoneName: string | null }> {
    const slotPrefix = input.slotCode?.split('-')[0]?.trim() || null;
    const res = await client.query<{ floor_name: string | null; zone_name: string | null }>(
      `SELECT f.name AS floor_name, z.name AS zone_name
         FROM slot_allocations sa
         JOIN zones z ON z.id = sa.zone_id
         JOIN floors f ON f.id = z.floor_id
        WHERE sa.owner_id = $1 AND sa.status IN ('OCCUPIED', 'RESERVED')
          AND (sa.registration_id = $2
               OR (sa.registration_id IS NULL AND sa.token IS NOT NULL AND sa.token <> ''
                   AND UPPER(sa.token) = UPPER($3)))
        ORDER BY sa.allocated_at DESC LIMIT 1`,
      [input.ownerId, input.registrationId, input.token],
    );
    if (res.rows[0]) return { floorName: res.rows[0].floor_name, zoneName: res.rows[0].zone_name };
    if (input.zoneId?.trim()) {
      const zone = await client.query<{ floor_name: string; zone_name: string; code: string }>(
        `SELECT f.name AS floor_name, z.name AS zone_name, z.code
           FROM zones z JOIN floors f ON f.id = z.floor_id
          WHERE z.id = $1 AND z.owner_id = $2 LIMIT 1`,
        [input.zoneId.trim(), input.ownerId],
      );
      const row = zone.rows[0];
      if (row && (!slotPrefix || row.code.toUpperCase() === slotPrefix.toUpperCase())) {
        return { floorName: row.floor_name, zoneName: row.zone_name };
      }
    }
    if (slotPrefix) {
      const zones = await client.query<{ floor_name: string; zone_name: string }>(
        `SELECT f.name AS floor_name, z.name AS zone_name
           FROM zones z JOIN floors f ON f.id = z.floor_id
          WHERE z.owner_id = $1 AND UPPER(z.code) = UPPER($2)
            AND ($3::text IS NULL OR LOWER(f.name) = LOWER($3))
          ORDER BY f.floor_order ASC, f.name ASC LIMIT 2`,
        [input.ownerId, slotPrefix, input.floorName?.trim() || null],
      );
      if (zones.rows.length === 1) {
        return { floorName: zones.rows[0].floor_name, zoneName: zones.rows[0].zone_name };
      }
    }
    return { floorName: null, zoneName: input.zoneName?.trim() || null };
  }

  async insertEntryLog(
    client: PoolClient,
    input: {
      registrationId: string | null;
      ownerId: string;
      token: string;
      vehicleNumber: string;
      vehicleType: string;
      packageType: 'Daily' | 'Monthly';
      floorName: string | null;
      zoneName: string | null;
      slotCode: string | null;
      entryBy: string;
      recordAmount?: number;
    },
  ): Promise<DbEntryExitRow> {
    const res = await client.query<DbEntryExitRow>(
      `INSERT INTO entry_exit_logs (
         registration_id, owner_id, token, vehicle_number, vehicle_type,
         package_type, floor_name, zone_name, slot_code, entry_time, status, entry_by, record_amount
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), 'Parked', $10, $11)
       RETURNING id, registration_id, owner_id, token, vehicle_number, vehicle_type,
                 package_type, floor_name, zone_name, slot_code, entry_time, exit_time, status,
                 NULL::text AS customer_name, NULL::text AS mobile_number, $11 AS amount`,
      [
        input.registrationId,
        input.ownerId,
        input.token,
        input.vehicleNumber,
        input.vehicleType,
        input.packageType,
        input.floorName,
        input.zoneName,
        input.slotCode,
        input.entryBy,
        input.recordAmount ?? 0,
      ],
    );
    return res.rows[0];
  }

  // Check-out closes the one parked row; it never creates a second movement record.
  async closeParkedLog(
    client: PoolClient,
    logId: string,
    exitBy: string,
  ): Promise<DbEntryExitRow | null> {
    const res = await client.query<DbEntryExitRow>(
      `UPDATE entry_exit_logs
          SET status = 'Exited', exit_time = NOW(), exit_by = $2
        WHERE id = $1 AND status = 'Parked'
        RETURNING id, registration_id, owner_id, token, vehicle_number, vehicle_type,
                  package_type, floor_name, zone_name, slot_code, entry_time, exit_time, status,
                  NULL::text AS customer_name, NULL::text AS mobile_number, 0 AS amount`,
      [logId, exitBy],
    );
    return res.rows[0] ?? null;
  }

  // Daily gate check-out ends the pass only in its last day; advance-renewed extra days stay Active for re-entry.
  async exitDailyRegistration(client: PoolClient, registrationId: string): Promise<void> {
    const res = await client.query<{ id: string }>(
      `UPDATE registrations SET status = 'Exited', assigned_slot = NULL
        WHERE id = $1 AND package_type = 'Daily' AND status IN ('Active', 'Expired')
          AND end_date <= NOW() + INTERVAL '1 day'
        RETURNING id`,
      [registrationId],
    );
    if (res.rows[0]) {
      await client.query(
        `DELETE FROM slot_allocations
          WHERE registration_id = $1 AND status IN ('OCCUPIED', 'RESERVED')`,
        [registrationId],
      );
    }
  }

  async insertAuditLog(
    client: PoolClient,
    userId: string,
    action: string,
    entityId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, 'entry_exit_logs', $3, $4::jsonb)`,
      [userId, action, entityId, JSON.stringify(details)],
    );
  }
  // Checkout releases only this pass's allocation (or its unlinked token row), never a same-plate allocation.
  async releaseSlotAllocations(
    client: PoolClient,
    ownerId: string,
    registrationId: string | null,
    token?: string | null,
    _vehicleNumber?: string | null,
  ): Promise<void> {
    await client.query(
      `DELETE FROM slot_allocations
        WHERE owner_id = $3::uuid
          AND status IN ('OCCUPIED', 'RESERVED')
          AND (
            ($1::uuid IS NOT NULL AND registration_id = $1::uuid)
            OR (registration_id IS NULL
                AND $2::text IS NOT NULL AND $2::text <> ''
                AND token IS NOT NULL AND token <> ''
                AND UPPER(token) = UPPER($2))
          )`,
      [registrationId, token ?? null, ownerId],
    );
  }
}
