import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { AuthUser } from '../common/guards/jwt-auth.guard';

export interface DbSlotAllocationRow {
  id: string;
  owner_id: string;
  zone_id: string;
  registration_id: string | null;
  slot_code: string;
  vehicle_number: string;
  vehicle_type: string;
  start_unit: number;
  unit_span: number;
  sub_slot: 'FULL' | 'A' | 'B' | 'C';
  status: 'OCCUPIED' | 'RELEASED' | 'RESERVED' | 'MAINTENANCE';
  allocated_at: Date | string;
  released_at: Date | string | null;
  token: string | null;
  driver_name: string | null;
  customer_name: string | null;
  is_monthly: boolean;
  vehicle_icon: string | null;
  floor_name: string | null;
  zone_name: string | null;
  zone_code: string | null;
}

export interface DbFloorRow {
  id: string;
  owner_id: string;
  name: string;
  floor_order: number;
  is_default: boolean;
}

export interface DbZoneRow {
  id: string;
  floor_id: string;
  floor_name: string | null;
  owner_id: string;
  name: string;
  code: string;
  total_slots: number;
  occupied_slots: number;
  allowed_vehicle_types: string[] | null;
  slot_ranges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
  is_maintenance: boolean;
  is_custom: boolean;
}

// Owner scoping: super-admin sees all, owner sees only their own rows, manager/guard see only their owner's rows.
@Injectable()
export class ParkingRepository {
  constructor(private readonly db: DatabaseService) {}

  async resolveOwnerId(user: AuthUser): Promise<string | null> {
    if (user.role === 'super-admin') return null;
    if (user.role === 'owner') return user.sub;
    const res = await this.db.query<{ owner_id: string | null }>(
      `SELECT owner_id FROM users WHERE id = $1 LIMIT 1`,
      [user.sub],
    );
    // Null here means unscoped (super-admin) in every parking query, so ownerless staff must be rejected, never widened.
    const ownerId = res.rows[0]?.owner_id ?? null;
    if (!ownerId) {
      throw new ForbiddenException(
        'Your account has no owner assigned, so this action is blocked.',
      );
    }
    return ownerId;
  }

  // Exactly one owner account means no real choice, so super-admin writes use that owner automatically.
  async resolveSoleOwnerId(): Promise<string | null> {
    const res = await this.db.query<{ id: string }>(
      `SELECT id FROM users WHERE role = 'owner' ORDER BY created_at ASC LIMIT 2`,
    );
    return res.rows.length === 1 ? res.rows[0].id : null;
  }

