import { BadRequestException, ConflictException } from '@nestjs/common';
import type { QueryResult, QueryResultRow } from 'pg';
import {
  computeReservedTailUnits,
  isTwoWheelerType,
  slotCapacityCategory,
  zoneAllowsVehicle,
} from './parking-rules';

// Both the pool wrapper and a transaction client satisfy this query shape.
export type SlotQueryExecutor = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<T>>;
};

export interface ValidateSlotInput {
  ownerId: string;
  rawSlot?: string | null;
  vehicleNumber: string;
  vehicleType: string;
  excludeRegistrationId?: string | null;
  allocationId?: string | null;
  // Registration before any zone exists keeps its slot label; once zones exist the slot must be real.
  allowLabelWhenNoZones?: boolean;
  packageType?: 'Daily' | 'Monthly';
  existingSlot?: string | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isTwoWheeler(vehicleType: string): boolean {
  return isTwoWheelerType(vehicleType);
}

// Serializing slot assignment per owner keeps create, renew and gate check-in from taking one slot twice at once.
export async function lockSlotAssignment(
  executor: SlotQueryExecutor,
  ownerId: string,
): Promise<void> {
  await executor.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `slot-assign:${ownerId}`,
  ]);
}

// One shared slot rule for create, renew, gate check-in and slot update: real zone unit, one vehicle per slot.
export async function validateAssignedSlot(
  executor: SlotQueryExecutor,
  input: ValidateSlotInput,
): Promise<string | null> {
  const rawSlot = input.rawSlot?.trim() || '';
  if (!rawSlot) return null;
  if (rawSlot.length > 30) {
    throw new BadRequestException(`Slot "${rawSlot}" is too long. Use a zone slot like A-01.`);
  }

  // A parked allocation already passed the parking capacity rules, so its bike sub-slot may share the unit.
  let shareAllowance = 0;
  let allocationSlot: string | null = null;
  const allocationId = input.allocationId?.trim() || null;
  if (allocationId) {
    if (!UUID_RE.test(allocationId)) {
      throw new ConflictException(
        'The parked slot could not be linked to this registration. Exit the slot and register again.',
      );
    }
    const allocRes = await executor.query<{
      slot_code: string;
      vehicle_number: string;
      sub_slot: string;
      status: string;
      registration_id: string | null;
    }>(
      `SELECT slot_code, vehicle_number, sub_slot, status, registration_id
         FROM slot_allocations
        WHERE id = $1 AND owner_id = $2
        LIMIT 1`,
      [allocationId, input.ownerId],
    );
    const allocation = allocRes.rows[0];
    if (
      !allocation ||
      allocation.status !== 'OCCUPIED' ||
      allocation.vehicle_number.toUpperCase() !== input.vehicleNumber.trim().toUpperCase() ||
      (allocation.registration_id &&
        allocation.registration_id !== (input.excludeRegistrationId || null))
    ) {
      throw new ConflictException(
        'The parked slot could not be linked to this registration. Exit the slot and register again.',
      );
    }
    allocationSlot = allocation.slot_code;
    if (isTwoWheeler(input.vehicleType)) {
      shareAllowance = allocation.sub_slot === 'B' ? 1 : allocation.sub_slot === 'C' ? 2 : 0;
    }
  }

  const match = /^(.+)-(\d{1,6})$/.exec(rawSlot);
  if (!match) {
    throw new BadRequestException(
      `Slot "${rawSlot}" is not a real slot. Use a zone slot like A-01.`,
    );
  }
  const zoneCode = match[1].trim();
  const unit = Number(match[2]);
  const zoneRes = await executor.query<{
    id: string; code: string; name: string; total_slots: number;
    allowed_vehicle_types: string[] | null;
    slot_ranges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
    is_maintenance: boolean;
  }>(
    `SELECT id, code, name, total_slots, allowed_vehicle_types, slot_ranges, is_maintenance FROM zones
      WHERE owner_id = $1 AND UPPER(code) = UPPER($2)`,
    [input.ownerId, zoneCode],
  );
  // One code on two floors makes every slot code ambiguous, so assignment stops until a zone is renamed.
  if (zoneRes.rows.length > 1) {
    throw new ConflictException(
      `Zone code ${zoneCode.toUpperCase()} exists on more than one floor for this owner. Rename one zone first, then assign the slot.`,
    );
  }
  const zone = zoneRes.rows[0];
  let slot: string;
  if (zone) {
    if (unit < 1 || unit > zone.total_slots) {
      throw new BadRequestException(
        `Slot "${rawSlot}" does not exist for this owner. Pick a slot inside an existing zone.`,
      );
    }
    slot = `${zone.code}-${String(unit).padStart(2, '0')}`;
  } else {
    const countRes = await executor.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM zones WHERE owner_id = $1`,
      [input.ownerId],
    );
    if (!input.allowLabelWhenNoZones || allocationId || Number(countRes.rows[0]?.total || 0) > 0) {
      throw new BadRequestException(
        `Slot "${rawSlot}" does not exist for this owner. Pick a slot inside an existing zone.`,
      );
    }
    if (unit < 1) {
      throw new BadRequestException(
        `Slot "${rawSlot}" is not a real slot. Use a zone slot like A-01.`,
      );
    }
    slot = `${zoneCode.toUpperCase()}-${String(unit).padStart(2, '0')}`;
  }

  if (allocationSlot && allocationSlot.toUpperCase() !== slot.toUpperCase()) {
    throw new ConflictException(
      `Slot ${slot} does not match the parked slot ${allocationSlot}. Register with the parked slot or exit it first.`,
    );
  }

  // A pass keeping its own slot, or linking the slot it already parks in, is not a new assignment.
  const isExistingSlot = !!input.existingSlot
    && input.existingSlot.trim().toUpperCase() === slot.toUpperCase();
  if (zone && !isExistingSlot && !allocationId) {
    if (zone.is_maintenance) {
      throw new BadRequestException(
        `${zone.name || `Zone ${zone.code}`} is under maintenance, so slot ${slot} cannot be assigned.`,
      );
    }
    if (!zoneAllowsVehicle(
      { code: zone.code, allowedVehicleTypes: zone.allowed_vehicle_types, slotRanges: zone.slot_ranges },
      input.vehicleType,
    )) {
      throw new BadRequestException(
        `${input.vehicleType} is not selected in ${zone.name || `Zone ${zone.code}`}, so slot ${slot} cannot be assigned. Pick a slot in a selected zone.`,
      );
    }
    if (slotCapacityCategory(zone, unit) === 'bike' && !isTwoWheeler(input.vehicleType)) {
      throw new BadRequestException(
        `Slot ${slot} is for 2-Wheelers (Bike and Cycle) only, so ${input.vehicleType} cannot take it.`,
      );
    }
    // Daily passes never take a monthly tail-reserved unit; the same reserved map park uses decides.
    if (input.packageType === 'Daily') {
      const allZones = await executor.query<{
          id: string; code: string; total_slots: number;
          allowed_vehicle_types: string[] | null;
          slot_ranges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
          is_maintenance: boolean;
        }>(
          `SELECT id, code, total_slots, allowed_vehicle_types, slot_ranges, is_maintenance
             FROM zones WHERE owner_id = $1`,
          [input.ownerId],
      );
      const allocs = await executor.query<{
          zone_id: string; start_unit: number; unit_span: number;
          vehicle_type: string; is_monthly: boolean;
        }>(
          `SELECT zone_id, start_unit, unit_span, vehicle_type, is_monthly
             FROM slot_allocations WHERE owner_id = $1 AND status = 'OCCUPIED'`,
          [input.ownerId],
      );
      const monthly = await executor.query<{ vtype: string; cnt: number }>(
          `SELECT LOWER(CASE WHEN vehicle_type = 'Other' AND COALESCE(other_type_detail, '') <> ''
                              THEN other_type_detail ELSE vehicle_type END) AS vtype,
                  COUNT(*)::int AS cnt
             FROM registrations
            WHERE owner_id = $1 AND package_type = 'Monthly' AND status = 'Active'
              AND start_date <= NOW() AND end_date >= NOW()
            GROUP BY 1`,
          [input.ownerId],
      );
      const reserved = computeReservedTailUnits(
        allZones.rows.map((z) => ({
          id: z.id, code: z.code, totalUnits: z.total_slots,
          allowedVehicleTypes: z.allowed_vehicle_types, slotRanges: z.slot_ranges,
          isMaintenance: z.is_maintenance,
        })),
        allocs.rows.map((a) => ({
          zoneId: a.zone_id, startUnit: a.start_unit, unitSpan: a.unit_span,
          vehicleType: a.vehicle_type, isMonthly: a.is_monthly,
        })),
        new Map(monthly.rows.map((r) => [r.vtype, Number(r.cnt) || 0])),
      );
      if (reserved.has(`${zone.id}:${unit}`)) {
        throw new ConflictException(
          `Slot ${slot} is reserved for Monthly subscribers, so a Daily pass cannot take it.`,
        );
      }
    }
  }

  const unpadded = `${slot.slice(0, slot.lastIndexOf('-'))}-${unit}`;
  const vehicleNumber = input.vehicleNumber.trim().toUpperCase();
  const excludeId = input.excludeRegistrationId || null;
  const taken = () => new ConflictException(`Slot ${slot} is already taken by another vehicle.`);
  const shareable = (rows: { vehicle_type: string }[]) =>
    shareAllowance > 0 &&
    rows.length <= shareAllowance &&
    rows.every((row) => isTwoWheeler(row.vehicle_type));

  // One slot, one active pass: another active pass of this owner holding the slot blocks the assignment.
  const passClash = await executor.query<{ vehicle_type: string }>(
    `SELECT vehicle_type FROM registrations
      WHERE owner_id = $1 AND status = 'Active' AND end_date >= NOW()
        AND UPPER(COALESCE(assigned_slot, '')) IN (UPPER($2), UPPER($3))
        AND ($4::uuid IS NULL OR id <> $4)
        AND UPPER(vehicle_number) <> UPPER($5) AND EXISTS (SELECT 1 FROM entry_exit_logs e WHERE e.registration_id = registrations.id AND e.status = 'Parked')`,
    [input.ownerId, slot, unpadded, excludeId, vehicleNumber],
  );
  if (passClash.rows.length && !shareable(passClash.rows)) throw taken();

  // A live allocation covering this unit for a different vehicle blocks it, bike sub-slot sharing aside.
  const allocClash = zone
    ? await executor.query<{ vehicle_type: string; sub_slot: string; start_unit: number }>(
        `SELECT a.vehicle_type, a.sub_slot, a.start_unit
           FROM slot_allocations a
          WHERE a.owner_id = $1 AND a.zone_id = $2
            AND a.status = 'OCCUPIED'
            AND a.start_unit <= $3 AND $3 < a.start_unit + GREATEST(a.unit_span, 1)
            AND UPPER(a.vehicle_number) <> UPPER($4)
            AND ($5::uuid IS NULL OR a.registration_id IS NULL OR a.registration_id <> $5)
            AND ($6::uuid IS NULL OR a.id <> $6)`,
        [input.ownerId, zone.id, unit, vehicleNumber, excludeId, allocationId],
      )
    : await executor.query<{ vehicle_type: string; sub_slot: string; start_unit: number }>(
        `SELECT vehicle_type, sub_slot, start_unit FROM slot_allocations
          WHERE owner_id = $1 AND status = 'OCCUPIED'
            AND UPPER(slot_code) = UPPER($2)
            AND UPPER(vehicle_number) <> UPPER($3)
            AND ($4::uuid IS NULL OR registration_id IS NULL OR registration_id <> $4)`,
        [input.ownerId, slot, vehicleNumber, excludeId],
      );
  if (
    allocClash.rows.length &&
    !(
      shareable(allocClash.rows) &&
      allocClash.rows.every((row) => row.sub_slot !== 'FULL' && row.start_unit === unit)
    )
  ) {
    throw taken();
  }

  // A vehicle already parked in the slot blocks a second entry into the same slot.
  const parkedClash = await executor.query<{ vehicle_type: string }>(
    `SELECT vehicle_type FROM entry_exit_logs
      WHERE owner_id = $1 AND status = 'Parked'
        AND UPPER(COALESCE(slot_code, '')) IN (UPPER($2), UPPER($3))
        AND UPPER(vehicle_number) <> UPPER($4)
        AND ($5::uuid IS NULL OR registration_id IS NULL OR registration_id <> $5)`,
    [input.ownerId, slot, unpadded, vehicleNumber, excludeId],
  );
  if (parkedClash.rows.length && !shareable(parkedClash.rows)) throw taken();

  return slot;
}
