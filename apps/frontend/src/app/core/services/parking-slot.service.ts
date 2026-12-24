import { Injectable, signal, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { NzMessageService } from 'ng-zorro-antd/message';
import { onSessionClear, showErrorToastOnce } from './session-state.util';

export interface VehicleUnitConfig {
  id: string;
  type: string;
  name: string;
  displayNameBn?: string;
  icon: string;
  color: string;
  badgeBg: string;
  badgeColor: string;
  unitSize: number;
  isActive: boolean;
  isCustom?: boolean;
}

export interface ZoneVehicleAllocation {
  id: string;
  ownerId?: string;
  registrationId?: string | null;
  zoneId: string;
  startUnit: number;
  unitSpan: number;
  subSlot?: 'A' | 'B' | 'C';
  vehicleNumber: string;
  vehicleType: string;
  vehicleIcon: string;
  token: string;
  driverName?: string;
  isMonthly: boolean;
  customerName?: string;
  entryTime: string;
  status: 'parked' | 'reserved_away';
}

export interface SlotRangeRule {
  fromSlot: number;
  toSlot: number;
  vehicleType: string;
}

export interface ParkingFloor {
  id: string;
  ownerId?: string;
  name: string;
  levelOrder: number;
  // Delete decision and counts come from the backend; the page only shows them.
  zoneCount?: number;
  occupiedCount?: number;
  reservedCount?: number;
  canDelete?: boolean;
  deleteBlockReason?: string | null;
}

export interface VehicleTypeOption {
  type: string;
  icon: string;
  label: string;
  desc?: string;
}

export interface ParkingZone {
  id: string;
  ownerId?: string;
  floorId?: string;
  code: string;
  name: string;
  description?: string;
  totalUnits: number;
  isMaintenance?: boolean;
  allowedVehicleTypes?: string[];
  availableVehicleTypes?: VehicleTypeOption[];
  slotRanges?: SlotRangeRule[];
  isCustom?: boolean;
  occupiedCount?: number;
  reservedCount?: number;
  canDelete?: boolean;
  deleteBlockReason?: string | null;
}

export interface ZoneBlockView {
  blockId: string;
  zoneId: string;
  zoneCode: string;
  startUnit: number;
  unitSpan: number;
  type: 'vehicle' | 'free' | 'maintenance' | 'dual_bike' | 'dual_car' | 'tri_bike';
  status: 'available' | 'occupied' | 'package_occupied' | 'package_reserved' | 'maintenance';
  vehicle?: ZoneVehicleAllocation;
  freeUnitIndex?: number;
  isDualBike?: boolean;
  bike1?: ZoneVehicleAllocation;
  bike2?: ZoneVehicleAllocation;
  bike3?: ZoneVehicleAllocation;
  isDualCar?: boolean;
  car1?: ZoneVehicleAllocation;
  car2?: ZoneVehicleAllocation;
  reservedCategory?: string;
  subSlotA?: ZoneVehicleAllocation | null;
  subSlotB?: ZoneVehicleAllocation | null;
  subSlotC?: ZoneVehicleAllocation | null;
}

export interface ZoneSlotMeta {
  unit: number;
  code: string;
  designatedType: string | null;
  capacityCategory: 'bike' | 'car' | 'heavy';
  blockId: string | null;
  isPrimary: boolean;
  isExtension: boolean;
  extensionLabel: string;
}

export interface ZoneSummaryView {
  zone: ParkingZone;
  totalUnits: number;
  occupiedUnits: number;
  packageReservedUnits: number;
  freeUnits: number;
  occupancyPercent: number;
  allocations: ZoneVehicleAllocation[];
  blocks: ZoneBlockView[];
  // Breakdown, reserved quota and per-slot facts are computed by the backend summary.
  vehicleBreakdown?: { type: string; icon: string; count: number; isMonthly: number }[];
  reservedSlots?: { unit: number; category: string }[];
  unparkedPackageQuota?: number;
  slots?: ZoneSlotMeta[];
  flexibleFits: { bikes: number; cars: number; trucks: number; cngs: number };
}

export interface ParkPreview {
  slotCodes: string[];
  isAvailable: boolean;
  errorMessage?: string;
  requiredSlots: number;
  // Set when the vehicle is not selected in the asked zone: the zone it auto-parks in instead.
  suggestedZone?: { id: string; name: string; code: string; floorId?: string } | null;
  availableVehicleTypes?: VehicleTypeOption[];
}

export interface VehicleSlotConfig {
  id: string;
  type: string;
  name: string;
  displayNameBn?: string;
  icon: string;
  color: string;
  badgeBg: string;
  badgeColor: string;
  slotPrefix: string;
  totalSlots: number;
  requiredSlots: number;
  hasPlateNumber: boolean;
  isActive: boolean;
}

const DEFAULT_VEHICLE_UNIT_CONFIGS: VehicleUnitConfig[] = [
  {
    id: 'car',
    type: 'Car',
    name: 'Car',
    displayNameBn: 'Private Car',
    icon: 'directions_car',
    color: '#0284c7',
    badgeBg: '#e0f2fe',
    badgeColor: '#0369a1',
    unitSize: 2,
    isActive: true,
  },
  {
    id: 'bike',
    type: 'Bike',
    name: 'Bike',
    displayNameBn: 'Motorcycle / Bike',
    icon: 'two_wheeler',
    color: '#0d9488',
    badgeBg: '#ccfbf1',
    badgeColor: '#0f766e',
    unitSize: 1,
    isActive: true,
  },
  {
    id: 'bus',
    type: 'Bus',
    name: 'Bus',
    displayNameBn: 'Bus / Heavy Coach',
    icon: 'directions_bus',
    color: '#d97706',
    badgeBg: '#fef3c7',
    badgeColor: '#b45309',
    unitSize: 6,
    isActive: true,
  },
  {
    id: 'cycle',
    type: 'Cycle',
    name: 'Cycle',
    displayNameBn: 'Bicycle',
    icon: 'directions_bike',
    color: '#10b981',
    badgeBg: '#d1fae5',
    badgeColor: '#047857',
    unitSize: 1,
    isActive: true,
  },
  {
    id: 'truck',
    type: 'Truck',
    name: 'Truck',
    displayNameBn: 'Mini Truck / Truck',
    icon: 'local_shipping',
    color: '#9333ea',
    badgeBg: '#f3e8ff',
    badgeColor: '#7e22ce',
    unitSize: 1,
    isActive: true,
  },
  {
    id: 'pickup',
    type: 'Pickup',
    name: 'Pickup',
    displayNameBn: 'Pickup',
    icon: 'airport_shuttle',
    color: '#059669',
    badgeBg: '#d1fae5',
    badgeColor: '#047857',
    unitSize: 3,
    isActive: true,
  },
  {
    id: 'microbus',
    type: 'Microbus',
    name: 'Microbus',
    displayNameBn: 'Microbus',
    icon: 'airport_shuttle',
    color: '#4f46e5',
    badgeBg: '#e0e7ff',
    badgeColor: '#4338ca',
    unitSize: 3,
    isActive: true,
  },
  {
    id: 'cng',
    type: 'CNG',
    name: 'CNG Auto-Rickshaw',
    displayNameBn: 'CNG Auto-Rickshaw',
    icon: 'electric_rickshaw',
    color: '#0891b2',
    badgeBg: '#cffafe',
    badgeColor: '#0e7490',
    unitSize: 2,
    isActive: true,
  },
  {
    id: 'ambulance',
    type: 'Ambulance',
    name: 'Ambulance',
    displayNameBn: 'Emergency Ambulance',
    icon: 'medical_services',
    color: '#dc2626',
    badgeBg: '#fee2e2',
    badgeColor: '#b91c1c',
    unitSize: 3,
    isActive: true,
  },
  {
    id: 'van',
    type: 'Van',
    name: 'Van',
    displayNameBn: 'Delivery Van',
    icon: 'rv_hookup',
    color: '#ea580c',
    badgeBg: '#ffedd5',
    badgeColor: '#c2410c',
    unitSize: 3,
    isActive: true,
  },
];

const DEFAULT_VEHICLE_CONFIGS: VehicleSlotConfig[] = [
  {
    id: 'car',
    type: 'Car',
    name: 'Private Car',
    displayNameBn: 'Private Car',
    icon: 'directions_car',
    color: '#0284c7',
    badgeBg: '#e0f2fe',
    badgeColor: '#0369a1',
    slotPrefix: 'C',
    totalSlots: 100,
    requiredSlots: 2,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'bike',
    type: 'Bike',
    name: 'Motorcycle / Bike',
    displayNameBn: 'Motorcycle / Bike',
    icon: 'two_wheeler',
    color: '#0d9488',
    badgeBg: '#ccfbf1',
    badgeColor: '#0f766e',
    slotPrefix: 'BK',
    totalSlots: 50,
    requiredSlots: 1,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'bus',
    type: 'Bus',
    name: 'Bus / Heavy Coach',
    displayNameBn: 'Bus / Heavy Coach',
    icon: 'directions_bus',
    color: '#d97706',
    badgeBg: '#fef3c7',
    badgeColor: '#b45309',
    slotPrefix: 'B',
    totalSlots: 30,
    requiredSlots: 6,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'cycle',
    type: 'Cycle',
    name: 'Bicycle',
    displayNameBn: 'Bicycle',
    icon: 'pedal_bike',
    color: '#16a34a',
    badgeBg: '#dcfce7',
    badgeColor: '#15803d',
    slotPrefix: 'CY',
    totalSlots: 30,
    requiredSlots: 1,
    hasPlateNumber: false,
    isActive: true,
  },
  {
    id: 'truck',
    type: 'Truck',
    name: 'Cargo Truck / Lorry',
    displayNameBn: 'Truck / Lorry',
    icon: 'local_shipping',
    color: '#9333ea',
    badgeBg: '#f3e8ff',
    badgeColor: '#7e22ce',
    slotPrefix: 'T',
    totalSlots: 20,
    requiredSlots: 1,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'pickup',
    type: 'Pickup',
    name: 'Pickup Van',
    displayNameBn: 'Pickup Van',
    icon: 'airport_shuttle',
    color: '#059669',
    badgeBg: '#d1fae5',
    badgeColor: '#047857',
    slotPrefix: 'P',
    totalSlots: 20,
    requiredSlots: 3,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'microbus',
    type: 'Microbus',
    name: 'Microbus / Hiace',
    displayNameBn: 'Microbus',
    icon: 'directions_car_filled',
    color: '#4f46e5',
    badgeBg: '#e0e7ff',
    badgeColor: '#3730a3',
    slotPrefix: 'M',
    totalSlots: 20,
    requiredSlots: 3,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'cng',
    type: 'CNG',
    name: 'CNG Auto-Rickshaw',
    displayNameBn: 'CNG Auto-Rickshaw',
    icon: 'electric_rickshaw',
    color: '#0891b2',
    badgeBg: '#cffafe',
    badgeColor: '#0e7490',
    slotPrefix: 'CNG',
    totalSlots: 15,
    requiredSlots: 2,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'ambulance',
    type: 'Ambulance',
    name: 'Emergency Ambulance',
    displayNameBn: 'Ambulance (Emergency)',
    icon: 'medical_services',
    color: '#dc2626',
    badgeBg: '#fee2e2',
    badgeColor: '#b91c1c',
    slotPrefix: 'A',
    totalSlots: 10,
    requiredSlots: 3,
    hasPlateNumber: true,
    isActive: true,
  },
  {
    id: 'van',
    type: 'Van',
    name: 'Utility / Delivery Van',
    displayNameBn: 'Delivery Van',
    icon: 'rv_hookup',
    color: '#ea580c',
    badgeBg: '#ffedd5',
    badgeColor: '#c2410c',
    slotPrefix: 'V',
    totalSlots: 15,
    requiredSlots: 3,
    hasPlateNumber: true,
    isActive: true,
  },
];

// Frontend parking service: no parking logic here. Every rule, calculation and
// save happens in the backend; this only calls the API and holds the result
// for the page to render.
@Injectable({
  providedIn: 'root',
})
export class ParkingSlotService {
  private http = inject(HttpClient);
  private message = inject(NzMessageService);
  private readonly apiBase = `${environment.apiUrl}/api/parking`;

  private floorsSignal = signal<ParkingFloor[]>([]);
  readonly floors = this.floorsSignal.asReadonly();
  readonly selectedFloorId = signal<string>('');

  private zonesSignal = signal<ParkingZone[]>([]);
  readonly zones = this.zonesSignal.asReadonly();

  private zoneAllocationsSignal = signal<ZoneVehicleAllocation[]>([]);
  readonly zoneAllocations = this.zoneAllocationsSignal.asReadonly();

  private zoneSummariesSignal = signal<ZoneSummaryView[]>([]);
  readonly zoneSummaries = this.zoneSummariesSignal.asReadonly();

  // Backend-computed next zone codes and first-free picks; the page only reads them.
  private nextZoneCodesByOwnerSignal = signal<Record<string, string[]>>({});
  private firstFreeByOwnerTypeSignal = signal<Record<string, Record<string, { daily: unknown; monthly: unknown }>>>({});

  private zoneOverallStatsSignal = signal({
    totalCapacity: 0,
    availableUnits: 0,
    occupiedUnits: 0,
    dailyUnits: 0,
    packageUnits: 0,
    occupancyRate: 0,
    zoneCount: 0,
  });
  readonly zoneOverallStats = this.zoneOverallStatsSignal.asReadonly();

  private vehicleUnitsSignal = signal<VehicleUnitConfig[]>(DEFAULT_VEHICLE_UNIT_CONFIGS);
  readonly vehicleUnits = this.vehicleUnitsSignal.asReadonly();

  private configsSignal = signal<VehicleSlotConfig[]>(DEFAULT_VEHICLE_CONFIGS);
  readonly configs = this.configsSignal.asReadonly();

  private buildingNameSignal = signal<string>('Green City Commercial Tower');
  readonly buildingName = this.buildingNameSignal.asReadonly();

  // Settings belong to one owner; super-admin picks that owner, other roles use their own.
  readonly settingsOwnerId = signal<string>('');

  constructor() {
    this.refreshAll();
    // Logout clears vehicle-bearing caches; structure and config stay.
    onSessionClear(() => {
      this.zoneAllocationsSignal.set([]);
      this.zoneSummariesSignal.set([]);
      this.zoneOverallStatsSignal.set({ totalCapacity: 0, availableUnits: 0, occupiedUnits: 0, dailyUnits: 0, packageUnits: 0, occupancyRate: 0, zoneCount: 0 });
      this.floorsSignal.set([]);
      this.zonesSignal.set([]);
      this.settingsOwnerId.set('');
    });
    if (typeof window !== 'undefined') {
      window.addEventListener('smart_parking_release_slot', (e: Event) => {
        const key = (e as CustomEvent<{ key?: string }>)?.detail?.key;
        if (key) void this.releaseZoneAllocationByTokenOrPlate(key).catch(() => { /* release already toasted the failure */ });
      });
    }
  }

  // Awaitable fresh summary for registration submit, so vehicles that exited or entered since page load never cause a false no-space result.
  async refreshSummary(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ summaries: ZoneSummaryView[]; overallStats: any; firstFreeByOwnerType?: any }>(
          `${this.apiBase}/summary`,
          { withCredentials: true },
        ),
      );
      this.zoneSummariesSignal.set(res.summaries || []);
      if (res.firstFreeByOwnerType) this.firstFreeByOwnerTypeSignal.set(res.firstFreeByOwnerType);
      if (res.overallStats) this.zoneOverallStatsSignal.set(res.overallStats);
    } catch {
      // Keep the last summary; the backend park call still decides with live DB data.
    }
  }

  // Fresh floors and zones for the registration submit block; false keeps the last lists and lets the backend decide.
  async refreshStructure(): Promise<boolean> {
    try {
      const [floorRes, zoneRes] = await Promise.all([
        firstValueFrom(
          this.http.get<{ floors: ParkingFloor[]; nextZoneCodesByOwner?: Record<string, string[]> }>(
            `${this.apiBase}/floors`,
            { withCredentials: true },
          ),
        ),
        firstValueFrom(
          this.http.get<{ zones: ParkingZone[]; nextZoneCodesByOwner?: Record<string, string[]> }>(
            `${this.apiBase}/zones`,
            { withCredentials: true },
          ),
        ),
      ]);
      this.floorsSignal.set(floorRes.floors || []);
      this.zonesSignal.set(zoneRes.zones || []);
      const nextCodes = zoneRes.nextZoneCodesByOwner || floorRes.nextZoneCodesByOwner;
      if (nextCodes) this.nextZoneCodesByOwnerSignal.set(nextCodes);
      return true;
    } catch {
      return false;
    }
  }

  refreshAll(): void {
    this.http
      .get<{ floors: ParkingFloor[]; nextZoneCodesByOwner?: Record<string, string[]> }>(`${this.apiBase}/floors`, { withCredentials: true })
      .subscribe({
        next: (res) => {
          this.floorsSignal.set(res.floors || []);
          if (res.nextZoneCodesByOwner) this.nextZoneCodesByOwnerSignal.set(res.nextZoneCodesByOwner);
          if (res.floors?.length && !res.floors.some((f) => f.id === this.selectedFloorId())) {
            this.selectedFloorId.set(res.floors[0].id);
          }
          this.loadSoleOwnerSettings();
        },
        error: (err) => this.reportError(err, 'Floor list load failed. Please check the backend.'),
      });
    this.http
      .get<{ zones: ParkingZone[]; nextZoneCodesByOwner?: Record<string, string[]> }>(`${this.apiBase}/zones`, { withCredentials: true })
      .subscribe({
        next: (res) => {
          this.zonesSignal.set(res.zones || []);
          if (res.nextZoneCodesByOwner) this.nextZoneCodesByOwnerSignal.set(res.nextZoneCodesByOwner);
          this.loadSoleOwnerSettings();
        },
        error: (err) => this.reportError(err, 'Zone list load failed. Please check the backend.'),
      });
    this.http
      .get<{ allocations: ZoneVehicleAllocation[] }>(`${this.apiBase}/allocations`, {
        withCredentials: true,
      })
      .subscribe({
        next: (res) => this.zoneAllocationsSignal.set(res.allocations || []),
        error: (err) => this.reportError(err, 'Parked vehicle list load failed. Please check the backend.'),
      });
    this.http
      .get<{ summaries: ZoneSummaryView[]; overallStats: any; firstFreeByOwnerType?: any }>(`${this.apiBase}/summary`, {
        withCredentials: true,
      })
      .subscribe({
        next: (res) => {
          this.zoneSummariesSignal.set(res.summaries || []);
          if (res.firstFreeByOwnerType) this.firstFreeByOwnerTypeSignal.set(res.firstFreeByOwnerType);
          if (res.overallStats) this.zoneOverallStatsSignal.set(res.overallStats);
        },
        error: (err) => this.reportError(err, 'Parking summary load failed. Please check the backend.'),
      });
    void this.refreshSettings().catch(() => { /* loadSettings already toasted the failure */ });
  }

  // One owner's settings only: switching owner resets missing keys to defaults, never the last owner's values.
  private applySettings(st: Record<string, unknown>): void {
    // Truck always takes exactly 1 slot, even if an old saved setting says 6.
    const isTruck = (row: { type?: string; id?: string }) =>
      (row.type ?? row.id ?? '').toLowerCase() === 'truck';
    this.vehicleUnitsSignal.set(
      Array.isArray(st['vehicleUnits']) && (st['vehicleUnits'] as unknown[]).length
        ? (st['vehicleUnits'] as VehicleUnitConfig[]).map((row) =>
            isTruck(row) ? { ...row, unitSize: 1 } : row)
        : DEFAULT_VEHICLE_UNIT_CONFIGS,
    );
    this.configsSignal.set(
      Array.isArray(st['slotCapacities']) && (st['slotCapacities'] as unknown[]).length
        ? (st['slotCapacities'] as VehicleSlotConfig[]).map((row) =>
            isTruck(row) ? { ...row, requiredSlots: 1 } : row)
        : DEFAULT_VEHICLE_CONFIGS,
    );
    this.buildingNameSignal.set(
      typeof st['buildingName'] === 'string' && st['buildingName']
        ? st['buildingName']
        : 'Green City Commercial Tower',
    );
  }

  async loadSettings(ownerId?: string): Promise<void> {
    const scopedOwnerId = ownerId?.trim() || '';
    this.settingsOwnerId.set(scopedOwnerId);
    try {
      const res = await firstValueFrom(
        this.http.get<{ settings: Record<string, unknown> }>(`${this.apiBase}/settings`, {
          withCredentials: true,
          params: scopedOwnerId ? { ownerId: scopedOwnerId } : {},
        }),
      );
      // A slow earlier owner load must not overwrite the owner picked after it.
      if (this.settingsOwnerId() === scopedOwnerId) this.applySettings(res.settings || {});
    } catch (err) {
      throw this.reportError(err, 'Parking settings load failed. Please check the backend.');
    }
  }

  private refreshSettings(): Promise<void> {
    return this.loadSettings(this.settingsOwnerId() || this.soleOwnerId() || '');
  }

  private loadSoleOwnerSettings(): void {
    const sole = this.soleOwnerId();
    if (sole && !this.settingsOwnerId()) {
      void this.loadSettings(sole).catch(() => { /* loadSettings already toasted the failure */ });
    }
  }

  syncZoneDataFromStorage(): void {
    this.refreshAll();
  }

  // Super-admin writes name the owner of the existing structure when it is unambiguous.
  private soleOwnerId(): string | undefined {
    const owners = new Set(
      [...this.floors(), ...this.zones()]
        .map((row) => row.ownerId)
        .filter((id): id is string => !!id),
    );
    return owners.size === 1 ? [...owners][0] : undefined;
  }

  // The backend sends the smallest unused codes per owner; this only skips codes already in the form.
  nextZoneCode(extraCodes: string[] = [], ownerId?: string): string {
    const backendCodes = ownerId
      ? this.nextZoneCodesByOwnerSignal()[ownerId] || []
      : Object.values(this.nextZoneCodesByOwnerSignal())[0] || [];
    const extra = new Set(extraCodes.map((c) => (c || '').trim().toUpperCase()));
    const fromBackend = backendCodes.find((code) => !extra.has(code));
    if (fromBackend) return fromBackend;
    // Fallback only before the first backend load; zone creation still lets the backend assign the code.
    const scoped = ownerId ? this.zones().filter((z) => z.ownerId === ownerId) : this.zones();
    const used = new Set(
      [...scoped.map((z) => z.code), ...extraCodes].map((c) =>
        (c || '').trim().toUpperCase(),
      ),
    );
    // A-Z first (a deleted Zone B is offered again), then AA, AB... instead of a duplicate Z.
    for (let len = 1; len <= 3; len++) {
      const total = Math.pow(26, len);
      for (let i = 0; i < total; i++) {
        let n = i; let code = '';
        for (let pos = 0; pos < len; pos++) { code = String.fromCharCode(65 + (n % 26)) + code; n = Math.floor(n / 26); }
        if (!used.has(code)) return code;
      }
    }
    return 'ZZZ';
  }

  // Backend create errors must reach the page instead of a silent success toast.
  private createError(err: unknown, fallback: string): Error {
    const raw = (err as { error?: { message?: string | string[] } })?.error?.message;
    const message = Array.isArray(raw) ? raw[0] : raw;
    return new Error(message?.trim() || fallback);
  }

  // Same status+message key as the interceptor, so one failure toasts exactly once.
  private transientRetryAt = 0;

  private reportError(err: unknown, fallback: string): Error {
    const error = this.createError(err, fallback);
    // Transient cold-start race: retry once silently instead of toasting
    // and leaving the Parking Area empty.
    if (error.message.includes('Backend failed to start') || error.message.includes('tuple concurrently')) {
      if (Date.now() - this.transientRetryAt > 5000) {
        this.transientRetryAt = Date.now();
        setTimeout(() => this.refreshAll(), 900);
      }
      return error;
    }
    const status = (err as { status?: number })?.status ?? 0;
    showErrorToastOnce(this.message, error.message, status);
    return error;
  }

  private async saveSettings(patch: Record<string, unknown>, ownerId?: string): Promise<void> {
    const scopedOwnerId = ownerId?.trim() || this.settingsOwnerId() || this.soleOwnerId();
    try {
      await firstValueFrom(
        this.http.put(
          `${this.apiBase}/settings`,
          { settings: patch, ownerId: scopedOwnerId },
          { withCredentials: true },
        ),
      );
      if (scopedOwnerId) this.settingsOwnerId.set(scopedOwnerId);
    } catch (err) {
      throw this.reportError(err, 'Parking settings save failed. Please check the backend.');
    }
  }

  async setBuildingName(name: string, ownerId?: string): Promise<void> {
    const clean = (name || '').trim() || 'Green City Commercial Tower';
    const previous = this.buildingNameSignal();
    this.buildingNameSignal.set(clean);
    try {
      await this.saveSettings({ buildingName: clean }, ownerId);
    } catch (err) {
      this.buildingNameSignal.set(previous);
      throw err;
    }
  }

  async updateVehicleUnitSize(
    id: string,
    newUnitSize: number,
    ownerId?: string,
  ): Promise<void> {
    const previous = this.vehicleUnits();
    const updated = previous.map((u) =>
      u.id === id ? { ...u, unitSize: Math.max(1, newUnitSize) } : u,
    );
    this.vehicleUnitsSignal.set(updated);
    try {
      await this.saveSettings({ vehicleUnits: updated }, ownerId);
    } catch (err) {
      this.vehicleUnitsSignal.set(previous);
      throw err;
    }
  }

  async addCustomVehicleUnit(
    item: {
      name: string;
      unitSize: number;
      icon: string;
      color: string;
    },
    ownerId?: string,
  ): Promise<VehicleUnitConfig> {
    const created: VehicleUnitConfig = {
      id: 'custom-' + Date.now().toString().slice(-5),
      type: item.name.replace(/\s+/g, ''),
      name: item.name,
      icon: item.icon || 'directions_car',
      color: item.color || '#0891b2',
      badgeBg: '#f0fdfa',
      badgeColor: item.color || '#0891b2',
      unitSize: Math.max(1, item.unitSize || 1),
      isActive: true,
      isCustom: true,
    };
    const previous = this.vehicleUnits();
    const updated = [...previous, created];
    this.vehicleUnitsSignal.set(updated);
    try {
      await this.saveSettings({ vehicleUnits: updated }, ownerId);
    } catch (err) {
      this.vehicleUnitsSignal.set(previous);
      throw err;
    }
    return created;
  }

  async deleteVehicleUnit(id: string, ownerId?: string): Promise<void> {
    const previous = this.vehicleUnits();
    const updated = previous.filter((u) => u.id !== id);
    this.vehicleUnitsSignal.set(updated);
    try {
      await this.saveSettings({ vehicleUnits: updated }, ownerId);
    } catch (err) {
      this.vehicleUnitsSignal.set(previous);
      throw err;
    }
  }

  getFloorName(floorId?: string): string {
    return this.floors().find((f) => f.id === floorId)?.name || '';
  }

  getFloorNameBySlotCode(slotCode: string): string {
    const prefix = (slotCode || '').split('-')[0]?.trim().toUpperCase();
    const zone = this.zones().find((z) => z.code.toUpperCase() === prefix);
    return this.getFloorName(zone?.floorId);
  }

  async addParkingFloor(name: string, ownerId?: string): Promise<ParkingFloor> {
    const floorName = (name || '').trim() || `Floor ${this.floors().length + 1}`;
    try {
      const res = await firstValueFrom(
        this.http.post<{ floor: ParkingFloor; zones: ParkingZone[] }>(
          `${this.apiBase}/floors`,
          { floorName, zones: [], ownerId: ownerId || this.soleOwnerId() },
          { withCredentials: true },
        ),
      );
      this.refreshAll();
      return res.floor;
    } catch (err) {
      throw this.reportError(err, 'Floor create failed. Please check the backend.');
    }
  }

  async createFloorWithZones(payload: {
    buildingName: string;
    floorName: string;
    ownerId?: string;
    zones: Array<{
      name: string;
      code: string;
      totalUnits: number;
      allowedVehicleTypes: string[];
      slotRanges?: SlotRangeRule[];
      description?: string;
    }>;
  }): Promise<ParkingFloor> {
    // Building name saves under the floor's owner first; a failed save creates no half-ready floor.
    if (payload.buildingName?.trim()) {
      await this.setBuildingName(payload.buildingName.trim(), payload.ownerId);
    }
    try {
      const res = await firstValueFrom(
        this.http.post<{ floor: ParkingFloor; zones: ParkingZone[] }>(
          `${this.apiBase}/floors`,
          {
            floorName: payload.floorName,
            buildingName: payload.buildingName,
            ownerId: payload.ownerId || this.soleOwnerId(),
            zones: payload.zones.map((z) => ({
              name: z.name,
              code: (z.code || '').trim().toUpperCase(),
              totalUnits: Math.max(5, Math.min(60, Number(z.totalUnits) || 20)),
              allowedVehicleTypes: z.allowedVehicleTypes,
              slotRanges: z.slotRanges,
            })),
          },
          { withCredentials: true },
        ),
      );
      this.selectedFloorId.set(res.floor.id);
      this.refreshAll();
      return res.floor;
    } catch (err) {
      throw this.reportError(err, 'Floor create failed. Please check the backend.');
    }
  }

  async renameParkingFloor(id: string, name: string, levelOrder?: number): Promise<void> {
    const clean = (name || '').trim();
    if (!clean && levelOrder === undefined) return;
    try {
      await firstValueFrom(
        this.http.patch(
          `${this.apiBase}/floors/${id}`,
          { ...(clean ? { name: clean } : {}), ...(levelOrder !== undefined ? { levelOrder } : {}) },
          { withCredentials: true },
        ),
      );
      this.refreshAll();
    } catch (err) {
      throw this.reportError(err, 'Floor rename failed. Please check the backend.');
    }
  }

  async deleteParkingFloor(id: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.delete(`${this.apiBase}/floors/${id}`, { withCredentials: true }),
      );
      this.refreshAll();
    } catch (err) {
      throw this.reportError(err, 'Floor delete failed. Please check the backend.');
    }
  }

  async addParkingZone(
    data:
      | {
          code?: string;
          name: string;
          description?: string;
          totalUnits: number;
          allowedVehicleTypes?: string[];
          floorId?: string;
          slotRanges?: SlotRangeRule[];
          ownerId?: string;
        }
      | string,
    totalUnitsArg?: number,
    ownerIdArg?: string,
  ): Promise<ParkingZone> {
    const floorId = typeof data === 'string' ? this.selectedFloorId() : data.floorId || this.selectedFloorId();
    const explicitOwnerId = typeof data === 'string' ? ownerIdArg : data.ownerId;
    const floorOwnerId = this.floors().find((f) => f.id === floorId)?.ownerId;
    const ownerId = explicitOwnerId || floorOwnerId || this.soleOwnerId();
    const payload =
      typeof data === 'string'
        ? {
            name: data,
            code: this.nextZoneCode([], ownerId),
            totalUnits: Math.max(10, totalUnitsArg || 30),
            allowedVehicleTypes: ['Car', 'Bike', 'CNG'],
            floorId,
          }
        : {
            name: data.name,
            code: (data.code || '').trim().toUpperCase() || this.nextZoneCode([], ownerId),
            totalUnits: Math.max(5, Math.min(60, Number(data.totalUnits) || 30)),
            allowedVehicleTypes: data.allowedVehicleTypes || ['Car', 'Bike'],
            slotRanges: data.slotRanges,
            floorId,
          };
    const body = { ...payload, ownerId };
    try {
      const res = await firstValueFrom(
        this.http.post<{ zone: ParkingZone }>(`${this.apiBase}/zones`, body, {
          withCredentials: true,
        }),
      );
      this.refreshAll();
      return res.zone;
    } catch (err) {
      throw this.reportError(err, 'Zone create failed. Please check the backend.');
    }
  }

  async updateParkingZone(id: string, name: string, totalUnits: number): Promise<void> {
    try {
      await firstValueFrom(
        this.http.patch(
          `${this.apiBase}/zones/${id}`,
          { name: name.trim(), totalUnits: Math.max(5, totalUnits || 24) },
          { withCredentials: true },
        ),
      );
      this.refreshAll();
    } catch (err) {
      throw this.reportError(err, 'Zone update failed. Please check the backend.');
    }
  }

  async updateParkingZoneFull(
    id: string,
    updates: {
      name: string;
      code?: string;
      totalUnits: number;
      description?: string;
      allowedVehicleTypes?: string[];
      slotRanges?: SlotRangeRule[];
      floorId?: string;
      ownerId?: string;
    },
  ): Promise<void> {
    try {
      await firstValueFrom(
        this.http.patch(
          `${this.apiBase}/zones/${id}`,
          {
            name: updates.name.trim(),
            // Code and floor edits go to the backend, which checks clashes and ownership.
            ...(updates.code?.trim() ? { code: updates.code.trim().toUpperCase() } : {}),
            ...(updates.floorId ? { floorId: updates.floorId } : {}),
            totalUnits: Math.max(5, Math.min(60, Number(updates.totalUnits) || 30)),
            allowedVehicleTypes: updates.allowedVehicleTypes,
            slotRanges: updates.slotRanges,
            ...(updates.ownerId ? { ownerId: updates.ownerId } : {}),
          },
          { withCredentials: true },
        ),
      );
      this.refreshAll();
    } catch (err) {
      throw this.reportError(err, 'Zone update failed. Please check the backend.');
    }
  }

  async deleteParkingZone(id: string): Promise<void> {
    try {
      await firstValueFrom(
        this.http.delete(`${this.apiBase}/zones/${id}`, { withCredentials: true }),
      );
      this.refreshAll();
    } catch (err) {
      throw this.reportError(err, 'Zone delete failed. Please check the backend.');
    }
  }

  // The backend decides whether the picked slot fits; the modal only shows its answer.
  async parkPreview(data: {
    zoneId: string;
    vehicleType: string;
    targetStartUnit?: number;
    isMonthly?: boolean;
    ownerId?: string;
  }): Promise<ParkPreview> {
    const zoneOwnerId = this.zones().find((z) => z.id === data.zoneId)?.ownerId;
    return firstValueFrom(
      this.http.post<ParkPreview>(
        `${this.apiBase}/park-preview`,
        { ...data, ownerId: data.ownerId || zoneOwnerId || this.soleOwnerId() },
        { withCredentials: true },
      ),
    );
  }

  async parkVehicleInZone(data: {
    zoneId: string;
    vehicleNumber: string;
    vehicleType: string;
    otherTypeDetail?: string;
    token?: string;
    driverName?: string;
    isMonthly?: boolean;
    customerName?: string;
    targetStartUnit?: number;
    targetSubSlot?: 'A' | 'B' | 'C';
    ownerId?: string;
  }): Promise<{ success: boolean; message: string; allocation?: ZoneVehicleAllocation }> {
    try {
      const zoneOwnerId = this.zones().find((z) => z.id === data.zoneId)?.ownerId;
      const res = await this.http
        .post<{ success: boolean; message: string; allocation?: ZoneVehicleAllocation }>(
          `${this.apiBase}/park`,
          { ...data, ownerId: data.ownerId || zoneOwnerId || this.soleOwnerId() },
          { withCredentials: true },
        )
        .toPromise();
      if (res?.success) this.refreshAll();
      return res ?? { success: false, message: 'Parking failed!' };
    } catch (e: any) {
      return { success: false, message: e?.error?.message || 'Parking failed! Please check the backend server.' };
    }
  }

  async exitZoneAllocation(allocationId: string): Promise<{
    success: boolean;
    isMonthly: boolean;
    vehicleNumber: string;
  }> {
    const target = this.zoneAllocations().find((a) => a.id === allocationId);
    if (!target) return { success: false, isMonthly: false, vehicleNumber: '' };
    try {
      await firstValueFrom(
        this.http.post(
          `${this.apiBase}/allocations/release`,
          {
            key: target.token || target.vehicleNumber,
            allocationId: target.id,
            ownerId: target.ownerId,
          },
          { withCredentials: true },
        ),
      );
      this.refreshAll();
      return { success: true, isMonthly: target.isMonthly, vehicleNumber: target.vehicleNumber };
    } catch (err) {
      throw this.reportError(err, 'Vehicle exit failed. Please check the backend.');
    }
  }

  async releaseZoneAllocationByTokenOrPlate(
    tokenOrPlate: string,
    ownerId?: string,
  ): Promise<void> {
    if (!tokenOrPlate) return;
    const known = this.zoneAllocations().find(
      (a) =>
        (a.token || '').toUpperCase() === tokenOrPlate.toUpperCase() ||
        a.vehicleNumber.toUpperCase() === tokenOrPlate.toUpperCase(),
    );
    try {
      await firstValueFrom(
        this.http.post(
          `${this.apiBase}/allocations/release`,
          {
            key: tokenOrPlate,
            allocationId: known?.id,
            ownerId: ownerId || known?.ownerId || this.soleOwnerId(),
          },
          { withCredentials: true },
        ),
      );
      this.refreshAll();
    } catch (err) {
      throw this.reportError(err, 'Slot release failed. Please check the backend.');
    }
  }

  // Only the types selected in Zone Settings may enter a zone; ranges never add a type.
  zoneAllowsVehicle(zone: ParkingZone | undefined | null, vehicleType: string): boolean {
    if (!zone) return false;
    const lower = (vehicleType || '').trim().toLowerCase();
    const selected = (zone.allowedVehicleTypes ?? []).map((t) => t.trim()).filter(Boolean);
    const types = selected.length > 0
      ? selected
      : (zone.availableVehicleTypes ?? []).map((t) => t.type);
    return types.some((t) => t.trim().toLowerCase() === lower);
  }

  // First zone (same owner first) where this vehicle is selected, for auto zone pick.
  findZoneForVehicle(vehicleType: string, ownerId?: string): ParkingZone | null {
    const zones = this.zones().filter((z) => !z.isMaintenance && this.zoneAllowsVehicle(z, vehicleType));
    return zones.find((z) => ownerId && z.ownerId === ownerId)
      ?? zones.find((z) => !ownerId)
      ?? null;
  }

  findFirstFreeSlotForVehicle(
    vehicleType: string,
    isMonthly = false,
    ownerId?: string,
  ): {
    floorId: string;
    floorName: string;
    zoneId: string;
    zoneName: string;
    zoneCode: string;
    slotCode: string;
    startUnit: number;
  } | null {
    // The pick itself is computed by the backend summary; this only looks it up.
    const lower = (vehicleType || '').trim().toLowerCase();
    const byType = this.firstFreeByOwnerTypeSignal()[ownerId || ''];
    const pick = byType?.[lower]?.[isMonthly ? 'monthly' : 'daily'];
    return (pick as ReturnType<ParkingSlotService['findFirstFreeSlotForVehicle']>) ?? null;
  }

  loadRealisticDemoData(): void {
    this.refreshAll();
  }

  clearAllZoneAllocations(): void {
    for (const alloc of this.zoneAllocations()) {
      void this.releaseZoneAllocationByTokenOrPlate(
        alloc.token || alloc.vehicleNumber,
      ).catch(() => { /* release already toasted the failure */ });
    }
  }

  resetAllParkingData(): void {
    this.clearAllZoneAllocations();
    this.refreshAll();
  }
}
