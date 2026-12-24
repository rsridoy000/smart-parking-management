import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type {
  CreateAllocationDto,
  CreateFloorDto,
  ReleaseAllocationDto,
  CreateZoneDto,
  ParkVehicleDto,
  UpdateParkingSettingsDto,
  UpdatePublicOriginDto,
  RenameFloorDto,
  UpdateZoneDto,
  ParkPreviewDto,
} from './parking.dto';
import {
  computeReservedTailUnits,
  isTwoWheelerType,
  requiredVehicleUnits,
  searchUnitsForVehicle,
  slotCapacityCategory,
  zoneAllowsVehicle,
  zoneSelectedTypes,
} from '../common/parking-rules';
import {
  ParkingRepository,
  type DbFloorRow,
  type DbSlotAllocationRow,
  type DbZoneRow,
} from './parking.repository';

export interface ParkingFloorRecord {
  id: string;
  ownerId: string;
  name: string;
  levelOrder: number;
  zoneCount: number;
  occupiedCount: number;
  reservedCount: number;
  canDelete: boolean;
  deleteBlockReason: string | null;
}

export interface VehicleTypeOption {
  type: string;
  icon: string;
  label: string;
  desc?: string;
}

export interface ParkingZoneRecord {
  id: string;
  ownerId: string;
  floorId: string;
  floor: string | null;
  code: string;
  name: string;
  totalUnits: number;
  occupiedSlots: number;
  availableSlots: number;
  allowedVehicleTypes: string[];
  availableVehicleTypes: VehicleTypeOption[];
  slotRanges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }>;
  isMaintenance: boolean;
  isCustom: boolean;
  occupiedCount: number;
  reservedCount: number;
  canDelete: boolean;
  deleteBlockReason: string | null;
}

export interface ZoneAllocationRecord {
  id: string;
  ownerId: string;
  registrationId: string | null;
  zoneId: string;
  startUnit: number;
  unitSpan: number;
  subSlot?: 'A' | 'B' | 'C';
  vehicleNumber: string;
  vehicleType: string;
  vehicleIcon: string;
  token?: string;
  driverName?: string;
  isMonthly: boolean;
  customerName?: string;
  entryTime: string;
  status: 'parked';

}

// Parking business logic only; every query lives in ParkingRepository.
@Injectable()
export class ParkingService {
  constructor(private readonly parkingRepo: ParkingRepository) {}

  private mapFloor(row: DbFloorRow): ParkingFloorRecord {
    return {
      id: row.id, ownerId: row.owner_id, name: row.name, levelOrder: row.floor_order,
      zoneCount: 0, occupiedCount: 0, reservedCount: 0, canDelete: true, deleteBlockReason: null,
    };
  }

  private zoneSelectedTypes(zone: {
    code?: string;
    allowedVehicleTypes?: string[] | null;
    slotRanges?: Array<{ vehicleType: string }> | null;
  }): string[] {
    return zoneSelectedTypes(zone);
  }

  private zoneAllowsVehicle(
    zone: {
      code?: string;
      allowedVehicleTypes?: string[] | null;
      slotRanges?: Array<{ vehicleType: string }> | null;
    },
    vehicleType: string,
  ): boolean {
    return zoneAllowsVehicle(zone, vehicleType);
  }

  // The vehicle choices a zone offers are decided here; the page only renders this list.
  private availableVehicleTypesForZone(zone: {
    code: string;
    allowedVehicleTypes: string[];
    slotRanges?: Array<{ vehicleType: string }>;
  }): VehicleTypeOption[] {
    const defs: Record<string, VehicleTypeOption> = {
      bike: { type: 'Bike', icon: 'two_wheeler', label: 'Bike' },
      cycle: { type: 'Cycle', icon: 'directions_bike', label: 'Cycle' },
      car: { type: 'Car', icon: 'directions_car', label: 'Car' },
      cng: { type: 'CNG', icon: 'electric_rickshaw', label: 'CNG' },
      rickshaw: { type: 'Rickshaw', icon: 'pedal_bike', label: 'Rickshaw' },
      'mini bus': { type: 'Mini Bus', icon: 'directions_bus', label: 'Mini Bus' },
      truck: { type: 'Truck', icon: 'local_shipping', label: 'Truck' },
      pickup: { type: 'Pickup', icon: 'local_shipping', label: 'Pickup' },
      ambulance: { type: 'Ambulance', icon: 'medical_services', label: 'Ambulance' },
      bus: { type: 'Bus', icon: 'directions_bus', label: 'Heavy Bus' },
      van: { type: 'Van', icon: 'airport_shuttle', label: 'Van' },
      microbus: { type: 'Microbus', icon: 'airport_shuttle', label: 'Microbus' },
    };
    const seen = new Set<string>();
    const options: VehicleTypeOption[] = [];
    for (const selected of this.zoneSelectedTypes(zone)) {
      const lower = selected.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      options.push(defs[lower] ?? { type: selected, icon: this.vehicleIcon(selected), label: selected });
    }
    if (options.length > 0) return options;
    if (zone.code === 'A') return [defs['bike'], defs['cycle']];
    if (zone.code === 'B') {
      return [defs['car'], defs['cng'], defs['rickshaw'],
        { type: 'Bike', icon: 'two_wheeler', label: 'Bike (2-Bike Slot)', desc: 'Fits 2 Bikes in this Slot' }];
    }
    return [defs['mini bus'], defs['truck'], defs['pickup'], defs['ambulance'], defs['van'], defs['bus'],
      { type: 'Car', icon: 'directions_car', label: 'Car (2-Car Slot)', desc: 'Fits 2 Cars in 1 Slot' },
      { type: 'Bike', icon: 'two_wheeler', label: 'Bike (Multi-Bike)', desc: 'Fits multiple bikes' }];
  }

  // Equal slot ranges per allowed type, built in the backend when a create request omits ranges.
  private buildEqualSlotRanges(
    totalUnits: number,
    types: string[],
  ): Array<{ fromSlot: number; toSlot: number; vehicleType: string }> {
    if (!types.length || totalUnits < 1) return [];
    const base = Math.floor(totalUnits / types.length);
    const rem = totalUnits % types.length;
    const ranges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> = [];
    let cursor = 1;
    for (let i = 0; i < types.length; i++) {
      const count = base + (i < rem ? 1 : 0);
      if (count <= 0) continue;
      const toSlot = Math.min(totalUnits, cursor + count - 1);
      ranges.push({ fromSlot: cursor, toSlot, vehicleType: types[i] });
      cursor = toSlot + 1;
    }
    return ranges;
  }

  // Smallest unused zone codes first (a deleted Zone B is offered again), then AA, AB and so on.
  private nextZoneCodes(usedCodes: Iterable<string>, count = 12): string[] {
    const used = new Set([...usedCodes].map((c) => (c || '').trim().toUpperCase()));
    const out: string[] = [];
    for (let len = 1; len <= 3 && out.length < count; len++) {
      const total = Math.pow(26, len);
      for (let i = 0; i < total && out.length < count; i++) {
        let n = i;
        let code = '';
        for (let pos = 0; pos < len; pos++) {
          code = String.fromCharCode(65 + (n % 26)) + code;
          n = Math.floor(n / 26);
        }
        if (!used.has(code)) out.push(code);
      }
    }
    return out;
  }

  private mapZone(row: DbZoneRow): ParkingZoneRecord {
    return {
      id: row.id,
      ownerId: row.owner_id,
      floorId: row.floor_id,
      floor: row.floor_name,
      code: row.code,
      name: row.name,
      totalUnits: row.total_slots,
      occupiedSlots: row.occupied_slots,
      availableSlots: Math.max(0, row.total_slots - row.occupied_slots),
      allowedVehicleTypes: row.allowed_vehicle_types ?? [],
      availableVehicleTypes: this.availableVehicleTypesForZone({
        code: row.code,
        allowedVehicleTypes: row.allowed_vehicle_types ?? [],
        slotRanges: row.slot_ranges ?? [],
      }),
      slotRanges: row.slot_ranges ?? [],
      isMaintenance: row.is_maintenance,
      isCustom: row.is_custom,
      occupiedCount: 0,
      reservedCount: 0,
      canDelete: true,
      deleteBlockReason: null,
    };
  }


