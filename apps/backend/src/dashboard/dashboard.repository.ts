import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

@Injectable()
export class DashboardRepository {
  constructor(private readonly db: DatabaseService) {}

  async resolveOwnerId(userId: string): Promise<string | null> {
    const res = await this.db.query<{ owner_id: string | null }>(
      `SELECT owner_id FROM users WHERE id = $1`,
      [userId],
    );
    return res.rows[0]?.owner_id || null;
  }

  async getUserCounts(ownerId: string | null) {
    const res = await this.db.query<{
      owners: string;
      managers: string;
      guards: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE role = 'owner' AND status = 'active')::text AS owners,
         COUNT(*) FILTER (WHERE role = 'manager' AND status = 'active' AND (($1::uuid IS NOT NULL AND owner_id = $1) OR ($1::uuid IS NULL AND owner_id IN (SELECT id FROM users WHERE role = 'owner'))))::text AS managers,
         COUNT(*) FILTER (WHERE role = 'guard' AND status = 'active' AND (($1::uuid IS NOT NULL AND owner_id = $1) OR ($1::uuid IS NULL AND owner_id IN (SELECT id FROM users WHERE role = 'owner'))))::text AS guards
       FROM users`,
      [ownerId],
    );
    return res.rows[0];
  }

  // Dhaka calendar day is explicit; TIMESTAMPTZ columns convert before the date compare.
  async getRegistrationCounts(ownerId: string | null) {
    const res = await this.db.query<{
      total_members: string;
      active_subs: string;
      today_subs: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE (status = 'Active' AND end_date >= NOW())
                             OR (package_type = 'Monthly' AND status IN ('Active', 'Expired')
                                 AND end_date < NOW() AND end_date >= NOW() - INTERVAL '15 days'))::text AS total_members,
         COUNT(*) FILTER (WHERE status = 'Active' AND package_type = 'Monthly' AND start_date <= NOW() AND end_date >= NOW())::text AS active_subs,
         COUNT(*) FILTER (WHERE package_type = 'Monthly' AND (created_at AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_subs
       FROM registrations
       WHERE (($1::uuid IS NOT NULL AND owner_id = $1)
              OR ($1::uuid IS NULL AND owner_id IN (SELECT id FROM users WHERE role = 'owner')))`,
      [ownerId],
    );
    return res.rows[0];
  }

  // Super-admin scope is every real owner, so Today In/Out always equals the sum of all owners.
  async getEntryExitCounts(ownerId: string | null) {
    const res = await this.db.query<{
      today_in: string;
      today_out: string;
      currently_parked: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE (entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_in,
         COUNT(*) FILTER (WHERE status = 'Exited' AND (exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_out,
         COUNT(*) FILTER (WHERE status = 'Parked')::text AS currently_parked
       FROM entry_exit_logs
       WHERE (($1::uuid IS NOT NULL AND owner_id = $1)
              OR ($1::uuid IS NULL
                  AND owner_id IN (SELECT id FROM users WHERE role = 'owner')))`,
      [ownerId],
    );
    return res.rows[0];
  }

  async getParkingZoneStats(ownerId: string | null) {
    const res = await this.db.query<{
      total_slots: string;
      maintenance_slots: string;
    }>(
      `SELECT
         COALESCE(SUM(total_slots), 0)::text AS total_slots,
         COALESCE(SUM(CASE WHEN is_maintenance THEN total_slots ELSE 0 END), 0)::text AS maintenance_slots
       FROM zones
       WHERE (($1::uuid IS NOT NULL AND owner_id = $1)
              OR ($1::uuid IS NULL AND owner_id IN (SELECT id FROM users WHERE role = 'owner')))`,
      [ownerId],
    );
    return res.rows[0];
  }

  async getSlotAllocationStats(ownerId: string | null) {
    const res = await this.db.query<{
      occupied_alloc: string;
      maintenance_alloc: string;
    }>(
      // Occupied counts every unit of a multi-unit allocation, matching the parking area summary calculation.
      `SELECT
         (SELECT COUNT(*)::text FROM (
            SELECT DISTINCT sa.zone_id, u.unit
              FROM slot_allocations sa
              CROSS JOIN LATERAL generate_series(sa.start_unit, sa.start_unit + GREATEST(sa.unit_span, 1) - 1) AS u(unit)
             WHERE sa.status = 'OCCUPIED' AND (($1::uuid IS NOT NULL AND sa.owner_id = $1) OR ($1::uuid IS NULL AND sa.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
          ) occupied_units) AS occupied_alloc,
         (SELECT COUNT(*)::text FROM (
            SELECT DISTINCT sa.zone_id, u.unit
              FROM slot_allocations sa
              JOIN zones z ON z.id = sa.zone_id
              CROSS JOIN LATERAL generate_series(sa.start_unit, sa.start_unit + GREATEST(sa.unit_span, 1) - 1) AS u(unit)
             WHERE sa.status = 'MAINTENANCE' AND z.is_maintenance = FALSE
               AND (($1::uuid IS NOT NULL AND sa.owner_id = $1) OR ($1::uuid IS NULL AND sa.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
          ) maintenance_units) AS maintenance_alloc`,
      [ownerId],
    );
    return res.rows[0];
  }

  async getTodayRecords(ownerId: string | null) {
    const res = await this.db.query<{
      id: string;
      vehicle_number: string;
      customer_name: string | null;
      slot_code: string | null;
      entry_time: Date | string;
      exit_time: Date | string | null;
      entry_today: boolean;
      exit_today: boolean;
      status: 'Parked' | 'Exited';
      package_type: 'Daily' | 'Monthly';
    }>(
      // The 15-row cap covers today's movement only; every parked row stays after the daily reset.
      `WITH today_rows AS (
         SELECT e.id, COALESCE(e.exit_time, e.entry_time) AS sort_time
           FROM entry_exit_logs e
          WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
            AND ((e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date
                 OR (e.status = 'Exited' AND (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date))
          ORDER BY sort_time DESC
          LIMIT 15
       ),
       parked_rows AS (
         SELECT e.id, COALESCE(e.exit_time, e.entry_time) AS sort_time
           FROM entry_exit_logs e
          WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
            AND e.status = 'Parked'
       ),
       picked AS (
         SELECT id, sort_time FROM today_rows
         UNION
         SELECT id, sort_time FROM parked_rows
       )
       SELECT e.id,
              e.vehicle_number,
              COALESCE(r.customer_name, p.customer_name, 'Guest') AS customer_name,
              e.slot_code,
              e.entry_time,
              e.exit_time,
              ((e.entry_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date) AS entry_today,
              (e.status = 'Exited' AND (e.exit_time AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date) AS exit_today,
              e.status,
              e.package_type
         FROM picked
         JOIN entry_exit_logs e ON e.id = picked.id
         LEFT JOIN registrations r ON r.id = e.registration_id
         LEFT JOIN LATERAL (
           SELECT customer_name FROM payments WHERE token = e.token ORDER BY paid_at DESC LIMIT 1
         ) p ON TRUE
        ORDER BY picked.sort_time DESC`,
      [ownerId],
    );
    return res.rows;
  }

  // Live Activity merges real gate in/out events with real subscription and renew invoices.
  async getRecentActivities(ownerId: string | null) {
    const res = await this.db.query<{
      id: string;
      kind: 'in' | 'out' | 'subscription' | 'renew';
      token: string;
      vehicle_number: string;
      customer_name: string | null;
      package_type: 'Daily' | 'Monthly';
      slot_code: string | null;
      amount: string | null;
      payment_method: string | null;
      duration_days: number | null;
      event_time: Date | string;
    }>(
      `SELECT * FROM (
         SELECT 'in-' || e.id::text AS id, 'in' AS kind, e.token, e.vehicle_number,
                COALESCE(r.customer_name, p.customer_name, 'Customer') AS customer_name,
                e.package_type, e.slot_code, NULL::numeric AS amount,
                NULL::varchar AS payment_method, NULL::integer AS duration_days,
                e.entry_time AS event_time
           FROM entry_exit_logs e
           LEFT JOIN registrations r ON r.id = e.registration_id
           LEFT JOIN LATERAL (
             SELECT customer_name FROM payments WHERE token = e.token ORDER BY paid_at DESC LIMIT 1
           ) p ON TRUE
          WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
         UNION ALL
         SELECT 'out-' || e.id::text, 'out', e.token, e.vehicle_number,
                COALESCE(r.customer_name, p.customer_name, 'Customer'),
                e.package_type, e.slot_code, NULL, NULL, NULL, e.exit_time
           FROM entry_exit_logs e
           LEFT JOIN registrations r ON r.id = e.registration_id
           LEFT JOIN LATERAL (
             SELECT customer_name FROM payments WHERE token = e.token ORDER BY paid_at DESC LIMIT 1
           ) p ON TRUE
          WHERE (($1::uuid IS NOT NULL AND e.owner_id = $1) OR ($1::uuid IS NULL AND e.owner_id IN (SELECT id FROM users WHERE role = 'owner')))
            AND e.status = 'Exited' AND e.exit_time IS NOT NULL
         UNION ALL
         SELECT 'inv-' || i.id::text,
                CASE WHEN EXISTS (
                       SELECT 1 FROM invoices prev
                        WHERE prev.registration_id = i.registration_id
                          AND prev.issued_at < i.issued_at
                     ) THEN 'renew' ELSE 'subscription' END,
                i.token, i.vehicle_number, i.customer_name, i.package_type,
                i.assigned_slot, i.amount, i.payment_method, i.duration_days, i.issued_at
           FROM invoices i
           LEFT JOIN registrations r ON r.id = i.registration_id
          WHERE (($1::uuid IS NOT NULL AND (i.owner_id = $1 OR r.owner_id = $1)) OR ($1::uuid IS NULL AND COALESCE(i.owner_id, r.owner_id) IN (SELECT id FROM users WHERE role = 'owner')))
       ) events
       ORDER BY event_time DESC,
                CASE kind WHEN 'subscription' THEN 0 WHEN 'renew' THEN 1 WHEN 'out' THEN 2 ELSE 3 END
       LIMIT 6`,
      [ownerId],
    );
    return res.rows;
  }
}
