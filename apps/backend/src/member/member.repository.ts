import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';
import * as crypto from 'crypto';
import { DatabaseService } from '../database/database.service';
import { lockSlotAssignment, validateAssignedSlot } from '../common/slot-validation';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type { CreateMemberDto, CreateMemberInvoiceDto, RenewMemberDto, UpdateRegistrationSlotDto } from './member.dto';

export interface DbRegistrationRow {
  id: string;
  owner_id: string;
  created_by: string;
  serial_no: string | number;
  list_sl?: string | number | null;
  approved_by_name?: string | null;
  approved_by_role?: string | null;
  token: string;
  customer_name: string;
  mobile_number: string;
  vehicle_number: string;
  vehicle_type: string;
  vehicle_model: string | null;
  other_type_detail?: string | null;
  payment_method?: string | null;
  payment_status?: string | null;
  package_id: string | null;
  package_type: 'Daily' | 'Monthly';
  package_price: string | number;
  duration_days: number;
  start_date: Date | string;
  end_date: Date | string;
  assigned_slot: string | null;
  assigned_floor_name?: string | null;
  assigned_zone_name?: string | null;
  status: string;
  created_at: Date | string;
}

// Both the pool wrapper and a transaction client satisfy this query shape.
type QueryExecutor = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[]
  ): Promise<QueryResult<T>>;
};

export interface RegistrationListFilter {
  search?: string;
  packageType?: 'Daily' | 'Monthly';
  vehicleType?: string;
  status?: 'Active' | 'Expired';
}

@Injectable()
export class MemberRepository {
  constructor(private readonly db: DatabaseService) {}

  private registrationColumnsReady: Promise<void> | null = null;