  // One owner's floors, zones, parked vehicles and reserved tail units, for delete decisions.
  private async loadOwnerState(ownerId: string) {
    const [floorRows, zoneRows, allocRows, monthlySubCounts] = await Promise.all([
      this.parkingRepo.listFloors(ownerId),
      this.parkingRepo.listZones(ownerId),
      this.parkingRepo.listActiveAllocations(ownerId),
      this.parkingRepo.listMonthlySubscriptionCounts(ownerId),
    ]);
    const zones = zoneRows.map((row) => this.mapZone(row));
    const allocations = allocRows.map((row) => this.mapAllocation(row));
    return {
      floors: floorRows.map((row) => this.mapFloor(row)),
      zones,
      allocations,
      reservedMap: this.computeReservedTailUnits(zones, allocations, monthlySubCounts),
    };
  }

  // Reserved quota may move only to a remaining zone that allows that vehicle type and has a free unit.
  private reservedCanMove(
    state: Awaited<ReturnType<ParkingService['loadOwnerState']>>,
    excludeZoneIds: Set<string>,
    categories: Set<string>,
  ): boolean {
    const occupiedByZone = new Map<string, Set<number>>();
    for (const a of state.allocations) {
      const set = occupiedByZone.get(a.zoneId) ?? new Set<number>();
      for (let u = a.startUnit; u < a.startUnit + a.unitSpan; u++) set.add(u);
      occupiedByZone.set(a.zoneId, set);
    }
    for (const category of categories) {
      const lower = category.trim().toLowerCase();
      const host = state.zones.some((zone) => {
        if (excludeZoneIds.has(zone.id) || zone.isMaintenance) return false;
        if (!this.zoneAllowsVehicle(zone, lower)) return false;
        return (occupiedByZone.get(zone.id)?.size ?? 0) < zone.totalUnits;
      });
      if (!host) return false;
    }
    return true;
  }

  // Delete rule: parked vehicles always block; reserved quota blocks until another floor/zone can hold it.
  private deleteState(
    state: Awaited<ReturnType<ParkingService['loadOwnerState']>>,
    targetZoneIds: string[],
    kind: 'floor' | 'zone',
  ): { occupiedCount: number; reservedCount: number; canDelete: boolean; deleteBlockReason: string | null } {
    const target = new Set(targetZoneIds);
    const occupiedCount = state.allocations.filter((a) => target.has(a.zoneId)).length;
    const categories = new Set<string>();
    let reservedCount = 0;
    for (const [key, category] of state.reservedMap.entries()) {
      if (target.has(key.split(':')[0])) {
        reservedCount++;
        categories.add(category);
      }
    }
    if (occupiedCount > 0) {
      return {
        occupiedCount, reservedCount, canDelete: false,
        deleteBlockReason: kind === 'floor'
          ? 'This floor has parked vehicles. Exit those vehicles first; otherwise it cannot be deleted.'
          : 'This zone has parked vehicles. Exit those vehicles first; otherwise it cannot be deleted.',
      };
    }
    if (reservedCount > 0 && !this.reservedCanMove(state, target, categories)) {
      return {
        occupiedCount, reservedCount, canDelete: false,
        deleteBlockReason: kind === 'floor'
          ? 'This floor has monthly reserved data. Create another floor first; otherwise it cannot be deleted.'
          : 'This zone has monthly reserved data. Create another floor or zone first; otherwise it cannot be deleted.',
      };
    }
    return { occupiedCount, reservedCount, canDelete: true, deleteBlockReason: null };
  }

  // Floors/zones carry their backend delete decision, so the page never guesses whether delete will work.
  private async enrichStructure(ownerId: string | null) {
    const [floorRows, zoneRows] = await Promise.all([
      this.parkingRepo.listFloors(ownerId),
      this.parkingRepo.listZones(ownerId),
    ]);
    const ownerIds = [...new Set([
      ...floorRows.map((f) => f.owner_id),
      ...zoneRows.map((z) => z.owner_id),
    ])];
    const states = new Map<string, Awaited<ReturnType<ParkingService['loadOwnerState']>>>();
    for (const id of ownerIds) states.set(id, await this.loadOwnerState(id));
    const floors = floorRows.map((row) => {
      const floor = this.mapFloor(row);
      const state = states.get(row.owner_id)!;
      const zoneIds = state.zones.filter((z) => z.floorId === row.id).map((z) => z.id);
      return { ...floor, zoneCount: zoneIds.length, ...this.deleteState(state, zoneIds, 'floor') };
    });
    const zones = zoneRows.map((row) => {
      const zone = this.mapZone(row);
      const state = states.get(row.owner_id)!;
      return { ...zone, ...this.deleteState(state, [row.id], 'zone') };
    });
    const nextZoneCodesByOwner: Record<string, string[]> = {};
    for (const id of ownerIds) {
      nextZoneCodesByOwner[id] = this.nextZoneCodes(
        zones.filter((z) => z.ownerId === id).map((z) => z.code),
      );
    }
    return { floors, zones, nextZoneCodesByOwner };
  }

  async findAllZones(caller: AuthUser) {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const { zones, nextZoneCodesByOwner } = await this.enrichStructure(ownerId);
    return { zones, nextZoneCodesByOwner };
  }

  async findAllFloors(caller: AuthUser) {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const { floors, nextZoneCodesByOwner } = await this.enrichStructure(ownerId);
    return { floors, nextZoneCodesByOwner };
  }