  // Writes need a concrete owner: super-admin names one, or the only owner is used; several owners still need a pick.
  async resolveWriteOwnerId(
    user: AuthUser,
    explicitOwnerId?: string,
  ): Promise<string | null> {
    const explicit = explicitOwnerId?.trim() || null;
    const ownOwnerId = await this.resolveOwnerId(user);
    if (ownOwnerId) {
      if (explicit && explicit !== ownOwnerId) {
        throw new BadRequestException(
          'ownerId does not match your own owner account, so this parking write is blocked.',
        );
      }
      return ownOwnerId;
    }
    if (!explicit) return this.resolveSoleOwnerId();
    const res = await this.db.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND role = 'owner' LIMIT 1`,
      [explicit],
    );
    if (!res.rows[0]) {
      throw new BadRequestException(
        'ownerId does not match an existing owner account.',
      );
    }
    return explicit;
  }

  // One park at a time per owner: the advisory lock closes the check-then-insert race.
  async withParkLock<T>(ownerId: string, work: () => Promise<T>): Promise<T> {
    return this.db.withTransaction(async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `park:${ownerId}`,
      ]);
      return work();
    });
  }

  // Slot ranges must sit inside the zone, run forward and never overlap each other.
  private assertSlotRanges(
    ranges:
      | Array<{ fromSlot: number; toSlot: number; vehicleType: string }>
      | undefined,
    totalUnits: number,
  ): void {
    if (!ranges) return;
    const sorted = [...ranges].sort((a, b) => a.fromSlot - b.fromSlot);
    let previousTo = 0;
    for (const range of sorted) {
      if (
        !Number.isInteger(range.fromSlot) ||
        !Number.isInteger(range.toSlot) ||
        range.fromSlot < 1 ||
        range.toSlot < range.fromSlot ||
        range.toSlot > totalUnits ||
        !range.vehicleType?.trim()
      ) {
        throw new BadRequestException(
          `Slot range ${range.fromSlot}-${range.toSlot} is invalid for a ${totalUnits}-unit zone.`,
        );
      }
      if (range.fromSlot <= previousTo) {
        throw new BadRequestException(
          `Slot range ${range.fromSlot}-${range.toSlot} overlaps another slot range.`,
        );
      }
      previousTo = range.toSlot;
    }
  }

  // Zone codes are owner-unique across floors, so a slot code always names exactly one zone.
  private assertZoneCode(code: string): string {
    const clean = code.trim().toUpperCase();
    if (!/^[A-Z0-9]{1,10}$/.test(clean)) {
      throw new BadRequestException(
        'Zone code must be 1-10 letters or numbers, with no space or dash.',
      );
    }
    return clean;
  }

  private async assertOwnerZoneCodeFree(
    executor: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> },
    ownerId: string,
    code: string,
    excludeZoneId?: string,
  ): Promise<void> {
    const clash = await executor.query(
      `SELECT id FROM zones
        WHERE owner_id = $1 AND UPPER(code) = UPPER($2)
          AND ($3::uuid IS NULL OR id <> $3)
        LIMIT 1`,
      [ownerId, code, excludeZoneId ?? null],
    );
    if (clash.rows[0]) {
      throw new ConflictException(
        `Zone code ${code} already exists for this owner on another floor. Pick a different code.`,
      );
    }
  }

  async listZones(ownerId: string | null): Promise<DbZoneRow[]> {
    const res = await this.db.query<DbZoneRow>(
      `SELECT z.id, z.floor_id, f.name AS floor_name, z.owner_id, z.name,
              z.code, z.total_slots, z.allowed_vehicle_types, z.slot_ranges,
              z.is_maintenance, z.is_custom,
              (SELECT COUNT(*)::int FROM (
                 SELECT DISTINCT u.unit FROM slot_allocations sa
                  CROSS JOIN LATERAL generate_series(sa.start_unit, sa.start_unit + GREATEST(sa.unit_span, 1) - 1) AS u(unit)
                  WHERE sa.zone_id = z.id AND sa.status = 'OCCUPIED'
               ) occupied_units) AS occupied_slots
         FROM zones z
         JOIN floors f ON f.id = z.floor_id
        WHERE ($1::uuid IS NULL OR z.owner_id = $1::uuid)
        GROUP BY z.id, f.name, f.floor_order
        ORDER BY f.floor_order ASC, z.code ASC`,
      [ownerId],
    );
    return res.rows;
  }

  async releaseAllocation(
    ownerId: string | null,
    allocationId: string,
  ): Promise<DbSlotAllocationRow> {
    const res = await this.db.query<DbSlotAllocationRow>(
      `DELETE FROM slot_allocations
        WHERE id = $1
          AND ($2::uuid IS NULL OR owner_id = $2::uuid)
          AND status = 'OCCUPIED'
        RETURNING *`,
      [allocationId, ownerId],
    );
    if (!res.rows[0]) {
      throw new NotFoundException(
        'Occupied allocation not found for this owner',
      );
    }
    const row = res.rows[0];
    // The gate log closes only for this allocation's pass, or its exact token in its exact slot; plate alone never closes another log.
    await this.db.query(
      `UPDATE entry_exit_logs
          SET status = 'Exited', exit_time = COALESCE(exit_time, NOW())
        WHERE status = 'Parked'
          AND owner_id = $4::uuid
          AND (
            ($1::uuid IS NOT NULL AND registration_id = $1::uuid)
            OR (registration_id IS NULL
                AND $2::text IS NOT NULL AND $2::text <> ''
                AND token IS NOT NULL AND token <> ''
                AND UPPER(token) = UPPER($2)
                AND UPPER(COALESCE(slot_code, '')) = UPPER($3))
          )`,
      [row.registration_id, row.token, row.slot_code, row.owner_id],
    );
    return row;
  }

  async listMonthlySubscriptionCounts(
    ownerId: string | null,
  ): Promise<Map<string, number>> {
    const res = await this.db.query<{ vtype: string; cnt: number }>(
      // Expired monthly passes reserve nothing, even before the lazy status flip runs; Other counts by its real type.
      `SELECT LOWER(CASE WHEN vehicle_type = 'Other' AND COALESCE(other_type_detail, '') <> ''
                          THEN other_type_detail ELSE vehicle_type END) AS vtype,
              COUNT(*)::int AS cnt
         FROM registrations
        WHERE ($1::uuid IS NULL OR owner_id = $1::uuid)
          AND package_type = 'Monthly'
          AND status = 'Active'
          AND start_date <= NOW()
          AND end_date >= NOW()
        GROUP BY 1`,
      [ownerId],
    );
    const map = new Map<string, number>();
    for (const r of res.rows) {
      map.set(r.vtype, Number(r.cnt) || 0);
    }
    return map;
  }

  async listFloors(ownerId: string | null): Promise<DbFloorRow[]> {
    const res = await this.db.query<DbFloorRow>(
      `SELECT id, owner_id, name, floor_order, is_default
         FROM floors
        WHERE ($1::uuid IS NULL OR owner_id = $1::uuid)
        ORDER BY floor_order ASC, created_at ASC`,
      [ownerId],
    );
    return res.rows;
  }

  async createFloorWithZones(
    ownerId: string,
    input: {
      floorName: string;
      zones: Array<{
        name: string;
        code: string;
        totalUnits: number;
        allowedVehicleTypes: string[];
        slotRanges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }>;
      }>;
    },
  ): Promise<{ floor: DbFloorRow; zones: DbZoneRow[] }> {
    const codes = input.zones.map((z) => this.assertZoneCode(z.code));
    if (new Set(codes).size !== codes.length) {
      throw new ConflictException('Zone codes must be unique for this owner.');
    }
    for (const z of input.zones) this.assertSlotRanges(z.slotRanges, z.totalUnits);
    try {
      // Floor and its zones save together or not at all.
      return await this.db.withTransaction(async (client) => {
        for (const code of codes) {
          await this.assertOwnerZoneCodeFree(client, ownerId, code);
        }
        const orderRes = await client.query<{ next_order: number }>(
          `SELECT COALESCE(MAX(floor_order), -1) + 1 AS next_order
             FROM floors WHERE owner_id = $1`,
          [ownerId],
        );
        const floorRes = await client.query<DbFloorRow>(
          `INSERT INTO floors (owner_id, name, floor_order)
           VALUES ($1, $2, $3)
           RETURNING id, owner_id, name, floor_order, is_default`,
          [ownerId, input.floorName.trim(), orderRes.rows[0].next_order],
        );
        const floor = floorRes.rows[0];
        const zones: DbZoneRow[] = [];
        for (const z of input.zones) {
          const zoneRes = await client.query<DbZoneRow>(
            `INSERT INTO zones
                 (floor_id, owner_id, name, code, total_slots,
                  allowed_vehicle_types, slot_ranges, is_custom)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, TRUE)
             RETURNING id, floor_id, owner_id, name, code, total_slots,
                       allowed_vehicle_types, slot_ranges, is_maintenance, is_custom,
                       NULL AS floor_name, 0 AS occupied_slots`,
            [
              floor.id,
              ownerId,
              z.name.trim(),
              z.code.trim().toUpperCase(),
              z.totalUnits,
              z.allowedVehicleTypes,
              JSON.stringify(z.slotRanges ?? []),
            ],
          );
          const zone = zoneRes.rows[0];
          zone.floor_name = floor.name;
          zones.push(zone);
        }
        return { floor, zones };
      });
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(
          'A floor with this name, or a zone with this code for this owner, already exists.',
        );
      }
      throw err;
    }
  }

  async renameFloor(
    ownerId: string | null,
    floorId: string,
    name?: string,
    levelOrder?: number,
  ): Promise<DbFloorRow> {
    // COALESCE keeps the current name/order when the edit form leaves a field untouched.
    const res = await this.db.query<DbFloorRow>(
      `UPDATE floors SET name = COALESCE($3, name), floor_order = COALESCE($4, floor_order)
        WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2::uuid)
        RETURNING id, owner_id, name, floor_order, is_default`,
      [floorId, ownerId, name ?? null, levelOrder ?? null],
    );
    if (!res.rows[0]) {
      throw new NotFoundException('Floor not found for this owner');
    }
    return res.rows[0];
  }

  async deleteFloor(ownerId: string | null, floorId: string): Promise<void> {
    // Owner check first, inside one transaction: another owner's floor is never touched.
    await this.db.withTransaction(async (client) => {
      const floorRes = await client.query<{ id: string; owner_id: string }>(
        `SELECT id, owner_id FROM floors
          WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2::uuid)
          LIMIT 1 FOR UPDATE`,
        [floorId, ownerId],
      );
      const floor = floorRes.rows[0];
      if (!floor) {
        throw new NotFoundException('Floor not found for this owner');
      }
      // Even the last floor may be deleted; only parked/reserved data blocks it (service checks reserved).
      const occupiedRes = await client.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM slot_allocations sa
           JOIN zones z ON z.id = sa.zone_id
          WHERE z.floor_id = $1 AND sa.status = 'OCCUPIED'`,
        [floorId],
      );
      if (occupiedRes.rows[0].n > 0) {
        throw new ConflictException(
          'This floor has parked vehicles. Exit those vehicles first; otherwise it cannot be deleted.',
        );
      }
      await client.query(
        `DELETE FROM slot_allocations
          WHERE owner_id = $2
            AND zone_id IN (SELECT id FROM zones WHERE floor_id = $1 AND owner_id = $2)`,
        [floorId, floor.owner_id],
      );
      await client.query(
        `DELETE FROM zones WHERE floor_id = $1 AND owner_id = $2`,
        [floorId, floor.owner_id],
      );
      await client.query(
        `DELETE FROM floors WHERE id = $1 AND owner_id = $2`,
        [floorId, floor.owner_id],
      );
    });
  }

  async updateZone(
    ownerId: string | null,
    zoneId: string,
    input: {
      name?: string;
      code?: string;
      floorId?: string;
      totalUnits?: number;
      allowedVehicleTypes?: string[];
      slotRanges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }>;
      isMaintenance?: boolean;
      ownerId?: string;
    },
  ): Promise<DbZoneRow> {
    return this.db.withTransaction(async (client) => {
      const currentRes = await client.query<DbZoneRow>(
        `SELECT id, floor_id, owner_id, name, code, total_slots,
                allowed_vehicle_types, slot_ranges, is_maintenance, is_custom,
                NULL AS floor_name, 0 AS occupied_slots
           FROM zones
          WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2::uuid)
          LIMIT 1 FOR UPDATE`,
        [zoneId, ownerId],
      );
      const current = currentRes.rows[0];
      if (!current) {
        throw new NotFoundException('Zone not found for this owner');
      }
      const effectiveTotal = input.totalUnits ?? current.total_slots;
      this.assertSlotRanges(
        input.slotRanges ?? current.slot_ranges ?? undefined,
        effectiveTotal,
      );
      const occupiedRes = await client.query<{ n: number; max_unit: number }>(
        `SELECT COUNT(*)::int AS n,
                COALESCE(MAX(start_unit + unit_span - 1), 0)::int AS max_unit
           FROM slot_allocations
          WHERE zone_id = $1 AND status = 'OCCUPIED'`,
        [zoneId],
      );
      const occupied = occupiedRes.rows[0];
      // A parked vehicle is never shrunk out of its zone or hidden under maintenance.
      if (effectiveTotal < occupied.max_unit) {
        throw new ConflictException(
          `Zone cannot shrink to ${effectiveTotal} units while a vehicle is parked at unit ${occupied.max_unit}.`,
        );
      }
      if (input.isMaintenance === true && occupied.n > 0) {
        throw new ConflictException(
          'This zone still has parked vehicles. Exit them first, then turn maintenance on.',
        );
      }
      // Owner move: the zone lands on the new owner's default floor, never under the old owner's floor.
      let targetOwnerId = current.owner_id;
      let targetFloorId = current.floor_id;
      // Floor move stays inside the same owner, so another owner's floor can never receive this zone.
      if (input.floorId && input.floorId !== current.floor_id && !input.ownerId) {
        const floorRes = await client.query<{ id: string }>(
          `SELECT id FROM floors WHERE id = $1 AND owner_id = $2 LIMIT 1`,
          [input.floorId, current.owner_id],
        );
        if (!floorRes.rows[0]) {
          throw new NotFoundException('Floor not found for this owner');
        }
        targetFloorId = input.floorId;
      }
      // A code edit must stay unique across every floor of the owner it ends up with.
      const targetCode = input.code ? this.assertZoneCode(input.code) : current.code;
      if (!input.ownerId || input.ownerId === current.owner_id) {
        await this.assertOwnerZoneCodeFree(client, current.owner_id, targetCode, zoneId);
      }
      if (input.ownerId && input.ownerId !== current.owner_id) {
        if (occupied.n > 0) {
          throw new ConflictException(
            'This zone still has parked vehicles. Exit them first, then change the owner.',
          );
        }
        const floorRes = await client.query<{ id: string }>(
          `SELECT id FROM floors WHERE owner_id = $1
            ORDER BY is_default DESC, floor_order ASC, created_at ASC LIMIT 1`,
          [input.ownerId],
        );
        if (!floorRes.rows[0]) {
          throw new BadRequestException(
            'The selected owner has no floor yet. Create a floor for that owner first.',
          );
        }
        await this.assertOwnerZoneCodeFree(client, input.ownerId, targetCode, zoneId);
        targetOwnerId = input.ownerId;
        targetFloorId = floorRes.rows[0].id;
      }
      const res = await client.query<DbZoneRow>(
        `UPDATE zones SET
             name = COALESCE($3, name),
             code = $10,
             total_slots = COALESCE($4, total_slots),
             allowed_vehicle_types = COALESCE($5, allowed_vehicle_types),
             slot_ranges = COALESCE($6::jsonb, slot_ranges),
             is_maintenance = COALESCE($7, is_maintenance),
             owner_id = $8,
             floor_id = $9
          WHERE id = $1 AND owner_id = $2
          RETURNING id, floor_id, owner_id, name, code, total_slots,
                    allowed_vehicle_types, slot_ranges, is_maintenance, is_custom,
                    NULL AS floor_name, 0 AS occupied_slots`,
        [
          zoneId,
          current.owner_id,
          input.name?.trim() ?? null,
          input.totalUnits ?? null,
          input.allowedVehicleTypes ?? null,
          input.slotRanges ? JSON.stringify(input.slotRanges) : null,
          input.isMaintenance ?? null,
          targetOwnerId,
          targetFloorId,
          targetCode,
        ],
      );
      return res.rows[0];
    });
  }

  // Active allocations only, bounded so a long history can never slow the parking page.
  async listActiveAllocations(ownerId: string | null): Promise<DbSlotAllocationRow[]> {
    const res = await this.db.query<DbSlotAllocationRow>(
      `SELECT sa.*, f.name AS floor_name, z.name AS zone_name, z.code AS zone_code
         FROM slot_allocations sa
         JOIN zones z ON z.id = sa.zone_id
         JOIN floors f ON f.id = z.floor_id
        WHERE ($1::uuid IS NULL OR sa.owner_id = $1::uuid)
          AND sa.status = 'OCCUPIED'
        ORDER BY sa.allocated_at ASC
        LIMIT 2000`,
      [ownerId],
    );
    return res.rows;
  }

  async createZoneAllocation(
    ownerId: string,
    input: {
      zoneId: string;
      startUnit: number;
      unitSpan: number;
      subSlot?: 'A' | 'B' | 'C';
      vehicleNumber: string;
      vehicleType: string;
      vehicleIcon?: string;
      token?: string;
      driverName?: string;
      isMonthly?: boolean;
      customerName?: string;
    },
  ): Promise<DbSlotAllocationRow> {
    const zoneRes = await this.db.query<{ id: string; code: string; total_slots: number }>(
      `SELECT id, code, total_slots FROM zones WHERE id = $1 AND owner_id = $2 LIMIT 1`,
      [input.zoneId, ownerId],
    );
    if (!zoneRes.rows[0]) {
      throw new NotFoundException('Zone not found for this owner');
    }
    // Allocation must fit inside the zone; an out-of-range span would corrupt counts and hang series queries.
    const totalUnits = Number(zoneRes.rows[0].total_slots);
    if (
      !Number.isInteger(input.startUnit) || !Number.isInteger(input.unitSpan)
      || input.startUnit < 1 || input.unitSpan < 1
      || input.startUnit + input.unitSpan - 1 > totalUnits
    ) {
      throw new BadRequestException(
        `Slot allocation ${input.startUnit}..${input.startUnit + input.unitSpan - 1} is outside this zone (1..${totalUnits}).`,
      );
    }
    // One vehicle, one occupied slot: duplicate plate/token never parks twice, shared bike slots included.
    const duplicate = await this.db.query<{ id: string }>(
      `SELECT id FROM slot_allocations
        WHERE owner_id = $1 AND status = 'OCCUPIED'
          AND (UPPER(vehicle_number) = UPPER($2)
               OR ($3::text IS NOT NULL AND $3::text <> ''
                   AND token IS NOT NULL AND token <> ''
                   AND UPPER(token) = UPPER($3)))
        LIMIT 1`,
      [ownerId, input.vehicleNumber.trim(), input.token?.trim() || null],
    );
    if (duplicate.rows[0]) {
      throw new ConflictException(
        `Vehicle "${input.vehicleNumber.trim()}" is already parked in this parking area.`,
      );
    }
    const overlap = await this.db.query<{
      start_unit: number; unit_span: number; sub_slot: string; vehicle_type: string;
    }>(
      `SELECT start_unit, unit_span, sub_slot, vehicle_type FROM slot_allocations
        WHERE zone_id = $1 AND owner_id = $2 AND status = 'OCCUPIED'
          AND start_unit < $3::int + $4::int AND $3::int < start_unit + unit_span`,
      [input.zoneId, ownerId, input.startUnit, input.unitSpan],
    );
    if (overlap.rows.length) {
      // Shared sub-slots stay bike-only: a car can never share a unit through A/B/C.
      const twoWheeler = ['bike', 'cycle', 'motorcycle', 'bicycle']
        .includes(input.vehicleType.trim().toLowerCase());
      const shared = twoWheeler && !!input.subSlot && input.unitSpan === 1 && overlap.rows.length < 3
        && overlap.rows.every((a) => a.start_unit === input.startUnit && a.unit_span === 1
          && a.sub_slot !== 'FULL' && a.sub_slot !== input.subSlot
          && ['bike', 'cycle', 'motorcycle', 'bicycle'].includes(a.vehicle_type.trim().toLowerCase()));
      if (!shared) {
        throw new ConflictException(
          `Slot ${zoneRes.rows[0].code}-${String(input.startUnit).padStart(2, '0')} is already occupied.`,
        );
      }
    }
    const slotCode = `${zoneRes.rows[0].code}-${String(input.startUnit).padStart(2, '0')}`;
    try {
      const res = await this.db.query<DbSlotAllocationRow>(
        `INSERT INTO slot_allocations
             (owner_id, zone_id, registration_id, slot_code, vehicle_number, vehicle_type,
              start_unit, unit_span, sub_slot, status, token, driver_name,
              customer_name, is_monthly, vehicle_icon)
         VALUES ($1, $2,
                 (SELECT r.id FROM registrations r
                   WHERE r.owner_id = $1 AND r.status = 'Active' AND r.end_date >= NOW()
                     AND UPPER(r.vehicle_number) = UPPER($4)
                     AND ($9::text IS NULL OR $9::text = '' OR UPPER(r.token) = UPPER($9))
                     AND (SELECT COUNT(*) FROM registrations r2
                           WHERE r2.owner_id = $1 AND r2.status = 'Active' AND r2.end_date >= NOW()
                             AND UPPER(r2.vehicle_number) = UPPER($4)
                             AND ($9::text IS NULL OR $9::text = '' OR UPPER(r2.token) = UPPER($9))) = 1
                   LIMIT 1),
                 $3, $4, $5, $6, $7, $8, 'OCCUPIED', $9, $10, $11, $12, $13)
         RETURNING *`,
        [
          ownerId,
          input.zoneId,
          slotCode,
          input.vehicleNumber.trim(),
          input.vehicleType.trim(),
          input.startUnit,
          input.unitSpan,
          input.subSlot ?? 'FULL',
          input.token?.trim() || null,
          input.driverName?.trim() || null,
          input.customerName?.trim() || null,
          input.isMonthly ?? false,
          input.vehicleIcon?.trim() || null,
        ],
      );
      const row = res.rows[0];
      row.zone_code = zoneRes.rows[0].code;
      return row;
    } catch (err) {
      // The occupied-slot unique index is the last guard against a double park race.
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(
          `Slot ${slotCode} is already occupied, or this vehicle already has an occupied slot.`,
        );
      }
      throw err;
    }
  }

  async releaseAllocationByKey(
    ownerId: string | null,
    key: string,
    allocationId?: string,
  ): Promise<number> {
    const cleanKey = key.trim();
    if (allocationId) {
      // By-id release closes exactly that allocation and its owner's gate log.
      try {
        await this.releaseAllocation(ownerId, allocationId);
        return 1;
      } catch (err) {
        if (err instanceof NotFoundException) return 0;
        throw err;
      }
    }
    // Key release touches exactly one allocation: token match first, plate only when it names one row.
    const matches = await this.db.query<DbSlotAllocationRow>(
      `SELECT * FROM slot_allocations
        WHERE status = 'OCCUPIED'
          AND ($1::uuid IS NULL OR owner_id = $1::uuid)
          AND ((token IS NOT NULL AND token <> '' AND UPPER(token) = UPPER($2))
               OR UPPER(vehicle_number) = UPPER($2))
        ORDER BY allocated_at DESC`,
      [ownerId, cleanKey],
    );
    if (!matches.rows.length) return 0;
    const tokenMatches = matches.rows.filter(
      (row) => row.token && row.token.trim().toUpperCase() === cleanKey.toUpperCase(),
    );
    const candidates = tokenMatches.length ? tokenMatches : matches.rows;
    if (candidates.length > 1) {
      throw new ConflictException(
        `"${cleanKey}" matches ${candidates.length} parked allocations. Release the exact slot from the parking area instead.`,
      );
    }
    await this.releaseAllocation(candidates[0].owner_id, candidates[0].id);
    return 1;
  }

  async listSettings(ownerId: string | null): Promise<Array<{ key: string; value: unknown }>> {
    // Settings are always one owner's rows; a null scope must never merge every owner.
    if (!ownerId) return [];
    const res = await this.db.query<{ key: string; value: unknown }>(
      `SELECT key, value FROM parking_settings WHERE owner_id = $1::uuid`,
      [ownerId],
    );
    return res.rows;
  }

  async upsertSettings(
    ownerId: string,
    settings: Record<string, unknown>,
  ): Promise<void> {
    for (const [key, value] of Object.entries(settings)) {
      await this.db.query(
        `INSERT INTO parking_settings (owner_id, key, value, updated_at)
         VALUES ($1, $2, $3::jsonb, NOW())
         ON CONFLICT (owner_id, key)
         DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
        [ownerId, key, JSON.stringify(value)],
      );
    }
  }

  // App-wide settings (QR public origin) live in the DB so every device reads the same value, never localStorage.
  private appSettingsReady: Promise<void> | null = null;

  private ensureAppSettings(): Promise<void> {
    if (!this.appSettingsReady) {
      this.appSettingsReady = this.db
        .query(
          `CREATE TABLE IF NOT EXISTS app_settings (
             key VARCHAR(60) PRIMARY KEY,
             value JSONB NOT NULL,
             updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
           )`,
        )
        .then(() => undefined)
        .catch((err) => {
          this.appSettingsReady = null;
          throw err;
        });
    }
    return this.appSettingsReady;
  }

  async getAppSetting(
    key: string,
  ): Promise<{ value: unknown; updatedAt: string } | null> {
    await this.ensureAppSettings();
    const res = await this.db.query<{ value: unknown; updated_at: string }>(
      `SELECT value, updated_at FROM app_settings WHERE key = $1`,
      [key],
    );
    const row = res.rows[0];
    return row ? { value: row.value, updatedAt: row.updated_at } : null;
  }

  async setAppSetting(key: string, value: unknown): Promise<void> {
    await this.ensureAppSettings();
    await this.db.query(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES ($1, $2::jsonb, NOW())
       ON CONFLICT (key)
       DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [key, JSON.stringify(value)],
    );
  }

  async createZone(
    ownerId: string,
    input: {
      floorId: string;
      name: string;
      code: string;
      totalUnits: number;
      allowedVehicleTypes?: string[];
      slotRanges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }>;
    },
  ): Promise<DbZoneRow> {
    this.assertSlotRanges(input.slotRanges, input.totalUnits);
    const code = this.assertZoneCode(input.code);
    await this.assertOwnerZoneCodeFree(this.db, ownerId, code);
    const floorRes = await this.db.query<{ id: string; name: string }>(
      `SELECT id, name FROM floors WHERE id = $1 AND owner_id = $2 LIMIT 1`,
      [input.floorId, ownerId],
    );
    if (!floorRes.rows[0]) {
      throw new NotFoundException('Floor not found for this owner');
    }
    let res;
    try {
      res = await this.db.query<DbZoneRow>(
      `INSERT INTO zones
           (floor_id, owner_id, name, code, total_slots,
            allowed_vehicle_types, slot_ranges, is_custom)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, TRUE)
       RETURNING id, floor_id, owner_id, name, code, total_slots,
                 allowed_vehicle_types, slot_ranges, is_maintenance, is_custom,
                 NULL AS floor_name, 0 AS occupied_slots`,
      [
        input.floorId,
        ownerId,
        input.name.trim(),
        code,
        input.totalUnits,
        input.allowedVehicleTypes ?? ['Car', 'Bike'],
        JSON.stringify(input.slotRanges ?? []),
        ],
      );
    } catch (err) {
      if ((err as { code?: string })?.code === '23505') {
        throw new ConflictException(
          `Zone code ${code} already exists for this owner.`,
        );
      }
      throw err;
    }
    const row = res.rows[0];
    row.floor_name = floorRes.rows[0].name;
    return row;
  }

  async deleteZone(ownerId: string | null, zoneId: string): Promise<void> {
    // Owner check first, inside one transaction: another owner's zone is never touched.
    await this.db.withTransaction(async (client) => {
      const zoneRes = await client.query<{ id: string; owner_id: string }>(
        `SELECT id, owner_id FROM zones
          WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2::uuid)
          LIMIT 1 FOR UPDATE`,
        [zoneId, ownerId],
      );
      const zone = zoneRes.rows[0];
      if (!zone) {
        throw new NotFoundException('Zone not found for this owner');
      }
      const occupiedRes = await client.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM slot_allocations
          WHERE zone_id = $1 AND status = 'OCCUPIED'`,
        [zoneId],
      );
      if (occupiedRes.rows[0].n > 0) {
        throw new ConflictException(
          'This zone has parked vehicles. Exit those vehicles first; otherwise it cannot be deleted.',
        );
      }
      await client.query(
        `DELETE FROM slot_allocations WHERE zone_id = $1 AND owner_id = $2`,
        [zoneId, zone.owner_id],
      );
      await client.query(`DELETE FROM zones WHERE id = $1 AND owner_id = $2`, [
        zoneId,
        zone.owner_id,
      ]);
    });
  }

  async findZoneById(zoneId: string): Promise<DbZoneRow | null> {
    const res = await this.db.query<DbZoneRow>(
      `SELECT z.id, z.floor_id, f.name AS floor_name, z.owner_id, z.name,
              z.code, z.total_slots, z.allowed_vehicle_types, z.slot_ranges,
              z.is_maintenance, z.is_custom, 0 AS occupied_slots
         FROM zones z
         JOIN floors f ON f.id = z.floor_id
        WHERE z.id = $1
        LIMIT 1`,
      [zoneId],
    );
    return res.rows[0] ?? null;
  }

}