  // schema.sql is not auto-run, so the other-type column and duplicate guards are added safely at first use.
  private ensureRegistrationColumns(): Promise<void> {
    if (!this.registrationColumnsReady) {
      this.registrationColumnsReady = (async () => {
        await this.db.query(
          `ALTER TABLE registrations ADD COLUMN IF NOT EXISTS other_type_detail VARCHAR(60)`
        );
        // Records amount is frozen at entry so a later price change never rewrites old records.
        await this.db.query(
          `ALTER TABLE entry_exit_logs ADD COLUMN IF NOT EXISTS record_amount NUMERIC(10, 2)`
        );
        await this.db.query(
          `UPDATE entry_exit_logs e SET record_amount = COALESCE(r.package_price, 0)
             FROM registrations r
            WHERE r.id = e.registration_id AND e.record_amount IS NULL`
        );
        try {
          await this.db.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS uq_registrations_active_vehicle
               ON registrations (owner_id, UPPER(vehicle_number)) WHERE status = 'Active'`
          );
          await this.db.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS uq_registrations_token_upper
               ON registrations (UPPER(token))`
          );
        } catch {
          // Old duplicate rows can block index creation; the backend checks below still block new duplicates.
        }
      })().catch((err) => {
        this.registrationColumnsReady = null;
        throw err;
      });
    }
    return this.registrationColumnsReady;
  }

  // Exactly one owner account means no real choice, so a super-admin registration uses that owner automatically.
  private async resolveSoleOwnerId(): Promise<string | undefined> {
    const res = await this.db.query<{ id: string }>(
      `SELECT id FROM users WHERE role = 'owner' ORDER BY created_at ASC LIMIT 2`
    );
    return res.rows.length === 1 ? res.rows[0].id : undefined;
  }

  // Owner scope is strict: staff without an owner, and super-admin with several owners but no pick, are rejected.
  private resolveOwnerId(caller: AuthUser, explicitOwnerId?: string): string {
    if (caller.role === 'owner') return caller.sub;
    if (caller.role === 'super-admin') {
      const clean = explicitOwnerId?.trim();
      if (clean) return clean;
      throw new BadRequestException(
        'Super-admin must specify ownerId: a registration cannot be assigned to a guessed owner.'
      );
    }
    if (caller.ownerId) return caller.ownerId;
    throw new ForbiddenException('Your account has no owner assigned, so this action is blocked.');
  }

  // No floor or no zone for this owner means no registration, renew or invoice can be created.
  private async assertFloorAndZoneExists(
    executor: QueryExecutor,
    ownerId: string,
  ): Promise<void> {
    const res = await executor.query<{ has_floor: boolean; has_zone: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM floors WHERE owner_id = $1) AS has_floor,
              EXISTS (
                SELECT 1 FROM zones z
                  JOIN floors f ON f.id = z.floor_id
                 WHERE z.owner_id = $1 AND f.owner_id = $1
              ) AS has_zone`,
      [ownerId],
    );
    if (!res.rows[0]?.has_floor || !res.rows[0]?.has_zone) {
      throw new BadRequestException('Create a floor and zone first');
    }
  }

  // Price always comes from the matching active package; a missing package rejects instead of trusting the client amount.
  private async resolvePackageAndPrice(
    executor: QueryExecutor,
    vehicleType: string,
    planType: 'daily' | 'monthly',
    months: number,
    ownerId: string
  ): Promise<{ packageId: string; verifiedPrice: number }> {
    const res = await executor.query<{
      id: string;
      owner_id: string | null;
      package_name: string;
      daily_price: string;
      monthly_price: string;
      discount_percent: string;
    }>(
      `SELECT id, owner_id, package_name, daily_price, monthly_price, discount_percent
         FROM packages
        WHERE LOWER(BTRIM(vehicle_type)) = LOWER(BTRIM($1))
          AND is_active = TRUE
          AND (owner_id IS NULL OR owner_id = $2)
        ORDER BY created_at ASC, id ASC`,
      [vehicleType, ownerId]
    );
    // Owner package wins over global, but duplicates inside one scope never pick a price silently.
    const ownScope = res.rows.filter((row) => row.owner_id === ownerId);
    const scopeRows = ownScope.length ? ownScope : res.rows;
    if (scopeRows.length > 1) {
      throw new ConflictException(
        `More than one active package exists for vehicle type "${vehicleType}" (${scopeRows.map((r) => r.package_name).join(', ')}). Deactivate the extra package first, then register or renew.`
      );
    }
    const pkg = scopeRows[0];
    if (!pkg) {
      throw new BadRequestException(
        `No active package found for vehicle type "${vehicleType}". Create or activate that package first.`
      );
    }
    if (planType === 'daily') {
      return { packageId: pkg.id, verifiedPrice: Math.max(0, Number(pkg.daily_price) || 0) };
    }
    const monthly = Number(pkg.monthly_price) || 0;
    const discount = Number(pkg.discount_percent) || 0;
    const effectiveMonthly = Math.max(0, Math.round(monthly * (1 - discount / 100)));
    return {
      packageId: pkg.id,
      verifiedPrice: effectiveMonthly * Math.max(1, months),
    };
  }

  // Park-first allocation joins its registration here, and takes the server TN token.
  private async linkAllocation(
    client: QueryExecutor,
    registration: DbRegistrationRow,
    allocationId?: string,
  ): Promise<void> {
    if (allocationId?.trim()) {
      const linked = await client.query(
        `UPDATE slot_allocations
            SET registration_id = $1, token = $2
          WHERE id = $3 AND owner_id = $4 AND status = 'OCCUPIED'
            AND UPPER(vehicle_number) = UPPER($5)
            AND (registration_id IS NULL OR registration_id = $1)`,
        [
          registration.id,
          registration.token,
          allocationId.trim(),
          registration.owner_id,
          registration.vehicle_number,
        ],
      );
      if (!linked.rowCount) {
        throw new ConflictException(
          'The parked slot could not be linked to this registration. Exit the slot and register again.',
        );
      }
      return;
    }
    // Older clients send no allocation id: link the unlinked occupied slot for this plate.
    await client.query(
      `UPDATE slot_allocations SET registration_id = $1, token = $2
        WHERE id = (
          SELECT id FROM slot_allocations
           WHERE owner_id = $3 AND status = 'OCCUPIED'
             AND registration_id IS NULL
             AND UPPER(vehicle_number) = UPPER($4)
             AND ($5::text IS NULL OR UPPER(slot_code) = UPPER($5))
           ORDER BY allocated_at DESC LIMIT 1
        )`,
      [
        registration.id,
        registration.token,
        registration.owner_id,
        registration.vehicle_number,
        registration.assigned_slot,
      ],
    );
  }

  // List SL is the row position in the full active (serial asc) or expired (serial desc) list, so search never renumbers it.
  private listSlSql(scopeAllOwners: boolean): string {
    return this.listSlSqlFor(scopeAllOwners ? 'TRUE' : 'r2.owner_id = r.owner_id');
  }

  // Same list position with a caller-built scope, used by the public pass where the invoice issuer sets the scope.
  private listSlSqlFor(scope: string): string {
    return `(SELECT COUNT(*) + 1 FROM registrations r2
      WHERE ${scope} AND r2.status = r.status
        AND ((r2.status = 'Active' AND r2.end_date >= NOW()) OR (r2.status = 'Expired' AND r2.package_type = 'Monthly' AND r2.end_date >= NOW() - INTERVAL '15 days'))
        AND CASE WHEN r.status = 'Expired'
          THEN (r2.serial_no > r.serial_no OR (r2.serial_no = r.serial_no AND (r2.created_at > r.created_at OR (r2.created_at = r.created_at AND r2.id < r.id))))
          ELSE (r2.serial_no < r.serial_no OR (r2.serial_no = r.serial_no AND (r2.created_at > r.created_at OR (r2.created_at = r.created_at AND r2.id < r.id))))
        END)`;
  }

  // Invoice rows carry the real list SL and the creator name/role, never a hardcoded super-admin.
  private async enrichInvoiceRow(
    row: DbRegistrationRow,
    scopeAllOwners: boolean,
    executor: QueryExecutor = this.db,
    approvedByUserId?: string | null,
  ): Promise<DbRegistrationRow> {
    const res = await executor.query<{
      list_sl: string | number | null;
      approved_by_name: string | null;
      approved_by_role: string | null;
    }>(
      `SELECT ${this.listSlSql(scopeAllOwners)} AS list_sl,
              u.full_name AS approved_by_name,
              u.role AS approved_by_role
         FROM registrations r
         LEFT JOIN users u ON u.id = $2
        WHERE r.id = $1
        LIMIT 1`,
      [row.id, approvedByUserId || row.created_by || null],
    );
    const extra = res.rows[0];
    if (extra) {
      if (row.status === 'Active' || row.status === 'Expired') row.list_sl = extra.list_sl;
      row.approved_by_name = extra.approved_by_name;
      row.approved_by_role = extra.approved_by_role;
    }
    return row;
  }

  // One shared filter WHERE for the registrations list and its total.
  private registrationFilter(
    filter: RegistrationListFilter,
    startParam: number,
    scopeAllOwners = false,
  ): { where: string; params: unknown[] } {
    const where: string[] = [];
    const params: unknown[] = [];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      where.push(clause.replace('?', `$${startParam + params.length - 1}`));
    };
    if (filter.search) {
      const like = `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
      params.push(like);
      const n = `$${startParam + params.length - 1}`;
      // A #N search means the displayed list SL, exactly that row, never the hidden DB serial.
      const slMatch = /^#(\d+)$/.exec(filter.search.trim());
      let slClause = `('#' || (${this.listSlSql(scopeAllOwners)})::text) ILIKE ${n} ESCAPE '\\'`;
      if (slMatch) {
        params.push(Number(slMatch[1]));
        slClause = `(${this.listSlSql(scopeAllOwners)}) = $${startParam + params.length - 1}`;
      }
      const compact = filter.search.replace(/[^a-zA-Z0-9]/g, '');
      let compactClause = '';
      if (compact.length >= 2) {
        params.push(`%${compact}%`);
        const c = `$${startParam + params.length - 1}`;
        compactClause = ` OR regexp_replace(r.token, '[^a-zA-Z0-9]', '', 'g') ILIKE ${c}` +
          ` OR regexp_replace(r.vehicle_number, '[^a-zA-Z0-9]', '', 'g') ILIKE ${c}`;
      }
      where.push(
        `(r.token ILIKE ${n} ESCAPE '\\' OR r.vehicle_number ILIKE ${n} ESCAPE '\\'` +
          ` OR r.customer_name ILIKE ${n} ESCAPE '\\' OR r.mobile_number ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.assigned_slot, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR r.vehicle_type ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.other_type_detail, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR ${slClause}${compactClause})`,
      );
    }
    if (filter.packageType) add('r.package_type = ?', filter.packageType);
    if (filter.vehicleType) {
      params.push(filter.vehicleType);
      const n = `$${startParam + params.length - 1}`;
      where.push(
        `(LOWER(r.vehicle_type) = LOWER(${n}) OR LOWER(COALESCE(r.other_type_detail, '')) = LOWER(${n}))`,
      );
    }
    if (filter.status) add('r.status = ?', filter.status);
    return { where: where.length ? ` AND ${where.join(' AND ')}` : '', params };
  }

  async findAllRegistrations(
    caller: AuthUser,
    limit = 100,
    offset = 0,
    filter: RegistrationListFilter = {},
  ): Promise<DbRegistrationRow[]> {
    await this.ensureRegistrationColumns();
    // Auto-expire past-due Daily and Monthly passes alike on the server.
    await this.db.query(
      `UPDATE registrations
          SET status = 'Expired'
        WHERE status = 'Active'
          AND end_date < NOW()`
    );

    // The latest payment row carries the real method/status, so bKash never shows as Cash.
    const selectWithPayment = `
      SELECT r.*, p.payment_method, p.payment_status,
             loc.assigned_floor_name, loc.assigned_zone_name,
             ${this.listSlSql(caller.role === 'super-admin')} AS list_sl,
             cu.full_name AS approved_by_name,
             cu.role AS approved_by_role
        FROM registrations r
        LEFT JOIN users cu ON cu.id = r.created_by
        LEFT JOIN LATERAL (
          SELECT payment_method, payment_status FROM payments
           WHERE registration_id = r.id ORDER BY paid_at DESC LIMIT 1
        ) p ON TRUE
        LEFT JOIN LATERAL (
          SELECT f.name AS assigned_floor_name, z.name AS assigned_zone_name
            FROM slot_allocations sa
            JOIN zones z ON z.id = sa.zone_id
            JOIN floors f ON f.id = z.floor_id
           WHERE sa.owner_id = r.owner_id
             AND (sa.registration_id = r.id
                  OR (sa.registration_id IS NULL AND sa.token IS NOT NULL AND sa.token <> ''
                      AND UPPER(sa.token) = UPPER(r.token)))
           ORDER BY CASE WHEN sa.status IN ('OCCUPIED', 'RESERVED') THEN 0 ELSE 1 END,
                    sa.allocated_at DESC
           LIMIT 1
        ) loc ON TRUE`;

    // List-only: expired Daily leaves subscriptions (records+DB keep it), expired Monthly stays 15 days for renew.
    const visibleInSubscriptions = `(r.status = 'Active' OR (r.status = 'Expired' AND r.package_type = 'Monthly' AND r.end_date >= NOW() - INTERVAL '15 days'))`;
    if (caller.role === 'super-admin') {
      const f = this.registrationFilter(filter, 3, true);
      const res = await this.db.query<DbRegistrationRow>(
        `${selectWithPayment}
         WHERE ${visibleInSubscriptions}${f.where}
         ORDER BY r.created_at DESC
         LIMIT $1 OFFSET $2`,
        [limit, offset, ...f.params],
      );
      return res.rows;
    }
    const ownerId = this.resolveOwnerId(caller);
    const f = this.registrationFilter(filter, 4);
    const res = await this.db.query<DbRegistrationRow>(
      `${selectWithPayment}
       WHERE r.owner_id = $1 AND ${visibleInSubscriptions}${f.where}
       ORDER BY r.created_at DESC
       LIMIT $2 OFFSET $3`,
      [ownerId, limit, offset, ...f.params],
    );
    return res.rows;
  }

  // Full visible total beside the page, with the same scope and expiry window as the list.
  async countRegistrations(
    caller: AuthUser,
    filter: RegistrationListFilter = {},
  ): Promise<number> {
    await this.db.query(
      `UPDATE registrations SET status = 'Expired'
        WHERE status = 'Active' AND end_date < NOW()`
    );
    const visibleInSubscriptions = `(r.status = 'Active' OR (r.status = 'Expired' AND r.package_type = 'Monthly' AND r.end_date >= NOW() - INTERVAL '15 days'))`;
    if (caller.role === 'super-admin') {
      const f = this.registrationFilter(filter, 1, true);
      const res = await this.db.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM registrations r WHERE ${visibleInSubscriptions}${f.where}`,
        f.params,
      );
      return Number(res.rows[0]?.total || 0);
    }
    const f = this.registrationFilter(filter, 2);
    const res = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM registrations r
        WHERE r.owner_id = $1 AND ${visibleInSubscriptions}${f.where}`,
      [this.resolveOwnerId(caller), ...f.params],
    );
    return Number(res.rows[0]?.total || 0);
  }

  // Refund search covers every status; exact token/plate sorts before partial matches.
  async searchRegistrations(caller: AuthUser, query: string): Promise<DbRegistrationRow[]> {
    await this.ensureRegistrationColumns();
    // Refund search shows the real status even when nobody opened the subscriptions list first.
    await this.db.query(
      `UPDATE registrations SET status = 'Expired'
        WHERE status = 'Active' AND end_date < NOW()`
    );
    const q = query.trim();
    if (q.length < 2) return [];
    const ownerId = caller.role === 'super-admin' ? null : this.resolveOwnerId(caller);
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const res = await this.db.query<DbRegistrationRow>(
      `SELECT r.*, p.payment_method, p.payment_status,
              loc.assigned_floor_name, loc.assigned_zone_name,
              COALESCE(p.amount, r.package_price) AS package_price,
              ${this.listSlSql(caller.role === 'super-admin')} AS list_sl,
              cu.full_name AS approved_by_name,
              cu.role AS approved_by_role
         FROM registrations r
         LEFT JOIN users cu ON cu.id = r.created_by
         LEFT JOIN LATERAL (
           SELECT payment_method, payment_status, amount FROM payments
            WHERE registration_id = r.id ORDER BY paid_at DESC LIMIT 1
         ) p ON TRUE
        LEFT JOIN LATERAL (
           SELECT f.name AS assigned_floor_name, z.name AS assigned_zone_name
             FROM slot_allocations sa
             JOIN zones z ON z.id = sa.zone_id
             JOIN floors f ON f.id = z.floor_id
            WHERE sa.owner_id = r.owner_id
              AND (sa.registration_id = r.id
                   OR (sa.registration_id IS NULL AND sa.token IS NOT NULL AND sa.token <> ''
                       AND UPPER(sa.token) = UPPER(r.token)))
            ORDER BY CASE WHEN sa.status IN ('OCCUPIED', 'RESERVED') THEN 0 ELSE 1 END,
                     sa.allocated_at DESC
            LIMIT 1
         ) loc ON TRUE
        WHERE ($1::uuid IS NULL OR r.owner_id = $1)
          AND (UPPER(r.token) = UPPER($2) OR UPPER(r.vehicle_number) = UPPER($2)
               OR r.token ILIKE $3 ESCAPE '\\' OR r.vehicle_number ILIKE $3 ESCAPE '\\')
        ORDER BY CASE WHEN UPPER(r.token) = UPPER($2) OR UPPER(r.vehicle_number) = UPPER($2)
                      THEN 0 ELSE 1 END,
                 r.created_at DESC
        LIMIT 10`,
      [ownerId, q, like],
    );
    return res.rows;
  }

  // A parked gate row means this vehicle is already inside and cannot enter again.
  private async findParkedVehicle(executor: QueryExecutor, ownerId: string, vehicleNumber: string, gateToken: string) {
    const res = await executor.query<{ vehicle_number: string; slot_code: string | null }>(
      `SELECT vehicle_number, slot_code FROM entry_exit_logs
        WHERE owner_id = $1 AND status = 'Parked'
          AND (UPPER(vehicle_number) = UPPER($2) OR UPPER(token) = UPPER($3))
        LIMIT 1`,
      [ownerId, vehicleNumber, gateToken],
    );
    return res.rows[0] ?? null;
  }

  // The allocation's zone and floor are the real location; a slot code alone is used only when it names one zone.
  private async resolveAssignedLocation(
    executor: QueryExecutor,
    row: DbRegistrationRow,
  ): Promise<void> {
    const alloc = await executor.query<{ floor_name: string; zone_name: string }>(
      `SELECT f.name AS floor_name, z.name AS zone_name
         FROM slot_allocations sa
         JOIN zones z ON z.id = sa.zone_id
         JOIN floors f ON f.id = z.floor_id
        WHERE sa.owner_id = $1
          AND (sa.registration_id = $2
               OR (sa.registration_id IS NULL AND sa.token IS NOT NULL AND sa.token <> ''
                   AND UPPER(sa.token) = UPPER($3)))
        ORDER BY CASE WHEN sa.status IN ('OCCUPIED', 'RESERVED') THEN 0 ELSE 1 END,
                 sa.allocated_at DESC
        LIMIT 1`,
      [row.owner_id, row.id, row.token],
    );
    if (alloc.rows[0]) {
      row.assigned_floor_name = alloc.rows[0].floor_name;
      row.assigned_zone_name = alloc.rows[0].zone_name;
      return;
    }
    const prefix = row.assigned_slot?.split('-')[0]?.trim();
    if (!prefix) return;
    const zones = await executor.query<{ floor_name: string; zone_name: string }>(
      `SELECT f.name AS floor_name, z.name AS zone_name
         FROM zones z JOIN floors f ON f.id = z.floor_id
        WHERE z.owner_id = $1 AND UPPER(z.code) = UPPER($2)
        LIMIT 2`,
      [row.owner_id, prefix],
    );
    if (zones.rows.length === 1) {
      row.assigned_floor_name = zones.rows[0].floor_name;
      row.assigned_zone_name = zones.rows[0].zone_name;
    }
  }

  // Registration or renew is the first entry, so the gate log opens with the pass and its real floor.
  private async insertFirstEntry(executor: QueryExecutor, row: DbRegistrationRow, caller: AuthUser): Promise<void> {
    await this.resolveAssignedLocation(executor, row);
    // A future-start pass is not parked yet; its first entry happens at the gate on the start date.
    if (row.start_date && new Date(row.start_date).getTime() > Date.now()) return;
    await executor.query(
      `INSERT INTO entry_exit_logs (
         registration_id, owner_id, token, vehicle_number, vehicle_type,
         package_type, floor_name, zone_name, slot_code, entry_time, status, entry_by, record_amount
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), 'Parked', $10, $11)
       ON CONFLICT (registration_id) WHERE registration_id IS NOT NULL AND status = 'Parked'
       DO UPDATE SET floor_name = COALESCE(EXCLUDED.floor_name, entry_exit_logs.floor_name),
                     zone_name = COALESCE(EXCLUDED.zone_name, entry_exit_logs.zone_name),
                     slot_code = COALESCE(EXCLUDED.slot_code, entry_exit_logs.slot_code)`,
      [
        row.id,
        row.owner_id,
        row.token,
        row.vehicle_number,
        row.vehicle_type,
        row.package_type,
        row.assigned_floor_name || null,
        row.assigned_zone_name || null,
        row.assigned_slot,
        caller.sub,
        Number(row.package_price) || 0,
      ],
    );
  }

  // One create saves registration, payment, invoice and first entry in a single transaction.
  async createRegistration(
    dto: CreateMemberDto,
    caller: AuthUser
  ): Promise<DbRegistrationRow> {
    await this.ensureRegistrationColumns();
    const explicitOwnerId =
      dto.ownerId?.trim() ||
      (caller.role === 'super-admin' ? await this.resolveSoleOwnerId() : undefined);
    const ownerId = this.resolveOwnerId(caller, explicitOwnerId);
    const planType: 'daily' | 'monthly' =
      (dto.planType || dto.packageType || 'monthly').toLowerCase() === 'daily'
        ? 'daily'
        : 'monthly';
    const months = Math.max(1, Math.round(Number(dto.durationMonths) || 1));
    const packageType = planType === 'monthly' ? 'Monthly' : 'Daily';
    const durationDays = packageType === 'Monthly' ? months * 30 : 1;
    const customerName = (dto.customerName || dto.ownerName || '').trim();
    const mobileNumber = (dto.mobileNumber || dto.phone || '').trim();
    let vehicleNumber = (dto.vehicleNumber || dto.plateNumber || '').trim().toUpperCase();
    let assignedSlot: string | null = dto.assignedSlot?.trim() || dto.slotId?.trim() || null;
    const otherTypeDetail = dto.otherTypeDetail?.trim() || null;
    const vehicleModel = dto.vehicleModel?.trim() || null;
    // Other vehicles price by their real type (Truck/CNG/...), never by the client amount.
    const pricingVehicleType =
      dto.vehicleType.toLowerCase() === 'other' && otherTypeDetail
        ? otherTypeDetail
        : dto.vehicleType;
    // Selected start date is honored; end is start + duration days, matching the summary.
    const startDate = dto.startDate ? new Date(dto.startDate) : new Date();
    if (isNaN(startDate.getTime())) {
      throw new BadRequestException('Start date is invalid.');
    }
    const endDate = new Date(startDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
    if (endDate.getTime() <= Date.now()) {
      throw new BadRequestException('Start date is too old: this pass would already be expired.');
    }
    // Start date stays near today (Dhaka calendar): at most 1 day back, at most 31 days ahead for an upcoming pass.
    const dhakaDay = (d: Date) => new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(d);
    const startDay = /^\d{4}-\d{2}-\d{2}/.test(dto.startDate || '')
      ? (dto.startDate as string).slice(0, 10)
      : dhakaDay(startDate);
    const todayDay = dhakaDay(new Date());
    const dayDiff = Math.round(
      (Date.parse(`${startDay}T00:00:00Z`) - Date.parse(`${todayDay}T00:00:00Z`)) / 86400000,
    );
    if (dayDiff < -1) {
      throw new BadRequestException('Start date cannot be more than 1 day in the past. Pick today or a future date.');
    }
    if (dayDiff > 31) {
      throw new BadRequestException('Start date cannot be more than 31 days ahead. Pick a nearer start date.');
    }

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      // Serializing creates per owner keeps serial numbers and duplicate checks race-free.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `reg-create:${ownerId}`,
      ]);

      if (caller.role === 'super-admin') {
        const ownerRes = await client.query<{ id: string }>(
          `SELECT id FROM users WHERE id = $1 AND role = 'owner' LIMIT 1`,
          [ownerId]
        );
        if (!ownerRes.rows[0]) {
          throw new BadRequestException('ownerId does not match an existing owner account.');
        }
      }

      await this.assertFloorAndZoneExists(client, ownerId);

      const { packageId, verifiedPrice: price } = await this.resolvePackageAndPrice(
        client,
        pricingVehicleType,
        planType,
        months,
        ownerId
      );

      // Past-due passes expire here too, so a stale Active row never blocks a fresh registration.
      await client.query(
        `UPDATE registrations SET status = 'Expired'
          WHERE owner_id = $1 AND UPPER(vehicle_number) = UPPER($2)
            AND status = 'Active' AND end_date < NOW()`,
        [ownerId, vehicleNumber]
      );
      // One active pass per vehicle per owner: a second registration is a conflict, not a second payment.
      const duplicate = await client.query<{ token: string }>(
        `SELECT token FROM registrations
          WHERE owner_id = $1 AND UPPER(vehicle_number) = UPPER($2)
            AND status = 'Active' AND end_date >= NOW()
          LIMIT 1`,
        [ownerId, vehicleNumber]
      );
      if (duplicate.rows[0]) {
        throw new ConflictException(
          `Vehicle "${vehicleNumber}" already has an active pass (Token: ${duplicate.rows[0].token}). Renew that pass instead of registering again.`
        );
      }

      // New tokens: TN- plus 6 digits, as before; older alphanumeric tokens still match exactly at gate and QR verify.
      let token = '';
      for (let attempt = 0; !token && attempt < 10; attempt++) {
        const candidate =
          attempt === 0 && /^TN-\d{6}$/.test(dto.customToken ?? '')
            ? dto.customToken!
            : `TN-${crypto.randomInt(100000, 1000000)}`;
        const taken = await client.query<{ id: string }>(
          `SELECT id FROM registrations WHERE UPPER(token) = UPPER($1) LIMIT 1`,
          [candidate]
        );
        if (!taken.rows[0]) token = candidate;
      }
      if (!token) {
        throw new ConflictException('Could not generate a unique token, please try again.');
      }

      // Cycles have no plate: the single TN token is also the vehicle number.
      if (dto.vehicleType === 'Cycle') vehicleNumber = token;

      // An already parked vehicle cannot register or enter again before check-out.
      const parked = await this.findParkedVehicle(client, ownerId, vehicleNumber, token);
      if (parked) {
        throw new ConflictException(
          `Vehicle "${parked.vehicle_number}" is already parked (Slot: ${parked.slot_code || 'Dynamic'}). Check out first, then register or check in again.`,
        );
      }

      // The slot must be a real free zone unit for this owner, never client-invented text like Z-99.
      await lockSlotAssignment(client, ownerId);
      assignedSlot = await validateAssignedSlot(client, {
        ownerId,
        rawSlot: assignedSlot,
        vehicleNumber,
        vehicleType: pricingVehicleType,
        allocationId: dto.allocationId,
        packageType,
      });

      const serialRes = await client.query<{ next_serial: string }>(
        `SELECT COALESCE(MAX(serial_no), 0) + 1 AS next_serial FROM registrations WHERE owner_id = $1`,
        [ownerId]
      );
      const serialNo = Number(serialRes.rows[0]?.next_serial || 1);

      const res = await client.query<DbRegistrationRow>(
        `INSERT INTO registrations (
          owner_id, created_by, serial_no, token,
          customer_name, mobile_number, vehicle_number, vehicle_type,
          vehicle_model, other_type_detail,
          package_id, package_type, package_price, duration_days,
          start_date, end_date, assigned_slot, status
        ) VALUES (
          $1, $2, $3, $4,
          $5, $6, $7, $8,
          $9, $10,
          $11, $12, $13, $14,
          $16, $17, $15, 'Active'
        )
        RETURNING *`,
        [
          ownerId,
          caller.sub,
          serialNo,
          token,
          customerName,
          mobileNumber,
          vehicleNumber,
          dto.vehicleType,
          vehicleModel,
          otherTypeDetail,
          packageId,
          packageType,
          price,
          durationDays,
          assignedSlot,
          startDate,
          endDate,
        ]
      );
      const registration = res.rows[0];

      if (price > 0) {
        await client.query(
          `INSERT INTO payments (
            registration_id, owner_id, token, customer_name, vehicle_number,
            package_type, amount, payment_method, transaction_id, payment_status, collected_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Paid', $10)`,
          [
            registration.id,
            ownerId,
            registration.token,
            registration.customer_name,
            registration.vehicle_number,
            packageType,
            price,
            dto.paymentMethod || 'Cash',
            dto.transactionId?.trim() || null,
            caller.sub,
          ]
        );
      }

      await this.insertInvoice(
        {
          registrationId: registration.id,
          ownerId,
          token: registration.token,
          customerName: registration.customer_name,
          mobileNumber: registration.mobile_number,
          vehicleNumber: registration.vehicle_number,
          vehicleType: registration.vehicle_type,
          packageType,
          durationDays,
          amount: price,
          paymentMethod: dto.paymentMethod || 'Cash',
          transactionId: dto.transactionId?.trim() || null,
          assignedSlot: registration.assigned_slot || null,
          issuedBy: caller.sub,
        },
        client
      );
      await this.linkAllocation(client, registration, dto.allocationId);
      // First entry opens at registration; later entries use the token at the gate.
      await this.insertFirstEntry(client, registration, caller);

      await this.enrichInvoiceRow(registration, caller.role === 'super-admin', client, caller.sub);
      await client.query('COMMIT');
      registration.payment_method = dto.paymentMethod || 'Cash';
      registration.payment_status = 'Paid';
      return registration;
    } catch (err) {
      await client.query('ROLLBACK');
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(
          `Vehicle "${vehicleNumber}" or its token is already registered. Renew the existing pass instead.`
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // Renew extends from the remaining days, keeps Daily daily, and never resurrects an exited pass.
  async renewRegistration(
    id: string,
    dto: RenewMemberDto,
    caller: AuthUser
  ): Promise<DbRegistrationRow | null> {
    if (!this.isUuid(id)) return null;
    await this.ensureRegistrationColumns();
    const ownerId = caller.role === 'super-admin' ? null : this.resolveOwnerId(caller);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const existingRes = await client.query<DbRegistrationRow>(
        `SELECT * FROM registrations
          WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2)
          LIMIT 1 FOR UPDATE`,
        [id, ownerId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        await client.query('ROLLBACK');
        return null;
      }
      // Guard renews an expired pass only; extending an Active pass is a manage-role action.
      if (
        caller.role === 'guard' &&
        existing.status === 'Active' &&
        new Date(existing.end_date).getTime() > Date.now()
      ) {
        throw new ForbiddenException('Guards can renew an expired pass only, not extend an active pass.');
      }
      if (existing.status === 'Exited' || existing.status === 'Cancelled') {
        throw new ConflictException(
          `This pass is ${existing.status} and cannot be renewed. Register the vehicle again.`
        );
      }
      await this.assertFloorAndZoneExists(client, existing.owner_id);
      // Renew shares the create lock, then re-checks: an old expired pass never revives beside a newer active pass.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `reg-create:${existing.owner_id}`,
      ]);
      await client.query(
        `UPDATE registrations SET status = 'Expired'
          WHERE owner_id = $1 AND UPPER(vehicle_number) = UPPER($2)
            AND status = 'Active' AND end_date < NOW() AND id <> $3`,
        [existing.owner_id, existing.vehicle_number, existing.id]
      );
      const duplicate = await client.query<{ token: string }>(
        `SELECT token FROM registrations
          WHERE owner_id = $1 AND UPPER(vehicle_number) = UPPER($2)
            AND status = 'Active' AND end_date >= NOW() AND id <> $3
          LIMIT 1`,
        [existing.owner_id, existing.vehicle_number, existing.id]
      );
      if (duplicate.rows[0]) {
        throw new ConflictException(
          `Vehicle "${existing.vehicle_number}" already has another active pass (Token: ${duplicate.rows[0].token}). Renew that pass instead of this old one.`
        );
      }

      const planType: 'daily' | 'monthly' = dto.packageType
        ? dto.packageType.toLowerCase() === 'daily'
          ? 'daily'
          : 'monthly'
        : existing.package_type === 'Daily'
          ? 'daily'
          : 'monthly';
      const packageType = planType === 'monthly' ? 'Monthly' : 'Daily';
      const months = planType === 'monthly' ? Math.max(1, Math.round(Number(dto.months) || 1)) : 1;
      const durationDays = planType === 'monthly' ? months * 30 : 1;
      const pricingVehicleType =
        existing.vehicle_type.toLowerCase() === 'other' && existing.other_type_detail
          ? existing.other_type_detail
          : existing.vehicle_type;
      const { packageId, verifiedPrice: price } = await this.resolvePackageAndPrice(
        client,
        pricingVehicleType,
        planType,
        months,
        existing.owner_id
      );

      // A same-amount payment seconds ago is a double submit, not a second renewal.
      if (price > 0) {
        const recent = await client.query<{ id: string }>(
          `SELECT id FROM payments
            WHERE registration_id = $1 AND amount = $2 AND payment_method = $3
              AND paid_at > NOW() - INTERVAL '5 seconds'
            LIMIT 1`,
          [existing.id, price, dto.paymentMethod || 'Cash']
        );
        if (recent.rows[0]) {
          throw new ConflictException(
            'A payment of the same amount was just recorded for this pass, so this renew was not applied again. Wait a few seconds and check the pass before renewing again.'
          );
        }
      }

      // Renew keeps or changes the slot only when that slot is real and free for this owner.
      await lockSlotAssignment(client, existing.owner_id);
      const validatedSlot = await validateAssignedSlot(client, {
        ownerId: existing.owner_id,
        rawSlot: dto.assignedSlot?.trim() || existing.assigned_slot,
        vehicleNumber: existing.vehicle_number,
        vehicleType:
          existing.vehicle_type.toLowerCase() === 'other' && existing.other_type_detail
            ? existing.other_type_detail
            : existing.vehicle_type,
        excludeRegistrationId: existing.id,
        allocationId: dto.allocationId,
        packageType,
        existingSlot: packageType === existing.package_type ? existing.assigned_slot : null,
      });

      const now = new Date();
      const existingEnd = existing.end_date ? new Date(existing.end_date) : now;
      const hasRemaining = existing.status === 'Active' && existingEnd.getTime() > now.getTime();
      const startDate = hasRemaining && existing.start_date ? new Date(existing.start_date) : now;
      const baseDate = hasRemaining ? existingEnd : now;
      const endDate = new Date(baseDate.getTime() + durationDays * 24 * 60 * 60 * 1000);
      const totalDurationDays = Math.max(
        1,
        Math.round((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000))
      );

      const res = await client.query<DbRegistrationRow>(
        `UPDATE registrations
            SET status = 'Active',
                package_id = $1,
                package_type = $2,
                duration_days = $3,
                package_price = $4,
                start_date = $5,
                end_date = $6,
                assigned_slot = COALESCE($7, assigned_slot)
          WHERE id = $8
          RETURNING *`,
        [
          packageId,
          packageType,
          totalDurationDays,
          price,
          startDate,
          endDate,
          validatedSlot,
          existing.id,
        ]
      );
      const updated = res.rows[0];

      if (price > 0) {
        await client.query(
          `INSERT INTO payments (
            registration_id, owner_id, token, customer_name, vehicle_number,
            package_type, amount, payment_method, transaction_id, payment_status, collected_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Paid', $10)`,
          [
            updated.id,
            updated.owner_id,
            updated.token,
            updated.customer_name,
            updated.vehicle_number,
            packageType,
            price,
            dto.paymentMethod || 'Cash',
            dto.transactionId?.trim() || null,
            caller.sub,
          ]
        );
      }

      await this.insertInvoice(
        {
          registrationId: updated.id,
          ownerId: updated.owner_id,
          token: updated.token,
          customerName: updated.customer_name,
          mobileNumber: updated.mobile_number,
          vehicleNumber: updated.vehicle_number,
          vehicleType: updated.vehicle_type,
          packageType,
          durationDays,
          amount: price,
          paymentMethod: dto.paymentMethod || 'Cash',
          transactionId: dto.transactionId?.trim() || null,
          assignedSlot: updated.assigned_slot || null,
          issuedBy: caller.sub,
        },
        client
      );
      await this.linkAllocation(client, updated, dto.allocationId);
      // Renew re-enters only when the vehicle is not already parked inside.
      await this.insertFirstEntry(client, updated, caller);

      await this.enrichInvoiceRow(updated, caller.role === 'super-admin', client, caller.sub);
      await client.query('COMMIT');
      updated.payment_method = dto.paymentMethod || 'Cash';
      updated.payment_status = 'Paid';
      return updated;
    } catch (err) {
      await client.query('ROLLBACK');
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(
          'This vehicle already has another active pass. Renew that pass instead of this old one.'
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async updateRegistrationSlot(
    id: string,
    dto: UpdateRegistrationSlotDto,
    caller: AuthUser
  ): Promise<DbRegistrationRow | null> {
    if (!this.isUuid(id)) return null;
    const ownerId = caller.role === 'super-admin' ? null : this.resolveOwnerId(caller);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const existing = await client.query<DbRegistrationRow>(
        `SELECT * FROM registrations
          WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2) LIMIT 1 FOR UPDATE`,
        [id, ownerId]
      );
      const registration = existing.rows[0] ?? null;
      if (!registration) {
        await client.query('ROLLBACK');
        return null;
      }
      // Only a live Active pass takes a slot; expired passes renew first, exited/cancelled never revive a slot.
      if (registration.status !== 'Active' || new Date(registration.end_date).getTime() < Date.now()) {
        throw new ConflictException(
          `This pass is ${registration.status === 'Active' ? 'Expired' : registration.status}, so its slot cannot be changed. Renew the pass first.`
        );
      }
      // Same slot lock as create/renew/gate, inside the transaction, so two managers cannot take one slot.
      await lockSlotAssignment(client, registration.owner_id);
      const rawSlot = dto.assignedSlot.trim();
      const parkedAlloc = await client.query<{ slot_code: string }>(
        `SELECT slot_code FROM slot_allocations
          WHERE registration_id = $1 AND status IN ('OCCUPIED', 'RESERVED')
          LIMIT 1 FOR UPDATE`,
        [id]
      );
      if (!rawSlot) {
        if (parkedAlloc.rows[0]) {
          throw new ConflictException(
            `Vehicle is parked in slot ${parkedAlloc.rows[0].slot_code}. Check out first, then clear the slot.`
          );
        }
        const cleared = await client.query<DbRegistrationRow>(
          `UPDATE registrations SET assigned_slot = NULL WHERE id = $1 RETURNING *`,
          [id]
        );
        await client.query(
          `UPDATE entry_exit_logs SET slot_code = NULL
            WHERE registration_id = $1 AND status = 'Parked'`,
          [id]
        );
        await client.query('COMMIT');
        return cleared.rows[0] ?? null;
      }
      const slot = await validateAssignedSlot(client, {
        ownerId: registration.owner_id,
        rawSlot,
        vehicleNumber: registration.vehicle_number,
        vehicleType:
          registration.vehicle_type.toLowerCase() === 'other' && registration.other_type_detail
            ? registration.other_type_detail
            : registration.vehicle_type,
        excludeRegistrationId: id,
        packageType: registration.package_type,
        existingSlot: registration.assigned_slot,
      });
      if (!slot) {
        await client.query('ROLLBACK');
        return registration;
      }
      // A parked vehicle keeps its real allocation slot; registration and occupancy never split apart.
      if (parkedAlloc.rows[0]
        && parkedAlloc.rows[0].slot_code.toUpperCase() !== slot.toUpperCase()) {
        throw new ConflictException(
          `Vehicle is parked in slot ${parkedAlloc.rows[0].slot_code}. Check out first, then change the slot to ${slot}.`
        );
      }
      const res = await client.query<DbRegistrationRow>(
        `UPDATE registrations SET assigned_slot = $1 WHERE id = $2 RETURNING *`,
        [slot, id]
      );
      await client.query(
        `UPDATE slot_allocations SET slot_code = $1
          WHERE registration_id = $2 AND status IN ('OCCUPIED', 'RESERVED')`,
        [slot, id]
      );
      await client.query(
        `UPDATE entry_exit_logs SET slot_code = $1
          WHERE registration_id = $2 AND status = 'Parked'`,
        [slot, id]
      );
      await client.query('COMMIT');
      return res.rows[0] ?? null;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private isUuid(id: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  }

  // Exit keeps the row as history: status becomes Exited and the slot/entry are released.
  async exitRegistration(id: string, caller: AuthUser): Promise<DbRegistrationRow | null> {
    if (!this.isUuid(id)) return null;
    await this.ensureRegistrationColumns();
    const ownerId = caller.role === 'super-admin' ? null : this.resolveOwnerId(caller);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const res = await client.query<DbRegistrationRow>(
        `UPDATE registrations
         SET status = 'Exited', assigned_slot = NULL
         WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2) AND status <> 'Exited'
         RETURNING *`,
        [id, ownerId],
      );
      let row: DbRegistrationRow | null = res.rows[0] ?? null;
      const transitioned = !!row;
      if (!row) {
        const existing = await client.query<DbRegistrationRow>(
          `SELECT * FROM registrations
           WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2) LIMIT 1`,
          [id, ownerId],
        );
        row = existing.rows[0]?.status === 'Exited' ? existing.rows[0] : null;
        if (!row) {
          await client.query('ROLLBACK');
          return null;
        }
      }
      // Release only this pass's own allocation (or an unlinked one carrying its unique token): a plate match would free a newer pass's slot for the same vehicle.
      if (transitioned) {
        await client.query(
          `UPDATE slot_allocations SET status = 'RELEASED', released_at = NOW()
            WHERE owner_id = $2 AND status IN ('OCCUPIED', 'RESERVED')
              AND (registration_id = $1
                   OR (registration_id IS NULL AND token IS NOT NULL AND token <> ''
                       AND UPPER(token) = UPPER($3)))`,
          [id, row.owner_id, row.token],
        );
      }
      await client.query(
        `UPDATE entry_exit_logs SET status = 'Exited', exit_time = NOW(), exit_by = $2
         WHERE registration_id = $1 AND status = 'Parked'`,
        [id, caller.sub],
      );
      await client.query(
        `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
         VALUES ($1, 'REGISTRATION_EXITED', 'registrations', $2, $3::jsonb)`,
        [caller.sub, id, JSON.stringify({ token: row.token, vehicleNumber: row.vehicle_number })],
      );
      await client.query('COMMIT');
      return row;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // Soft delete keeps payment history: status becomes Cancelled and the row leaves every list.
  async deleteRegistration(id: string, caller: AuthUser): Promise<DbRegistrationRow | null> {
    if (!this.isUuid(id)) return null;
    const ownerId = caller.role === 'super-admin' ? null : this.resolveOwnerId(caller);
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const existing = await client.query<DbRegistrationRow>(
        `SELECT * FROM registrations
         WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2) LIMIT 1 FOR UPDATE`,
        [id, ownerId],
      );
      const row = existing.rows[0] ?? null;
      if (!row) {
        await client.query('ROLLBACK');
        return null;
      }
      await client.query(
        `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
         VALUES ($1, 'REGISTRATION_DELETED', 'registrations', $2, $3::jsonb)`,
        [caller.sub, id, JSON.stringify({ token: row.token, vehicleNumber: row.vehicle_number })],
      );
      // Same scoping as exit, and a repeat delete of an already-cancelled pass releases nothing again.
      if (row.status !== 'Cancelled') {
        await client.query(
          `UPDATE slot_allocations SET status = 'RELEASED', released_at = NOW()
            WHERE owner_id = $2 AND status IN ('OCCUPIED', 'RESERVED')
              AND (registration_id = $1
                   OR (registration_id IS NULL AND token IS NOT NULL AND token <> ''
                       AND UPPER(token) = UPPER($3)))`,
          [id, row.owner_id, row.token],
        );
      }
      await client.query(
        `UPDATE entry_exit_logs SET status = 'Exited', exit_time = NOW(), exit_by = $2
         WHERE registration_id = $1 AND status = 'Parked'`,
        [id, caller.sub],
      );
      const cancelled = await client.query<DbRegistrationRow>(
        `UPDATE registrations SET status = 'Cancelled', assigned_slot = NULL
         WHERE id = $1 RETURNING *`,
        [id],
      );
      await client.query('COMMIT');
      return cancelled.rows[0] ?? row;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private buildInvoiceNo(seed?: string): string {
    const yyyymmdd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const clean = (seed || '').replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase() || 'PASS';
    const rand = crypto.randomInt(1000, 9999);
    return `INV-${yyyymmdd}-${clean}${rand}`;
  }

  async insertInvoice(input: {
    registrationId: string | null;
    ownerId: string | null;
    token: string;
    customerName: string;
    mobileNumber: string;
    vehicleNumber: string;
    vehicleType: string;
    packageType: 'Daily' | 'Monthly';
    durationDays: number;
    amount: number;
    paymentMethod: string;
    transactionId: string | null;
    assignedSlot: string | null;
    issuedBy: string | null;
  }, executor: QueryExecutor = this.db) {
    // A random invoice-number collision retries with a fresh number instead of failing registration.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.insertInvoiceOnce(input, executor);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        const constraint = (err as { constraint?: string })?.constraint || '';
        if (code !== '23505' || !constraint.includes('invoice')) throw err;
        if (attempt === 4) throw err;
      }
    }
    throw new ConflictException('Could not generate a unique invoice number, please try again.');
  }

  private async insertInvoiceOnce(input: {
    registrationId: string | null;
    ownerId: string | null;
    token: string;
    customerName: string;
    mobileNumber: string;
    vehicleNumber: string;
    vehicleType: string;
    packageType: 'Daily' | 'Monthly';
    durationDays: number;
    amount: number;
    paymentMethod: string;
    transactionId: string | null;
    assignedSlot: string | null;
    issuedBy: string | null;
  }, executor: QueryExecutor) {
    const invoiceNo = this.buildInvoiceNo(input.token || input.registrationId || undefined);
    // Savepoint keeps a collision from poisoning the outer registration transaction.
    const inTransaction = executor !== this.db;
    if (inTransaction) await executor.query('SAVEPOINT invoice_insert');
    try {
    const res = await executor.query<{
      id: string;
      invoice_no: string;
      issued_at: Date | string;
    }>(
      `INSERT INTO invoices (
        invoice_no, registration_id, owner_id, token,
        customer_name, mobile_number, vehicle_number, vehicle_type,
        package_type, duration_days, amount, payment_method,
        transaction_id, assigned_slot, issued_by
      ) VALUES (
        $1, $2, $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15
      )
      RETURNING id, invoice_no, issued_at`,
      [
        invoiceNo,
        input.registrationId,
        input.ownerId,
        input.token,
        input.customerName,
        input.mobileNumber,
        input.vehicleNumber,
        input.vehicleType,
        input.packageType,
        input.durationDays,
        input.amount,
        input.paymentMethod,
        input.transactionId,
        input.assignedSlot,
        input.issuedBy,
      ]
    );
    if (inTransaction) await executor.query('RELEASE SAVEPOINT invoice_insert');
    return res.rows[0];
    } catch (err) {
      if (inTransaction) await executor.query('ROLLBACK TO SAVEPOINT invoice_insert').catch(() => undefined);
      throw err;
    }
  }

  // Manual invoice re-issues from the stored registration only; client amounts/names are never trusted.
  async saveManualInvoice(dto: CreateMemberInvoiceDto, caller: AuthUser) {
    const registrationId = dto.registrationId?.trim() || '';
    if (!this.isUuid(registrationId)) return null;
    const ownerId =
      caller.role === 'super-admin'
        ? null
        : caller.role === 'owner'
          ? caller.sub
          : caller.ownerId || null;
    if (caller.role !== 'super-admin' && !ownerId) return null;

    const regRes = await this.db.query<DbRegistrationRow>(
      `SELECT * FROM registrations
        WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2)
        LIMIT 1`,
      [registrationId, ownerId],
    );
    const registration = regRes.rows[0];
    if (!registration) return null;

    await this.assertFloorAndZoneExists(this.db, registration.owner_id);

    const payRes = await this.db.query<{
      amount: string | number;
      payment_method: string;
      payment_status: string;
      transaction_id: string | null;
    }>(
      `SELECT amount, payment_method, payment_status, transaction_id FROM payments
        WHERE registration_id = $1
        ORDER BY paid_at ASC LIMIT 1`,
      [registration.id],
    );
    const payment = payRes.rows[0] ?? null;
    // Invoice amount is the pass price, never the latest payment row.
    const amount = Number(registration.package_price) || 0;
    const paymentMethod = payment?.payment_method || 'Cash';
    const paymentStatus = payment?.payment_status || 'Paid';

    // Create/renew already saved the invoice, so a second call returns that one instead of a duplicate.
    const existingInvoice = await this.db.query<{
      id: string;
      invoice_no: string;
      issued_at: Date | string;
      amount: string | number;
      payment_method: string;
      transaction_id: string | null;
      issued_by: string | null;
    }>(
      `SELECT id, invoice_no, issued_at, amount, payment_method, transaction_id, issued_by FROM invoices
        WHERE registration_id = $1 ORDER BY issued_at DESC LIMIT 1`,
      [registration.id],
    );
    if (existingInvoice.rows[0]) {
      // Reprint is the stored invoice exactly; later payments never change its amount.
      const stored = existingInvoice.rows[0];
      await this.enrichInvoiceRow(registration, caller.role === 'super-admin', this.db, stored.issued_by);
      const storedAmount = Number(stored.amount) || 0;
      return {
        ...stored,
        registration,
        payment: {
          amount: storedAmount,
          payment_method: stored.payment_method || paymentMethod,
          payment_status: paymentStatus,
          transaction_id: stored.transaction_id,
        },
        amount: storedAmount,
        paymentMethod: stored.payment_method || paymentMethod,
        paymentStatus,
      };
    }

    const invoice = await this.insertInvoice({
      registrationId: registration.id,
      ownerId: registration.owner_id,
      token: registration.token,
      customerName: registration.customer_name,
      mobileNumber: registration.mobile_number,
      vehicleNumber: registration.vehicle_number,
      vehicleType: registration.vehicle_type,
      packageType: registration.package_type,
      durationDays: Number(registration.duration_days) || 1,
      amount,
      paymentMethod,
      transactionId: payment?.transaction_id || null,
      assignedSlot: registration.assigned_slot || null,
      issuedBy: caller.sub,
    });
    await this.enrichInvoiceRow(registration, caller.role === 'super-admin', this.db, caller.sub);
    return { ...invoice, registration, payment, amount, paymentMethod, paymentStatus };
  }

  async findPublicPassByToken(token: string) {
    const cleanToken = token.trim();
    if (!cleanToken) return null;

    const regRes = await this.db.query<DbRegistrationRow & { invoice_no?: string | null; payment_method?: string | null }>(
      `SELECT r.*,
              loc.assigned_floor_name, loc.assigned_zone_name,
              i.invoice_no,
              u.full_name AS approved_by_name,
              u.role AS approved_by_role,
              ${this.listSlSqlFor("(u.role = 'super-admin' OR r2.owner_id = r.owner_id)")} AS list_sl,
              COALESCE(i.payment_method, p.payment_method, 'Cash') AS payment_method
         FROM registrations r
         LEFT JOIN LATERAL (
           SELECT invoice_no, payment_method, issued_by FROM invoices
            WHERE registration_id = r.id OR UPPER(token) = UPPER(r.token)
            ORDER BY issued_at DESC LIMIT 1
         ) i ON TRUE
         LEFT JOIN users u ON u.id = COALESCE(i.issued_by, r.created_by)
         LEFT JOIN LATERAL (
           SELECT payment_method FROM payments
            WHERE registration_id = r.id OR UPPER(token) = UPPER(r.token)
            ORDER BY paid_at DESC LIMIT 1
         ) p ON TRUE
        LEFT JOIN LATERAL (
           SELECT f.name AS assigned_floor_name, z.name AS assigned_zone_name
             FROM slot_allocations sa
             JOIN zones z ON z.id = sa.zone_id
             JOIN floors f ON f.id = z.floor_id
            WHERE sa.owner_id = r.owner_id
              AND (sa.registration_id = r.id
                   OR (sa.registration_id IS NULL AND sa.token IS NOT NULL AND sa.token <> ''
                       AND UPPER(sa.token) = UPPER(r.token)))
            ORDER BY CASE WHEN sa.status IN ('OCCUPIED', 'RESERVED') THEN 0 ELSE 1 END,
                     sa.allocated_at DESC
            LIMIT 1
         ) loc ON TRUE
        WHERE UPPER(r.token) = UPPER($1)
        ORDER BY r.created_at DESC
        LIMIT 1`,
      [cleanToken]
    );
    return regRes.rows[0] ?? null;
  }
}