  async createFloorWithZones(
    dto: CreateFloorDto,
    caller: AuthUser,
  ): Promise<{ floor: ParkingFloorRecord; zones: ParkingZoneRecord[] }> {
    const ownerId = await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId);
    if (!ownerId) {
      throw new BadRequestException(
        'Super-admin must select an owner (ownerId) to create a floor; no owner was guessed',
      );
    }
    // Missing code, name or ranges are filled by the backend, never guessed by the page.
    const existing = await this.parkingRepo.listZones(ownerId);
    const usedCodes = existing.map((z) => z.code);
    const zonesInput = dto.zones.map((zone) => {
      const code = zone.code?.trim().toUpperCase() || this.nextZoneCodes(usedCodes, 1)[0];
      if (usedCodes.some((used) => used.trim().toUpperCase() === code)) {
        throw new ConflictException(
          `Zone code ${code} already exists for this owner. Pick a different code.`,
        );
      }
      usedCodes.push(code);
      return {
        name: zone.name?.trim() || `Zone ${code}`,
        code,
        totalUnits: zone.totalUnits,
        allowedVehicleTypes: zone.allowedVehicleTypes,
        slotRanges: zone.slotRanges?.length
          ? zone.slotRanges
          : this.buildEqualSlotRanges(zone.totalUnits, zone.allowedVehicleTypes),
      };
    });
    const { floor, zones } = await this.parkingRepo.createFloorWithZones(ownerId, {
      floorName: dto.floorName,
      zones: zonesInput,
    });
    return {
      floor: this.mapFloor(floor),
      zones: zones.map((row) => this.mapZone(row)),
    };
  }

  async renameFloor(
    id: string,
    dto: RenameFloorDto,
    caller: AuthUser,
  ): Promise<ParkingFloorRecord> {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const row = await this.parkingRepo.renameFloor(
      ownerId, id, dto.name?.trim() || undefined, dto.levelOrder,
    );
    return this.mapFloor(row);
  }

  async deleteFloor(id: string, caller: AuthUser): Promise<{ deleted: boolean }> {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const floors = await this.parkingRepo.listFloors(ownerId);
    const floor = floors.find((f) => f.id === id);
    if (!floor) throw new NotFoundException('Floor not found for this owner');
    // The park lock keeps a vehicle from entering while the delete decision is made.
    return this.parkingRepo.withParkLock(floor.owner_id, async () => {
      const state = await this.loadOwnerState(floor.owner_id);
      const zoneIds = state.zones.filter((z) => z.floorId === id).map((z) => z.id);
      const decision = this.deleteState(state, zoneIds, 'floor');
      if (!decision.canDelete) throw new ConflictException(decision.deleteBlockReason!);
      await this.parkingRepo.deleteFloor(ownerId, id);
      return { deleted: true };
    });
  }

  async updateZone(
    id: string,
    dto: UpdateZoneDto,
    caller: AuthUser,
  ): Promise<ParkingZoneRecord> {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    // A named target owner must exist for super-admin and must be the caller's own owner otherwise.
    const targetOwnerId = dto.ownerId
      ? await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId)
      : undefined;
    const row = await this.parkingRepo.updateZone(ownerId, id, {
      ...dto,
      ownerId: targetOwnerId ?? undefined,
    });
    return this.mapZone(row);
  }

  private mapAllocation(row: DbSlotAllocationRow): ZoneAllocationRecord {
    return {
      id: row.id,
      ownerId: row.owner_id,
      registrationId: row.registration_id,
      zoneId: row.zone_id,
      startUnit: row.start_unit,
      unitSpan: row.unit_span,
      subSlot: row.sub_slot === 'FULL' ? undefined : row.sub_slot,
      vehicleNumber: row.vehicle_number,
      vehicleType: row.vehicle_type,
      vehicleIcon: row.vehicle_icon ?? 'directions_car',
      token: row.token ?? undefined,
      driverName: row.driver_name ?? undefined,
      isMonthly: row.is_monthly,
      customerName: row.customer_name ?? undefined,
      entryTime: new Date(row.allocated_at).toISOString(),
      status: 'parked',
    };
  }

  async findAllAllocations(caller: AuthUser): Promise<ZoneAllocationRecord[]> {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const rows = await this.parkingRepo.listActiveAllocations(ownerId);
    return rows.map((row) => this.mapAllocation(row));
  }

  async createAllocation(
    dto: CreateAllocationDto,
    caller: AuthUser,
  ): Promise<ZoneAllocationRecord> {
    const ownerId = await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId);
    if (!ownerId) {
      throw new BadRequestException(
        'Super-admin must select an owner (ownerId) to allocate a slot; no owner was guessed',
      );
    }
    // Direct allocation is park with a clicked slot: same maintenance, category, reservation, span and duplicate rules.
    return this.parkingRepo.withParkLock(ownerId, async () => {
      const parked = await this.parkVehicleLocked({
        zoneId: dto.zoneId,
        vehicleNumber: dto.vehicleNumber,
        vehicleType: dto.vehicleType,
        token: dto.token,
        driverName: dto.driverName,
        customerName: dto.customerName,
        isMonthly: dto.isMonthly,
        targetStartUnit: dto.startUnit,
        targetSubSlot: dto.subSlot,
        ownerId,
      }, ownerId);
      if (!parked.success || !parked.allocation) {
        throw new BadRequestException(parked.message);
      }
      return parked.allocation;
    });
  }

  async releaseAllocationByKey(
    dto: ReleaseAllocationDto,
    caller: AuthUser,
  ): Promise<{ released: number }> {
    // Super-admin key release needs an owner scope; exact allocation id is the only unscoped path.
    if (caller.role === 'super-admin' && !dto.ownerId && !dto.allocationId) {
      throw new BadRequestException(
        'Super-admin must select an owner (ownerId) to release by token or plate, or release the exact slot.',
      );
    }
    const ownerId =
      caller.role === 'super-admin' && dto.ownerId
        ? await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId)
        : await this.parkingRepo.resolveOwnerId(caller);
    const released = await this.parkingRepo.releaseAllocationByKey(
      ownerId,
      dto.key,
      dto.allocationId,
    );
    return { released };
  }


  async findSettings(
    caller: AuthUser,
    requestedOwnerId?: string,
  ): Promise<Record<string, unknown>> {
    const requested = requestedOwnerId?.trim() || undefined;
    let ownerId: string | null;
    if (caller.role === 'super-admin') {
      // No owner named: the only owner's settings load automatically; several owners still need a pick.
      if (!requested) {
        const soleOwnerId = await this.parkingRepo.resolveSoleOwnerId();
        if (!soleOwnerId) return {};
        const soleRows = await this.parkingRepo.listSettings(soleOwnerId);
        const soleSettings: Record<string, unknown> = {};
        for (const row of soleRows) soleSettings[row.key] = row.value;
        return soleSettings;
      }
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requested)) {
        throw new BadRequestException('ownerId must be a valid owner id.');
      }
      ownerId = await this.parkingRepo.resolveWriteOwnerId(caller, requested);
    } else {
      ownerId = await this.parkingRepo.resolveOwnerId(caller);
      if (!ownerId) return {};
      if (requested && requested !== ownerId) {
        throw new BadRequestException(
          'ownerId does not match your own owner account, so these parking settings are blocked.',
        );
      }
    }
    const rows = await this.parkingRepo.listSettings(ownerId);
    const settings: Record<string, unknown> = {};
    for (const row of rows) settings[row.key] = row.value;
    return settings;
  }

  // Settings values are shape-checked before save so a bad type or a huge blob can never land in the DB.
  private cleanSettingValue(key: string, value: unknown): unknown {
    const bad = (want: string) =>
      new BadRequestException(`Parking setting "${key}" must be ${want}.`);
    const text = (v: unknown, max: number): string => {
      if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw bad('short text');
      return v.trim();
    };
    const num = (v: unknown, min: number, max: number): number => {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad('a number in range');
      return v;
    };
    const flag = (v: unknown): boolean => {
      if (typeof v !== 'boolean') throw bad('true or false');
      return v;
    };
    const rows = (v: unknown, max: number): Record<string, unknown>[] => {
      if (!Array.isArray(v) || v.length > max) throw bad(`a list of at most ${max} items`);
      return v.map((row) => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw bad('a list of objects');
        return row as Record<string, unknown>;
      });
    };
    // Unknown fields inside a row are dropped, never stored.
    const pick = (row: Record<string, unknown>, fields: Record<string, (v: unknown) => unknown>) => {
      const out: Record<string, unknown> = {};
      for (const [field, check] of Object.entries(fields)) {
        if (field in row) out[field] = check(row[field]);
      }
      return out;
    };
    const label = {
      id: (v: unknown) => text(v, 64),
      type: (v: unknown) => text(v, 64),
      name: (v: unknown) => text(v, 80),
      displayNameBn: (v: unknown) => text(v, 80),
      icon: (v: unknown) => text(v, 64),
      color: (v: unknown) => text(v, 32),
      badgeBg: (v: unknown) => text(v, 32),
      badgeColor: (v: unknown) => text(v, 32),
    };
    let clean: unknown;
    if (key === 'buildingName') {
      clean = text(value, 120);
    } else if (key === 'totalPhysicalSlots') {
      clean = num(value, 0, 1_000_000);
      if (!Number.isInteger(clean)) throw bad('a whole number');
    } else if (key === 'maintenanceSlots') {
      if (!Array.isArray(value) || value.length > 5000) throw bad('a list of at most 5000 slots');
      clean = value.map((slot) =>
        typeof slot === 'string' ? text(slot, 64) : num(slot, 0, 1_000_000),
      );
    } else if (key === 'vehicleUnits') {
      clean = rows(value, 50).map((row) => {
        const picked = pick(row, {
          ...label,
          unitSize: (v) => num(v, 0.01, 1000),
          isActive: flag,
          isCustom: flag,
        }) as Record<string, unknown>;
        // Truck always takes exactly 1 slot; never save the old 6 back.
        if (String(picked['type'] ?? picked['id'] ?? '').toLowerCase() === 'truck') picked['unitSize'] = 1;
        return picked;
      });
    } else {
      clean = rows(value, 50).map((row) =>
        pick(row, {
          ...label,
          slotPrefix: (v) => text(v, 10),
          totalSlots: (v) => num(v, 0, 100_000),
          requiredSlots: (v) => num(v, 0, 1000),
          hasPlateNumber: flag,
          isActive: flag,
        }),
      ).map((row) => {
        const picked = row as Record<string, unknown>;
        if (String(picked['type'] ?? picked['id'] ?? '').toLowerCase() === 'truck') picked['requiredSlots'] = 1;
        return picked;
      });
    }
    if (JSON.stringify(clean).length > 65_536) throw bad('smaller (max 64KB)');
    return clean;
  }

  async updateSettings(
    dto: UpdateParkingSettingsDto,
    caller: AuthUser,
  ): Promise<Record<string, unknown>> {
    const ownerId = await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId);
    if (!ownerId) {
      throw new BadRequestException(
        'Super-admin must select an owner (ownerId) to save parking settings; no owner was guessed',
      );
    }
    const allowed = [
      'vehicleUnits',
      'buildingName',
      'maintenanceSlots',
      'slotCapacities',
      'totalPhysicalSlots',
    ];
    const clean: Record<string, unknown> = {};
    for (const key of allowed) {
      if (key in dto.settings) clean[key] = this.cleanSettingValue(key, dto.settings[key]);
    }
    await this.parkingRepo.upsertSettings(ownerId, clean);
    return this.findSettings(caller, ownerId);
  }

  // QR origin is owner-scoped: an owner writes only their own key, super-admin/local tunnel writes the global fallback.
  private publicOriginKey(ownerId: string | null): string {
    return ownerId ? `qr_public_origin:${ownerId}` : 'qr_public_origin';
  }

  async getPublicOrigin(caller?: AuthUser): Promise<{ origin: string | null; updatedAt: string | null }> {
    const ownerId = caller ? await this.parkingRepo.resolveOwnerId(caller) : null;
    // Own owner's origin wins; the global tunnel origin is the fallback for everyone else.
    let row = ownerId ? await this.parkingRepo.getAppSetting(this.publicOriginKey(ownerId)) : null;
    if (!row || typeof row.value !== 'string' || !row.value.trim()) {
      row = await this.parkingRepo.getAppSetting('qr_public_origin');
    }
    const origin =
      row && typeof row.value === 'string' && row.value.trim()
        ? row.value.trim().replace(/\/+$/, '')
        : null;
    return { origin, updatedAt: row?.updatedAt ?? null };
  }

  async setPublicOrigin(
    dto: UpdatePublicOriginDto,
    caller?: AuthUser,
  ): Promise<{ origin: string; updatedAt: string | null }> {
    let url: URL;
    try {
      url = new URL(dto.origin.trim());
    } catch {
      throw new BadRequestException('Public origin must be a valid https URL.');
    }
    const host = url.hostname.toLowerCase();
    const isPrivate =
      host === 'localhost' ||
      host.endsWith('.local') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === '::1';
    // A localhost/LAN origin must never overwrite the tunnel origin, or phone scans break again.
    if (url.protocol !== 'https:' || isPrivate) {
      throw new BadRequestException(
        'Public origin must be a public https URL (tunnel or domain), not localhost or LAN.',
      );
    }
    const origin = url.origin;
    const ownerId = caller ? await this.parkingRepo.resolveOwnerId(caller) : null;
    await this.parkingRepo.setAppSetting(this.publicOriginKey(ownerId), origin);
    const saved = await this.getPublicOrigin(caller);
    return { origin, updatedAt: saved.updatedAt };
  }

  async createZone(dto: CreateZoneDto, caller: AuthUser): Promise<ParkingZoneRecord> {
    const ownerId = await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId);
    if (!ownerId) {
      throw new BadRequestException(
        'Super-admin must select an owner (ownerId) to create a zone; no owner was guessed',
      );
    }
    // Missing code, name or ranges are filled by the backend, never guessed by the page.
    const existing = await this.parkingRepo.listZones(ownerId);
    const code = dto.code?.trim().toUpperCase()
      || this.nextZoneCodes(existing.map((z) => z.code), 1)[0];
    if (existing.some((z) => z.code.trim().toUpperCase() === code)) {
      throw new ConflictException(
        `Zone code ${code} already exists for this owner. Pick a different code.`,
      );
    }
    const allowedVehicleTypes = dto.allowedVehicleTypes ?? ['Car', 'Bike'];
    const row = await this.parkingRepo.createZone(ownerId, {
      floorId: dto.floorId,
      name: dto.name?.trim() || `Zone ${code}`,
      code,
      totalUnits: dto.totalUnits,
      allowedVehicleTypes,
      slotRanges: dto.slotRanges?.length
        ? dto.slotRanges
        : this.buildEqualSlotRanges(dto.totalUnits, allowedVehicleTypes),
    });
    return this.mapZone(row);
  }

  async deleteZone(id: string, caller: AuthUser): Promise<{ deleted: boolean }> {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const zones = await this.parkingRepo.listZones(ownerId);
    const zone = zones.find((z) => z.id === id);
    if (!zone) throw new NotFoundException('Zone not found for this owner');
    // The park lock keeps a vehicle from entering while the delete decision is made.
    return this.parkingRepo.withParkLock(zone.owner_id, async () => {
      const state = await this.loadOwnerState(zone.owner_id);
      const decision = this.deleteState(state, [id], 'zone');
      if (!decision.canDelete) throw new ConflictException(decision.deleteBlockReason!);
      await this.parkingRepo.deleteZone(ownerId, id);
      return { deleted: true };
    });
  }


  // Park-modal fit check in the backend: allowed type, slot category, span and occupancy.
  async parkPreview(dto: ParkPreviewDto, caller: AuthUser) {
    const scopeOwnerId = dto.ownerId
      ? await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId)
      : await this.parkingRepo.resolveOwnerId(caller);
    const zoneRows = await this.parkingRepo.listZones(scopeOwnerId);
    const zoneRow = zoneRows.find((z) => z.id === dto.zoneId);
    if (!zoneRow) {
      return { slotCodes: [], isAvailable: false, errorMessage: 'Selected Zone not found!', requiredSlots: 1 };
    }
    const zone = this.mapZone(zoneRow);
    const searchType = dto.vehicleType.trim().toLowerCase();
    const start = dto.targetStartUnit ?? 1;
    if (start < 1 || start > zone.totalUnits) {
      return {
        slotCodes: [], isAvailable: false, requiredSlots: 1,
        capacityCategory: this.slotCapacityCategory(zoneRow, start), designatedType: null,
        availableVehicleTypes: zone.availableVehicleTypes,
        errorMessage: `Slot ${zone.code}-${String(start).padStart(2, '0')} is outside ${zone.name} (1..${zone.totalUnits}).`,
      };
    }
    const capacityCategory = this.slotCapacityCategory(zoneRow, start);
    const designatedType = (zone.slotRanges.find(
      (r) => start >= r.fromSlot && start <= r.toSlot,
    )?.vehicleType) ?? null;
    const base = {
      capacityCategory, designatedType,
      availableVehicleTypes: zone.availableVehicleTypes,
    };
    if (zone.isMaintenance) {
      return {
        ...base, slotCodes: [], isAvailable: false, requiredSlots: 1,
        errorMessage: `${zone.name} is currently under maintenance.`,
      };
    }
    if (!this.zoneAllowsVehicle(zone, searchType)) {
      // Not selected here means it parks in a selected zone instead, never a dead-end error.
      const allocRows = await this.parkingRepo.listActiveAllocations(zone.ownerId);
      const occupiedByZone = new Map<string, number>();
      for (const a of allocRows) occupiedByZone.set(a.zone_id, (occupiedByZone.get(a.zone_id) ?? 0) + 1);
      const candidates = zoneRows
        .map((row) => this.mapZone(row))
        .filter((z) => z.id !== zone.id && z.ownerId === zone.ownerId && !z.isMaintenance
          && this.zoneAllowsVehicle(z, searchType));
      const suggested = candidates.find((z) => (occupiedByZone.get(z.id) ?? 0) < z.totalUnits)
        ?? candidates[0] ?? null;
      return {
        ...base, slotCodes: [], isAvailable: false, requiredSlots: 1,
        suggestedZone: suggested
          ? { id: suggested.id, name: suggested.name, code: suggested.code, floorId: suggested.floorId }
          : null,
        availableVehicleTypes: suggested?.availableVehicleTypes ?? zone.availableVehicleTypes,
        errorMessage: suggested
          ? `${dto.vehicleType} is not selected in ${zone.name}, so ${suggested.name} was selected automatically.`
          : `${dto.vehicleType} is not selected in any zone, so parking is not available. In Zone Settings, select ${dto.vehicleType} in the zone where you want to keep it.`,
      };
    }
    const is2Wheeler = isTwoWheelerType(searchType);
    if (capacityCategory === 'bike' && !is2Wheeler) {
      return {
        ...base, slotCodes: [], isAvailable: false, requiredSlots: 1,
        errorMessage: `${zone.name} is strictly reserved for 2-Wheelers (Bike and Cycle) only! Cars cannot park in Bike/Cycle slots.`,
      };
    }
    // Required span is the same shared rule park uses, so preview and park can never disagree.
    const settingsRows = await this.parkingRepo.listSettings(zone.ownerId);
    const requiredSlots = requiredVehicleUnits(zone.code, searchType, settingsRows);
    const allocRows = await this.parkingRepo.listActiveAllocations(zone.ownerId);
    const allocations = allocRows
      .map((row) => this.mapAllocation(row))
      .filter((a) => a.zoneId === zone.id);
    const codeOf = (u: number) => `${zone.code}-${String(u).padStart(2, '0')}`;
    // Explicit Daily preview never calls a monthly-reserved unit available.
    let reservedUnits = new Set<number>();
    if (dto.isMonthly === false) {
      const monthlyCounts = await this.parkingRepo.listMonthlySubscriptionCounts(zone.ownerId);
      const reserved = computeReservedTailUnits(
        zoneRows.filter((z) => z.owner_id === zone.ownerId).map((z) => {
          const mapped = this.mapZone(z);
          return {
            id: mapped.id, code: mapped.code, totalUnits: mapped.totalUnits,
            allowedVehicleTypes: mapped.allowedVehicleTypes, slotRanges: mapped.slotRanges,
            isMaintenance: mapped.isMaintenance,
          };
        }),
        allocRows.map((row) => this.mapAllocation(row)),
        monthlyCounts,
      );
      reservedUnits = new Set(
        [...reserved.keys()]
          .filter((key) => key.startsWith(`${zone.id}:`))
          .map((key) => Number(key.split(':')[1])),
      );
      if (reservedUnits.has(start)) {
        return {
          ...base, slotCodes: [codeOf(start)], isAvailable: false, requiredSlots,
          errorMessage: `Slot ${codeOf(start)} is reserved for Monthly subscribers!`,
        };
      }
    }
    if (capacityCategory === 'car' && searchType === 'bike') {
      const bikesInSlot = allocations.filter(
        (a) => a.startUnit === start && a.vehicleType.toLowerCase() === 'bike',
      );
      const hasCar = allocations.some(
        (a) => a.startUnit === start && a.vehicleType.toLowerCase() !== 'bike',
      );
      const isAvailable = !hasCar && bikesInSlot.length < 2;
      return {
        ...base, slotCodes: [codeOf(start)], isAvailable, requiredSlots,
        errorMessage: isAvailable ? undefined : `Slot ${codeOf(start)} is already fully occupied!`,
      };
    }
    if (capacityCategory === 'heavy' && is2Wheeler) {
      const bikesInSlot = allocations.filter(
        (a) => a.startUnit === start && ['bike', 'cycle'].includes(a.vehicleType.toLowerCase()),
      );
      const hasOther = allocations.some(
        (a) => a.startUnit === start && !['bike', 'cycle'].includes(a.vehicleType.toLowerCase()),
      );
      if (hasOther) {
        return {
          ...base, slotCodes: [codeOf(start)], isAvailable: false, requiredSlots,
          errorMessage: `Slot ${codeOf(start)} is occupied by another vehicle type!`,
        };
      }
      if (bikesInSlot.length >= 3) {
        return {
          ...base, slotCodes: [codeOf(start)], isAvailable: false, requiredSlots,
          errorMessage: `Slot ${codeOf(start)} already has 3 2-wheelers parked!`,
        };
      }
      return { ...base, slotCodes: [codeOf(start)], isAvailable: true, requiredSlots, errorMessage: undefined };
    }
    const slotCodes: string[] = [];
    let isAvailable = true;
    for (let u = start; u < start + requiredSlots; u++) {
      if (u > zone.totalUnits) {
        isAvailable = false;
        break;
      }
      slotCodes.push(codeOf(u));
      if (reservedUnits.has(u)
        || this.slotCapacityCategory(zoneRow, u) === 'bike' && !is2Wheeler
        || allocations.some((a) => u >= a.startUnit && u < a.startUnit + a.unitSpan)) {
        isAvailable = false;
      }
    }
    return {
      ...base, slotCodes, isAvailable, requiredSlots,
      errorMessage: isAvailable
        ? undefined
        : `Space Error: ${dto.vehicleType} requires ${requiredSlots} slots, but slot ${slotCodes[slotCodes.length - 1] || 'ahead'} is already occupied or exceeds row boundary!`,
    };
  }

  // All parking rules live here in the backend; the frontend only sends the request.
  async parkVehicle(
    dto: ParkVehicleDto,
    caller: AuthUser,
  ): Promise<{ success: boolean; message: string; allocation?: ZoneAllocationRecord }> {
    const ownerId = await this.parkingRepo.resolveWriteOwnerId(caller, dto.ownerId);
    if (!ownerId) {
      return {
        success: false,
        message:
          'Super-admin must select an owner for parking; no owner was guessed.',
      };
    }
    // Serialized per owner so two gates can never take the same slot at once.
    return this.parkingRepo.withParkLock(ownerId, () =>
      this.parkVehicleLocked(dto, ownerId),
    );
  }

  private async parkVehicleLocked(
    dto: ParkVehicleDto,
    ownerId: string,
  ): Promise<{ success: boolean; message: string; allocation?: ZoneAllocationRecord }> {

    let searchType = (dto.vehicleType || '').trim();
    if (searchType.toLowerCase() === 'other' && dto.otherTypeDetail) {
      searchType = dto.otherTypeDetail.trim();
    }
    const lower = searchType.toLowerCase();
    const is2Wheeler = isTwoWheelerType(lower);
    const icon = this.vehicleIcon(searchType);

    const allZones = await this.parkingRepo.listZones(ownerId);
    const requestedZone = allZones.find((z) => z.id === dto.zoneId);
    if (!requestedZone) {
      return { success: false, message: 'Selected Zone not found!' };
    }
    // A clicked target outside the zone can never park; reject before any allocation is written.
    if (dto.targetStartUnit && (dto.targetStartUnit < 1 || dto.targetStartUnit > requestedZone.total_slots)) {
      return {
        success: false,
        message: `Slot ${requestedZone.code}-${String(dto.targetStartUnit).padStart(2, '0')} is outside ${requestedZone.name} (1..${requestedZone.total_slots}).`,
      };
    }

    const allAllocRows = await this.parkingRepo.listActiveAllocations(ownerId);
    const allAllocs = allAllocRows.map((r) => this.mapAllocation(r));

    // One vehicle, one place: block duplicate park of the same token/plate.
    const cleanToken = (dto.token || '').trim().toUpperCase();
    const cleanPlate = (dto.vehicleNumber || '').trim().toUpperCase();
    const duplicate = allAllocs.find(
      (a) =>
        (cleanToken && (a.token || '').trim().toUpperCase() === cleanToken) ||
        (cleanPlate && (a.vehicleNumber || '').trim().toUpperCase() === cleanPlate),
    );
    if (duplicate) {
      return {
        success: false,
        message: `Vehicle "${dto.vehicleNumber}" is already parked in this parking area!`,
        allocation: duplicate,
      };
    }
    const settingsRows = await this.parkingRepo.listSettings(ownerId);
    const monthlySubCounts = await this.parkingRepo.listMonthlySubscriptionCounts(ownerId);
    const reservedMap = this.computeReservedTailUnits(
      allZones.map((z) => this.mapZone(z)),
      allAllocs,
      monthlySubCounts,
    );

    // A clicked slot is tried first, but a vehicle not selected there auto-parks in a selected zone.
    const candidateZones = [
      requestedZone,
      ...allZones.filter((z) => z.id !== requestedZone.id && !z.is_maintenance),
    ];

    let lastFailure = `"${searchType}" could not be parked in ${requestedZone.name}.`;
    let reservedFailure = '';
    let anySelectedZone = false;
    let requestedNotSelected = false;

    for (const zone of candidateZones) {
      if (zone.is_maintenance) {
        lastFailure = `${zone.name} is currently under maintenance.`;
        continue;
      }

      if (!this.zoneAllowsVehicle(
        { code: zone.code, allowedVehicleTypes: zone.allowed_vehicle_types, slotRanges: zone.slot_ranges }, lower,
      )) {
        if (zone.id === requestedZone.id) requestedNotSelected = true;
        continue;
      }
      anySelectedZone = true;

      const existing = allAllocRows.filter((a) => a.zone_id === zone.id);
      const occupiedUnits = new Set<number>();
      for (const a of existing) {
        for (let u = a.start_unit; u < a.start_unit + a.unit_span; u++) {
          occupiedUnits.add(u);
        }
      }

      const isUnitBlockedForDaily = (u: number): boolean => {
        if (dto.isMonthly) return false;
        return reservedMap.has(`${zone.id}:${u}`);
      };

      // 1. Specific target unit requested, only inside the clicked zone itself.
      if (dto.targetStartUnit && zone.id === requestedZone.id) {
        const u = dto.targetStartUnit;
        const slotCat = this.slotCapacityCategory(zone, u);
        if (slotCat === 'bike' && !is2Wheeler) {
          return {
            success: false,
            message: `${zone.name} Slot ${zone.code}-${String(u).padStart(2, '0')} is for 2-Wheelers (Bike & Cycle) only!`,
          };
        }
        if (isUnitBlockedForDaily(u)) {
          return {
            success: false,
            message: `Slot ${zone.code}-${String(u).padStart(2, '0')} is reserved for Monthly subscribers!`,
          };
        }

        const bikesAtU = existing.filter(
          (a) => a.start_unit === u && isTwoWheelerType(a.vehicle_type),
        );
        const canSplit = (slotCat === 'car' && lower === 'bike') || (slotCat === 'heavy' && is2Wheeler);

        if (canSplit) {
          const maxPerSlot = slotCat === 'heavy' ? 3 : 2;
          const hasOther = existing.some(
            (a) => a.start_unit === u && !isTwoWheelerType(a.vehicle_type),
          );
          if (hasOther) {
            return { success: false, message: `Slot ${zone.code}-${String(u).padStart(2, '0')} is already occupied by another vehicle type!` };
          }
          if (bikesAtU.length >= maxPerSlot) {
            return { success: false, message: `Slot ${zone.code}-${String(u).padStart(2, '0')} already has max ${maxPerSlot} 2-wheelers parked!` };
          }
          const usedSubs = new Set(bikesAtU.map((b) => b.sub_slot));
          const chosenSub: 'A' | 'B' | 'C' =
            dto.targetSubSlot && !usedSubs.has(dto.targetSubSlot)
              ? dto.targetSubSlot
              : !usedSubs.has('A')
                ? 'A'
                : !usedSubs.has('B')
                  ? 'B'
                  : 'C';

          const row = await this.parkingRepo.createZoneAllocation(ownerId, {
            zoneId: zone.id,
            startUnit: u,
            unitSpan: 1,
            subSlot: chosenSub,
            vehicleNumber: dto.vehicleNumber.trim().toUpperCase(),
            vehicleType: searchType,
            vehicleIcon: icon,
            token: dto.token,
            driverName: dto.driverName?.trim() || 'Driver',
            isMonthly: !!dto.isMonthly,
            customerName: dto.customerName || dto.driverName,
          });
          return {
            success: true,
            message: `Successfully parked in ${zone.name} Slot ${zone.code}-${String(u).padStart(2, '0')} (${searchType} ${chosenSub})!`,
            allocation: this.mapAllocation(row),
          };
        }

        // Park takes the same span preview promised; every unit in the span must fit and be free.
        const unitSpan = requiredVehicleUnits(zone.code, lower, settingsRows);
        for (let unit = u; unit < u + unitSpan; unit++) {
          if (unit > zone.total_slots) {
            return {
              success: false,
              message: `Space Error: ${searchType} requires ${unitSpan} slots, but slot ${zone.code}-${String(u).padStart(2, '0')} exceeds ${zone.name} boundary!`,
            };
          }
          if (this.slotCapacityCategory(zone, unit) === 'bike' && !is2Wheeler) {
            return {
              success: false,
              message: `${zone.name} Slot ${zone.code}-${String(unit).padStart(2, '0')} is for 2-Wheelers (Bike & Cycle) only!`,
            };
          }
          if (isUnitBlockedForDaily(unit)) {
            return {
              success: false,
              message: `Slot ${zone.code}-${String(unit).padStart(2, '0')} is reserved for Monthly subscribers!`,
            };
          }
          if (occupiedUnits.has(unit)) {
            return { success: false, message: `Slot ${zone.code}-${String(unit).padStart(2, '0')} is already occupied!` };
          }
        }
        const row = await this.parkingRepo.createZoneAllocation(ownerId, {
          zoneId: zone.id,
          startUnit: u,
          unitSpan,
          vehicleNumber: dto.vehicleNumber.trim().toUpperCase(),
          vehicleType: searchType,
          vehicleIcon: icon,
          token: dto.token,
          driverName: dto.driverName?.trim() || 'Driver',
          isMonthly: !!dto.isMonthly,
          customerName: dto.customerName || dto.driverName,
        });
        return {
          success: true,
          message: `Successfully parked in ${zone.name} (Slot ${zone.code}-${String(u).padStart(2, '0')})!`,
          allocation: this.mapAllocation(row),
        };
      }

      // 2. Auto-allocation: first check partially-filled 2-wheeler slots (only if Bike/2-wheeler)
      if (is2Wheeler) {
        const partial = existing.find((a) => {
          const cat = this.slotCapacityCategory(zone, a.start_unit);
          const maxPerSlot = cat === 'heavy' ? 3 : cat === 'car' && lower === 'bike' ? 2 : 1;
          if (maxPerSlot <= 1) return false;
          const atUnit = existing.filter((x) => x.start_unit === a.start_unit);
          const all2W = atUnit.every((x) => isTwoWheelerType(x.vehicle_type));
          return all2W && atUnit.length < maxPerSlot && !isUnitBlockedForDaily(a.start_unit);
        });
        if (partial) {
          const atUnit = existing.filter((x) => x.start_unit === partial.start_unit);
          const usedSubs = new Set(atUnit.map((b) => b.sub_slot));
          const chosenSub: 'A' | 'B' | 'C' = !usedSubs.has('A') ? 'A' : !usedSubs.has('B') ? 'B' : 'C';
          const row = await this.parkingRepo.createZoneAllocation(ownerId, {
            zoneId: zone.id,
            startUnit: partial.start_unit,
            unitSpan: 1,
            subSlot: chosenSub,
            vehicleNumber: dto.vehicleNumber.trim().toUpperCase(),
            vehicleType: searchType,
            vehicleIcon: icon,
            token: dto.token,
            driverName: dto.driverName?.trim() || 'Driver',
            isMonthly: !!dto.isMonthly,
            customerName: dto.customerName || dto.driverName,
          });
          return {
            success: true,
            message: `Successfully parked in ${zone.name} Slot ${zone.code}-${String(partial.start_unit).padStart(2, '0')} (${searchType} ${chosenSub})!`,
            allocation: this.mapAllocation(row),
          };
        }
      }

      // 3. Lowest available slot first (A-01 freed -> next gets A-01), respecting tail reservation
      const candidateUnits = this.searchUnitsForVehicle(zone, lower);
      const autoSpan = (startUnit: number) => {
        const cat = this.slotCapacityCategory(zone, startUnit);
        return (cat === 'car' && lower === 'bike') || (cat === 'heavy' && is2Wheeler)
          ? 1
          : requiredVehicleUnits(zone.code, lower, settingsRows);
      };
      let chosenStart: number | null = null;
      let chosenSpan = 1;
      let freeButReserved = 0;
      for (const u of candidateUnits) {
        const span = autoSpan(u);
        let fits = true;
        for (let unit = u; unit < u + span; unit++) {
          if (unit > zone.total_slots || occupiedUnits.has(unit)) {
            fits = false;
            break;
          }
          if (this.slotCapacityCategory(zone, unit) === 'bike' && !is2Wheeler) {
            fits = false;
            break;
          }
          if (isUnitBlockedForDaily(unit)) {
            freeButReserved++;
            fits = false;
            break;
          }
        }
        if (!fits) continue;
        chosenStart = u;
        chosenSpan = span;
        break;
      }

      if (chosenStart !== null) {
        const slotCat = this.slotCapacityCategory(zone, chosenStart);
        const subSlot =
          (slotCat === 'car' && lower === 'bike') || (slotCat === 'heavy' && is2Wheeler)
            ? ('A' as const)
            : undefined;
        const row = await this.parkingRepo.createZoneAllocation(ownerId, {
          zoneId: zone.id,
          startUnit: chosenStart,
          unitSpan: chosenSpan,
          subSlot,
          vehicleNumber: dto.vehicleNumber.trim().toUpperCase(),
          vehicleType: searchType,
          vehicleIcon: icon,
          token: dto.token,
          driverName: dto.driverName?.trim() || 'Driver',
          isMonthly: !!dto.isMonthly,
          customerName: dto.customerName || dto.driverName,
        });
        const shiftedNote = zone.id !== requestedZone.id
          ? requestedNotSelected
            ? ` (${searchType} is not selected in ${requestedZone.name}, so ${zone.name} was selected automatically)`
            : ` (shifted to ${zone.floor_name || 'next floor'})`
          : '';
        return {
          success: true,
          message: `Successfully parked in ${zone.name} (Slot ${zone.code}-${String(chosenStart).padStart(2, '0')})${shiftedNote}!`,
          allocation: this.mapAllocation(row),
        };
      }

      if (freeButReserved > 0) {
        reservedFailure = `No daily space for ${searchType} in ${zone.name}: ${freeButReserved} free slot(s) are reserved for monthly subscribers. Registration is available with a monthly package; otherwise, please try another zone or floor.`;
      }
      lastFailure = `${zone.name} is full for ${searchType}. All slots are occupied.`;
    }

    if (!anySelectedZone) {
      return {
        success: false,
        message: `${searchType} is not selected in any zone, so parking is not available. In Zone Settings, select ${searchType} in the zone where you want to keep it.`,
      };
    }
    return { success: false, message: reservedFailure || lastFailure };
  }

  private slotCapacityCategory(
    zone: { code: string; allowed_vehicle_types: string[] | null; slot_ranges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null },
    slotNum?: number,
  ): 'bike' | 'car' | 'heavy' {
    return slotCapacityCategory(zone, slotNum);
  }

  private searchUnitsForVehicle(
    zone: { total_slots: number; slot_ranges: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null },
    lowerType: string,
  ): number[] {
    return searchUnitsForVehicle(zone, lowerType);
  }

  private computeReservedTailUnits(
    zones: ParkingZoneRecord[],
    allocations: ZoneAllocationRecord[],
    monthlySubCounts: Map<string, number>,
  ): Map<string, string> {
    return computeReservedTailUnits(zones, allocations, monthlySubCounts);
  }

  private vehicleIcon(type: string): string {
    const t = type.toLowerCase();
    if (t === 'bike' || t === 'motorcycle') return 'two_wheeler';
    if (t === 'cycle' || t === 'bicycle') return 'pedal_bike';
    if (t === 'car') return 'directions_car';
    if (t === 'cng' || t === 'rickshaw' || t === 'auto') return 'electric_rickshaw';
    if (t === 'bus' || t === 'mini bus') return 'directions_bus';
    if (t === 'truck' || t === 'pickup') return 'local_shipping';
    if (t === 'ambulance') return 'ambulance';
    if (t === 'van' || t === 'microbus') return 'airport_shuttle';
    return 'directions_car';
  }

  // Zone summary, blocks, dual-bike split slots, and dynamic tail reservations are computed in the backend.
  async findSummary(caller: AuthUser) {
    const ownerId = await this.parkingRepo.resolveOwnerId(caller);
    const zoneRows = await this.parkingRepo.listZones(ownerId);
    const allocRows = await this.parkingRepo.listActiveAllocations(ownerId);
    const allocations = allocRows.map((row) => this.mapAllocation(row));
    const zones = zoneRows.map((row) => this.mapZone(row));
    // Delete decisions are per owner, even when a super-admin summary mixes owners.
    const ownerStates = new Map<string, Awaited<ReturnType<ParkingService['loadOwnerState']>>>();
    for (const id of new Set(zones.map((z) => z.ownerId))) {
      ownerStates.set(id, await this.loadOwnerState(id));
    }
    // Reserved is capped inside each owner's own zones, so super-admin equals the sum of owners.
    const reservedMap = new Map<string, string>();
    for (const state of ownerStates.values()) {
      for (const [key, label] of state.reservedMap) reservedMap.set(key, label);
    }

    const summaries = zones.map((zone) => {
      const zoneAllocs = allocations
        .filter((a) => a.zoneId === zone.id)
        .sort((a, b) => a.startUnit - b.startUnit);

      // Group allocations by startUnit so shared 2-bike / 3-bike slots render in one box
      const byStartUnit = new Map<number, ZoneAllocationRecord[]>();
      for (const alloc of zoneAllocs) {
        const list = byStartUnit.get(alloc.startUnit) ?? [];
        list.push(alloc);
        byStartUnit.set(alloc.startUnit, list);
      }

      const uniqueOccupiedUnits = new Set<number>();
      for (const a of zoneAllocs) {
        for (let u = a.startUnit; u < a.startUnit + a.unitSpan; u++) {
          uniqueOccupiedUnits.add(u);
        }
      }
      const occupiedUnits = uniqueOccupiedUnits.size;
      const parkedMonthlyUnits = new Set(
        zoneAllocs.filter((a) => a.isMonthly).map((a) => a.startUnit),
      ).size;

      const blocks: Array<Record<string, unknown>> = [];
      let zoneTailReservedCount = 0;
      let u = 1;

      while (u <= zone.totalUnits) {
        const group = byStartUnit.get(u);
        if (group && group.length > 0) {
          const slotCat = this.slotCapacityCategory(
            { code: zone.code, allowed_vehicle_types: zone.allowedVehicleTypes, slot_ranges: zone.slotRanges },
            u,
          );
          const all2W = group.every((g) => ['bike', 'cycle'].includes(g.vehicleType.toLowerCase()));
          if (all2W && (group[0].subSlot || slotCat === 'car' || slotCat === 'heavy')) {
            const subA = group.find((g) => g.subSlot === 'A') ?? group[0] ?? null;
            const subB = group.find((g) => g.subSlot === 'B') ?? (group.length > 1 && group[1].id !== subA?.id ? group[1] : null);
            const subC = group.find((g) => g.subSlot === 'C') ?? null;

            if (slotCat === 'heavy') {
              blocks.push({
                blockId: `tri-${zone.id}-${u}`,
                zoneId: zone.id,
                zoneCode: zone.code,
                startUnit: u,
                unitSpan: 1,
                type: 'tri_bike',
                status: 'occupied',
                subSlotA: subA,
                subSlotB: subB,
                subSlotC: subC,
                bike1: subA,
                bike2: subB,
                bike3: subC,
              });
            } else {
              blocks.push({
                blockId: `dual-${zone.id}-${u}`,
                zoneId: zone.id,
                zoneCode: zone.code,
                startUnit: u,
                unitSpan: 1,
                type: 'dual_bike',
                status: 'occupied',
                subSlotA: subA,
                subSlotB: subB,
                isDualBike: true,
                bike1: subA,
                bike2: subB,
              });
            }
            u += 1;
          } else {
            const alloc = group[0];
            blocks.push({
              blockId: `block-${alloc.id}`,
              zoneId: zone.id,
              zoneCode: zone.code,
              startUnit: alloc.startUnit,
              unitSpan: alloc.unitSpan,
              type: 'vehicle',
              status: alloc.isMonthly ? 'package_occupied' : 'occupied',
              vehicle: alloc,
            });
            u = alloc.startUnit + alloc.unitSpan;
          }
        } else {
          const reservedCat = reservedMap.get(`${zone.id}:${u}`);
          if (reservedCat) zoneTailReservedCount++;
          blocks.push({
            blockId: `${zone.id}-free-${u}`,
            zoneId: zone.id,
            zoneCode: zone.code,
            startUnit: u,
            unitSpan: 1,
            type: 'free',
            status: reservedCat ? 'package_reserved' : 'available',
            freeUnitIndex: u,
            reservedCategory: reservedCat,
          });
          u += 1;
        }
      }

      // Maintenance units are not free, matching the dashboard Available calculation.
      const freeUnits = zone.isMaintenance
        ? 0
        : Math.max(0, zone.totalUnits - occupiedUnits - zoneTailReservedCount);
      const occupancyPercent =
        zone.totalUnits > 0
          ? Math.min(100, Math.round((occupiedUnits / zone.totalUnits) * 100))
          : 0;

      // Per-slot display facts are computed here; the page only looks a slot up.
      const slots = Array.from({ length: zone.totalUnits }, (_, i) => {
        const unit = i + 1;
        const block = blocks.find(
          (b) => unit >= (b['startUnit'] as number)
            && unit < (b['startUnit'] as number) + (b['unitSpan'] as number),
        );
        const alloc = zoneAllocs.find((a) => unit >= a.startUnit && unit < a.startUnit + a.unitSpan);
        return {
          unit,
          code: `${zone.code}-${String(unit).padStart(2, '0')}`,
          designatedType: zone.slotRanges.find(
            (r) => unit >= r.fromSlot && unit <= r.toSlot,
          )?.vehicleType ?? null,
          capacityCategory: this.slotCapacityCategory(
            { code: zone.code, allowed_vehicle_types: zone.allowedVehicleTypes, slot_ranges: zone.slotRanges },
            unit,
          ),
          blockId: block?.['blockId'] ?? null,
          isPrimary: !!alloc && unit === alloc.startUnit,
          isExtension: !!alloc && unit > alloc.startUnit,
          extensionLabel: alloc && unit > alloc.startUnit
            ? `← ${zone.code}-${String(alloc.startUnit).padStart(2, '0')}`
            : '',
        };
      });
      const breakdown = new Map<string, { type: string; icon: string; count: number; isMonthly: number }>();
      for (const alloc of zoneAllocs) {
        const row = breakdown.get(alloc.vehicleType)
          ?? { type: alloc.vehicleType, icon: alloc.vehicleIcon, count: 0, isMonthly: 0 };
        row.count++;
        if (alloc.isMonthly) row.isMonthly++;
        breakdown.set(alloc.vehicleType, row);
      }
      const reservedSlots = blocks
        .filter((b) => b['type'] === 'free' && b['status'] === 'package_reserved')
        .map((b) => ({
          unit: b['startUnit'] as number,
          category: (b['reservedCategory'] as string) || 'Package',
        }));
      return {
        zone: {
          ...zone,
          description: undefined,
          ...this.deleteState(ownerStates.get(zone.ownerId)!, [zone.id], 'zone'),
        },
        totalUnits: zone.totalUnits,
        occupiedUnits,
        packageReservedUnits: zoneTailReservedCount,
        unparkedPackageQuota: reservedSlots.length,
        reservedSlots,
        vehicleBreakdown: [...breakdown.values()],
        slots,
        freeUnits,
        occupancyPercent,
        allocations: zoneAllocs,
        blocks,
        flexibleFits: {
          bikes: freeUnits,
          cars: Math.floor(freeUnits / 4),
          trucks: freeUnits,
          cngs: Math.floor(freeUnits / 2),
        },
      };
    });

    // First-free-slot picks per owner and vehicle type, so registration never scans zones itself.
    const knownTypes = new Set([
      'bike', 'cycle', 'car', 'cng', 'rickshaw', 'mini bus',
      'truck', 'pickup', 'ambulance', 'bus', 'van', 'microbus',
    ]);
    for (const zone of zones) {
      for (const t of zone.allowedVehicleTypes) knownTypes.add(t.trim().toLowerCase());
      for (const r of zone.slotRanges) knownTypes.add(r.vehicleType.trim().toLowerCase());
    }
    const firstFreeByOwnerType: Record<string, Record<string, { daily: unknown; monthly: unknown }>> = {};
    for (const summaryOwnerId of ['', ...new Set(zones.map((z) => z.ownerId))]) {
      firstFreeByOwnerType[summaryOwnerId] = {};
      for (const lower of knownTypes) {
        const pickFor = (isMonthly: boolean) => {
          for (const summary of summaries) {
            if ((summaryOwnerId && summary.zone.ownerId !== summaryOwnerId) || summary.zone.isMaintenance) continue;
            if (!this.zoneAllowsVehicle(summary.zone, lower)) continue;
            const pick = (startUnit: number) => ({
              floorId: summary.zone.floorId,
              floorName: summary.zone.floor || '',
              zoneId: summary.zone.id,
              zoneName: summary.zone.name,
              zoneCode: summary.zone.code,
              slotCode: `${summary.zone.code}-${String(startUnit).padStart(2, '0')}`,
              startUnit,
            });
            // No free unit means no pick; an occupied or reserved slot is never suggested as first-free.
            // A free unit this vehicle can really use: its own range first, never a bike-only unit for a car.
            const usable = (b: Record<string, unknown>) => {
              const unit = b['startUnit'] as number;
              const cat = this.slotCapacityCategory(
                { code: summary.zone.code, allowed_vehicle_types: summary.zone.allowedVehicleTypes, slot_ranges: summary.zone.slotRanges },
                unit,
              );
              return cat !== 'bike' || isTwoWheelerType(lower);
            };
            const ownRange = (b: Record<string, unknown>) => summary.zone.slotRanges.some(
              (r) => r.vehicleType.trim().toLowerCase() === lower
                && (b['startUnit'] as number) >= r.fromSlot && (b['startUnit'] as number) <= r.toSlot,
            );
            const freeBlocks = summary.blocks.filter(
              (b) => b['type'] === 'free' && b['status'] !== 'package_reserved' && usable(b),
            );
            const free = freeBlocks.find(ownRange) ?? freeBlocks[0];
            if (free) return pick(free['startUnit'] as number);
            const reserved = summary.blocks.find(
              (b) => b['type'] === 'free' && b['status'] === 'package_reserved' && usable(b),
            );
            if (reserved && isMonthly) return pick(reserved['startUnit'] as number);
          }
          return null;
        };
        firstFreeByOwnerType[summaryOwnerId][lower] = {
          daily: pickFor(false),
          monthly: pickFor(true),
        };
      }
    }
    const totalUnits = summaries.reduce((acc, s) => acc + s.totalUnits, 0);
    const freeUnits = summaries.reduce((acc, s) => acc + s.freeUnits, 0);
    const occupiedUnits = summaries.reduce((acc, s) => acc + s.occupiedUnits, 0);
    const packageUnits = summaries.reduce((acc, s) => acc + s.packageReservedUnits, 0);
    return {
      summaries,
      firstFreeByOwnerType,
      overallStats: {
        totalCapacity: totalUnits,
        availableUnits: freeUnits,
        occupiedUnits,
        dailyUnits: occupiedUnits, // Parked pill: every occupied unit, so super-admin equals the sum of owners.
        packageUnits,
        occupancyRate: totalUnits > 0 ? Math.round((occupiedUnits / totalUnits) * 100) : 0,
        zoneCount: summaries.length,
      },
    };
  }
}
