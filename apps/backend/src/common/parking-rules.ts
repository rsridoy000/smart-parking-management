// One shared parking rule set for park, preview and slot assignment, so no path can bypass another.
export interface ParkingRuleZone {
  id: string;
  code: string;
  totalUnits: number;
  allowedVehicleTypes?: string[] | null;
  slotRanges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
  isMaintenance?: boolean;
}

export interface ParkingRuleAllocation {
  zoneId: string;
  startUnit: number;
  unitSpan: number;
  vehicleType: string;
  isMonthly: boolean;
}

export function isTwoWheelerType(vehicleType: string): boolean {
  return ['bike', 'cycle', 'motorcycle', 'bicycle'].includes(
    (vehicleType || '').trim().toLowerCase(),
  );
}

// Selected types are the only choices; slot ranges never add a type the owner did not select.
export function zoneSelectedTypes(zone: {
  code?: string;
  allowedVehicleTypes?: string[] | null;
  slotRanges?: Array<{ vehicleType: string }> | null;
}): string[] {
  const selected = (zone.allowedVehicleTypes ?? []).map((t) => t.trim()).filter(Boolean);
  if (selected.length > 0) return selected;
  const ranged = [...new Set((zone.slotRanges ?? []).map((r) => r.vehicleType.trim()).filter(Boolean))];
  if (ranged.length > 0) return ranged;
  if (zone.code === 'A') return ['Bike', 'Cycle'];
  if (zone.code === 'B') return ['Car', 'CNG', 'Rickshaw', 'Bike'];
  return ['Mini Bus', 'Truck', 'Pickup', 'Ambulance', 'Van', 'Bus', 'Car', 'Bike'];
}

export function zoneAllowsVehicle(
  zone: {
    code?: string;
    allowedVehicleTypes?: string[] | null;
    slotRanges?: Array<{ vehicleType: string }> | null;
  },
  vehicleType: string,
): boolean {
  const lower = vehicleType.trim().toLowerCase();
  return zoneSelectedTypes(zone).some((t) => t.toLowerCase() === lower);
}

export function slotCapacityCategory(
  zone: {
    code: string;
    allowedVehicleTypes?: string[] | null;
    allowed_vehicle_types?: string[] | null;
    slotRanges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
    slot_ranges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
  },
  slotNum?: number,
): 'bike' | 'car' | 'heavy' {
  const ranges = zone.slotRanges ?? zone.slot_ranges ?? [];
  const rule = slotNum
    ? ranges.find((r) => slotNum >= r.fromSlot && slotNum <= r.toSlot)
    : undefined;
  const designated = rule?.vehicleType.trim().toLowerCase();
  if (designated) {
    if (['bike', 'cycle', 'bicycle', 'motorcycle'].includes(designated)) return 'bike';
    if (['car', 'cng', 'rickshaw', 'auto'].includes(designated)) return 'car';
    return 'heavy';
  }
  if (zone.code === 'A') return 'bike';
  if (zone.code === 'B') return 'car';
  if (zone.code === 'C') return 'heavy';
  return 'car';
}

export function searchUnitsForVehicle(
  zone: {
    totalUnits?: number;
    total_slots?: number;
    slotRanges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
    slot_ranges?: Array<{ fromSlot: number; toSlot: number; vehicleType: string }> | null;
  },
  lowerType: string,
): number[] {
  const totalUnits = zone.totalUnits ?? zone.total_slots ?? 0;
  const ranges = zone.slotRanges ?? zone.slot_ranges ?? [];
  const matchingRanges = ranges.filter((r) => r.vehicleType.trim().toLowerCase() === lowerType);
  const ordered: number[] = [];
  const seen = new Set<number>();
  for (const r of matchingRanges) {
    for (let u = Math.max(1, r.fromSlot); u <= Math.min(totalUnits, r.toSlot); u++) {
      if (!seen.has(u)) {
        seen.add(u);
        ordered.push(u);
      }
    }
  }
  const claimedByOthers = new Set<number>();
  for (const r of ranges) {
    if (r.vehicleType.trim().toLowerCase() !== lowerType) {
      for (let u = r.fromSlot; u <= r.toSlot; u++) claimedByOthers.add(u);
    }
  }
  for (let u = 1; u <= totalUnits; u++) {
    if (!seen.has(u) && !claimedByOthers.has(u)) {
      seen.add(u);
      ordered.push(u);
    }
  }
  return ordered;
}

// Monthly tail reservation: last free units for active monthly passes that are not parked yet.
export function computeReservedTailUnits(
  zones: ParkingRuleZone[],
  allocations: ParkingRuleAllocation[],
  monthlySubCounts: Map<string, number>,
): Map<string, string> {
  const reservedMap = new Map<string, string>();
  const occupiedSet = new Set<string>();
  for (const a of allocations) {
    for (let u = a.startUnit; u < a.startUnit + a.unitSpan; u++) {
      occupiedSet.add(`${a.zoneId}:${u}`);
    }
  }
  for (const [vtype, activeMonthly] of monthlySubCounts.entries()) {
    if (activeMonthly <= 0) continue;
    const parkedMonthly = allocations.filter(
      (a) => a.isMonthly && a.vehicleType.trim().toLowerCase() === vtype,
    ).length;
    const needed = Math.max(0, activeMonthly - parkedMonthly);
    if (needed <= 0) continue;
    const freeCandidates: Array<{ zoneId: string; unit: number }> = [];
    for (const z of zones) {
      if (z.isMaintenance) continue;
      if (!zoneAllowsVehicle(z, vtype)) continue;
      const units = searchUnitsForVehicle(z, vtype);
      for (const u of [...units].sort((a, b) => b - a)) {
        const key = `${z.id}:${u}`;
        const cat = slotCapacityCategory(z, u);
        if (cat === 'bike' && !isTwoWheelerType(vtype)) continue;
        if (!occupiedSet.has(key) && !reservedMap.has(key)) {
          freeCandidates.push({ zoneId: z.id, unit: u });
        }
      }
    }
    const label = vtype.charAt(0).toUpperCase() + vtype.slice(1);
    let taken = 0;
    for (let i = 0; i < freeCandidates.length && taken < needed; i++) {
      const cand = freeCandidates[i];
      reservedMap.set(`${cand.zoneId}:${cand.unit}`, label);
      taken++;
    }
  }
  return reservedMap;
}

// Required span comes from the owner's saved vehicle units; Zone B/C units are already vehicle-sized.
export function requiredVehicleUnits(
  zoneCode: string,
  vehicleType: string,
  settingsRows: Array<{ key: string; value: unknown }> = [],
): number {
  const searchType = vehicleType.trim().toLowerCase();
  // Truck always takes exactly 1 slot, whatever an old saved setting says.
  if (searchType === 'truck' || ['B', 'C'].includes(zoneCode)) return 1;
  const defaults: Record<string, number> = {
    car: 2, bike: 1, bus: 6, cycle: 1, truck: 1,
    pickup: 3, microbus: 3, cng: 2, ambulance: 3, van: 3,
    motorcycle: 1, bicycle: 1, rickshaw: 2, 'mini bus': 3,
  };
  let required = defaults[searchType] ?? 1;
  const units = settingsRows.find((r) => r.key === 'vehicleUnits')?.value;
  if (Array.isArray(units)) {
    const match = units.find((u) => {
      const row = u as { type?: string; id?: string; unitSize?: number };
      return row.type?.toLowerCase() === searchType || row.id?.toLowerCase() === searchType;
    }) as { unitSize?: number } | undefined;
    if (match?.unitSize) required = match.unitSize;
  }
  return Math.max(1, Math.ceil(required));
}
