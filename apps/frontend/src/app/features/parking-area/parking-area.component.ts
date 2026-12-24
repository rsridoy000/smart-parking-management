import { Component, OnInit, effect, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
  ParkingSlotService,
  ParkingFloor,
  ParkingZone,
  SlotRangeRule,
  ZoneVehicleAllocation,
  ZoneSummaryView,
  ZoneBlockView,
  VehicleUnitConfig,
} from '../../core/services/parking-slot.service';
import { RegistrationService } from '../../core/services/registration.service';
import { RoleService } from '../../core/services/role.service';
import { OwnerService } from '../../core/services/owner.service';
import { VehicleRegistration } from '../../shared/models/registration.model';

export type ZoneFilterTab = 'all' | 'daily' | 'monthly';
export type ParkEntryMode = 'token' | 'daily';

@Component({
  selector: 'app-parking-area',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './parking-area.component.html',
  styleUrl: './parking-area.component.scss',
})
export class ParkingAreaComponent implements OnInit {
  slotService = inject(ParkingSlotService);
  regService = inject(RegistrationService);
  roleService = inject(RoleService);
  ownerService = inject(OwnerService);
  router = inject(Router);
  route = inject(ActivatedRoute);

  // Code-based: only roles holding parking.zones.manage (super-admin, owner) may change zone/floor structure.
  canCreateZone = computed(() => {
    return this.roleService.hasPermission('parking.zones.manage');
  });

  // Super-admin picks the owner in the create form; an owner always writes under their own id.
  owners = this.ownerService.owners;
  isSuperAdmin = computed(() => this.roleService.currentRole() === 'super-admin');
  selectedCreateOwnerId = signal<string>('');
  selectedFloorOwnerId = signal<string>('');
  ownersLoadFailed = this.ownerService.ownersLoadFailed;

  private singleOwnerId = computed(() =>
    this.owners().length === 1 ? this.owners()[0].id : '',
  );

  // Default: the selected floor's owner, else the only owner when there is just one.
  createZoneOwnerId = computed(
    () =>
      this.selectedCreateOwnerId() ||
      this.floors().find((f) => f.id === this.selectedFloorId())?.ownerId ||
      this.singleOwnerId(),
  );
  newFloorOwnerId = computed(() => this.selectedFloorOwnerId() || this.singleOwnerId());

  // Parking settings (building name, vehicle units) belong to one owner; super-admin picks that owner here.
  selectedSettingsOwnerId = signal<string>('');
  settingsOwnerId = computed(() => {
    const user = this.roleService.currentUser();
    if (user?.role === 'owner') return user.id;
    if (user && user.role !== 'super-admin') return user.ownerId || '';
    return (
      this.selectedSettingsOwnerId() ||
      this.floors().find((f) => f.id === this.selectedFloorId())?.ownerId ||
      this.singleOwnerId()
    );
  });

  constructor() {
    // Owner context change (select, floor, owner list load) reloads that owner's settings only.
    effect(() => {
      const ownerId = this.settingsOwnerId();
      if (ownerId && ownerId !== this.slotService.settingsOwnerId()) {
        void this.slotService.loadSettings(ownerId).catch(() => { /* loadSettings already toasted the failure */ });
      }
    });
  }

  async onSettingsOwnerChange(ownerId: string): Promise<void> {
    this.selectedSettingsOwnerId.set(ownerId);
    try {
      await this.slotService.loadSettings(ownerId);
      this.buildingNameInput = this.buildingName();
    } catch {
      // The service already toasted the real backend error.
    }
  }

  private resolveSettingsOwnerId(): string | undefined {
    return this.settingsOwnerId() || undefined;
  }

  private resolveCreateOwnerId(selectedOwnerId: string): string | undefined {
    if (this.roleService.currentRole() === 'owner') {
      return this.roleService.currentUser()?.id;
    }
    return selectedOwnerId || undefined;
  }

  selectedZoneId = signal<string>('all');

  activeStatusFilter = signal<ZoneFilterTab>('all');

  searchQuery = signal<string>('');

  highlightedSlotCode = signal<string | null>(null);
  highlightedZoneId = signal<string | null>(null);
  private highlightTimer: ReturnType<typeof setTimeout> | null = null;

  selectedVehicleType = signal<string>('Car');

  showParkModal = signal<boolean>(false);
  showDetailsModal = signal<boolean>(false);
  showPackageSlotsModal = signal<boolean>(false);
  showVehicleConfigModal = signal<boolean>(false);

  entryMode = signal<ParkEntryMode>('token');

  modalPackagePlan = signal<'daily' | 'subscribed' | 'new_monthly' | null>(null);

  modalStep = signal<'type' | 'package'>('type');

  selectedMemberToken = signal<string>('');
  foundMonthlyMember = signal<VehicleRegistration | null>(null);

  inspectingAllocation = signal<ZoneVehicleAllocation | null>(null);

  targetZoneForPark = signal<string>('zone-a');

  selectedTargetSlot = signal<{ zoneId: string; slotNum: number } | null>(null);
  selectedSubSlot = signal<'A' | 'B' | 'C' | null>(null);
  subSlotTargetType = signal<'Bike' | 'Car' | null>(null);

  // Park fit (span, allowed type, occupancy) is decided by the backend park-preview endpoint.
  modalContiguousSlots = signal<{
    slotCodes: string[];
    isAvailable: boolean;
    errorMessage?: string;
    requiredSlots: number;
    suggestedZone?: { id: string; name: string; code: string; floorId?: string } | null;
  }>({ slotCodes: [], isAvailable: true, requiredSlots: 1 });
  modalRequiredSlots = computed<number>(() => this.modalContiguousSlots().requiredSlots);
  private parkPreviewSeq = 0;

  async refreshParkPreview(): Promise<void> {
    const seq = ++this.parkPreviewSeq;
    const zoneId = this.parkForm.zoneId;
    if (!zoneId || !this.allZones().some((z) => z.id === zoneId)) return;
    try {
      const preview = await this.slotService.parkPreview({
        zoneId,
        vehicleType: this.parkForm.vehicleType,
        targetStartUnit: this.selectedTargetSlot()?.slotNum,
        isMonthly: this.parkForm.isMonthly,
      });
      // A slow earlier answer must never overwrite the newest vehicle/zone choice.
      if (seq !== this.parkPreviewSeq) return;
      const suggested = preview.suggestedZone;
      if (suggested && suggested.id !== zoneId
        && this.allZones().some((z) => z.id === suggested.id)) {
        // Vehicle not selected in this zone: switch to its selected zone, no dead-end error.
        const fromName = this.allZones().find((z) => z.id === zoneId)?.name || 'this zone';
        this.parkForm.zoneId = suggested.id;
        this.targetZoneForPark.set(suggested.id);
        this.selectedTargetSlot.set(null);
        this.selectedSubSlot.set(null);
        this.parkForm.targetStartUnit = undefined;
        this.showToast(
          `${this.parkForm.vehicleType} is not selected in ${fromName}, so ${suggested.name} was selected automatically.`,
          'info',
        );
        await this.refreshParkPreview();
        return;
      }
      this.modalContiguousSlots.set(preview);
    } catch {
      // Preview failure never blocks parking; the backend park call still decides with live data.
    }
  }

  parkForm = {
    zoneId: 'zone-a',
    vehicleType: 'Car',
    vehicleNumber: '',
    token: '',
    customerName: '',
    mobileNumber: '',
    isMonthly: false,
    targetStartUnit: undefined as number | undefined,
  };

  dailySelectedCategory = signal<string>('Car');
  dailyOtherSubType = signal<string>('Truck');


  toastMessage = signal<{ text: string; type: 'success' | 'info' | 'error' } | null>(null);

  buildingName = this.slotService.buildingName;
  showBuildingEditModal = signal<boolean>(false);
  buildingNameInput = '';

  openBuildingEditModal(): void {
    this.ownerService.refreshFromBackend();
    this.buildingNameInput = this.buildingName();
    this.showBuildingEditModal.set(true);
  }

  closeBuildingEditModal(): void {
    this.showBuildingEditModal.set(false);
  }

  async submitBuildingName(): Promise<void> {
    const clean = this.buildingNameInput.trim();
    if (!clean) {
      this.showToast('Please enter a building name.', 'error');
      return;
    }
    const ownerId = this.resolveSettingsOwnerId();
    if (this.isSuperAdmin() && !ownerId) {
      this.showToast('Please select an owner — a super-admin must select an owner to save the building name.', 'error');
      return;
    }
    try {
      await this.slotService.setBuildingName(clean, ownerId);
      this.showToast(`Building name updated to "${clean}".`, 'success');
      this.closeBuildingEditModal();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Building name save failed.', 'error');
    }
  }

  floors = this.slotService.floors;
  selectedFloorId = this.slotService.selectedFloorId;
  showAddFloorModal = signal<boolean>(false);
  newFloorName = '';

  floorBuilderForm: {
    buildingName: string;
    floorName: string;
    zoneCount: number;
    zones: Array<{
      name: string;
      code: string;
      totalUnits: number;
      allowedVehicleTypes: string[];
      slotRanges: SlotRangeRule[];
    }>;
  } = {
    buildingName: '',
    floorName: '',
    zoneCount: 1,
    zones: [],
  };

  private buildEqualSlotRanges(totalUnits: number, types: string[]): SlotRangeRule[] {
    if (!types || types.length === 0 || totalUnits < 1) return [];
    const n = types.length;
    const base = Math.floor(totalUnits / n);
    const rem = totalUnits % n;
    const ranges: SlotRangeRule[] = [];
    let cursor = 1;
    for (let i = 0; i < n; i++) {
      const count = base + (i < rem ? 1 : 0);
      if (count <= 0) continue;
      const fromSlot = cursor;
      const toSlot = Math.min(totalUnits, cursor + count - 1);
      ranges.push({ fromSlot, toSlot, vehicleType: types[i] });
      cursor = toSlot + 1;
    }
    return ranges;
  }

  private makeDefaultBuilderZone() {
    const code = this.slotService.nextZoneCode(
      this.floorBuilderForm.zones.map((z) => z.code),
      this.newFloorOwnerId() || undefined,
    );
    return {
      name: `Zone ${code}`,
      code,
      totalUnits: 30,
      allowedVehicleTypes: [] as string[],
      slotRanges: [] as SlotRangeRule[],
    };
  }

  selectFloor(floorId: string): void {
    this.selectedFloorId.set(floorId);
    this.selectedZoneId.set('all');
  }

  openAddFloorModal(): void {
    this.newFloorName = '';
    this.selectedFloorOwnerId.set('');
    this.ownerService.refreshFromBackend();
    this.floorBuilderForm = {
      buildingName: this.buildingName(),
      floorName: '',
      zoneCount: 1,
      zones: [],
    };
    this.floorBuilderForm.zones = [this.makeDefaultBuilderZone()];
    this.showAddFloorModal.set(true);
  }

  onFloorZoneCountChange(count: any): void {
    if (count === '' || count === null || count === undefined) {
      this.floorBuilderForm.zoneCount = count;
      return;
    }
    const parsed = parseInt(String(count), 10);
    if (isNaN(parsed)) return;
    const safeCount = Math.max(1, Math.min(10, parsed));
    this.floorBuilderForm.zoneCount = safeCount;
    while (this.floorBuilderForm.zones.length < safeCount) {
      this.floorBuilderForm.zones.push(this.makeDefaultBuilderZone());
    }
    if (this.floorBuilderForm.zones.length > safeCount) {
      this.floorBuilderForm.zones = this.floorBuilderForm.zones.slice(0, safeCount);
    }
  }

  onFloorZoneCountBlur(): void {
    const parsed = parseInt(String(this.floorBuilderForm.zoneCount), 10);
    this.onFloorZoneCountChange(isNaN(parsed) || parsed < 1 ? 1 : parsed);
  }

  toggleBuilderZoneVehicle(zoneIdx: number, type: string): void {
    const z = this.floorBuilderForm.zones[zoneIdx];
    if (!z) return;
    const idx = z.allowedVehicleTypes.indexOf(type);
    if (idx >= 0) {
      z.allowedVehicleTypes.splice(idx, 1);
    } else {
      z.allowedVehicleTypes.push(type);
    }
    z.slotRanges = this.buildEqualSlotRanges(Number(z.totalUnits) || 30, z.allowedVehicleTypes);
  }

  onBuilderZoneUnitsChange(zoneIdx: number, units: number): void {
    const z = this.floorBuilderForm.zones[zoneIdx];
    if (!z) return;
    z.totalUnits = units;
    const n = Number(units);
    if (n >= 1 && z.allowedVehicleTypes.length > 0) {
      z.slotRanges = this.buildEqualSlotRanges(n, z.allowedVehicleTypes);
    }
  }

  addRangeToBuilderZone(zoneIdx: number): void {
    const z = this.floorBuilderForm.zones[zoneIdx];
    if (!z) return;
    const lastTo = z.slotRanges.length > 0 ? z.slotRanges[z.slotRanges.length - 1].toSlot : 0;
    const nextFrom = Math.min(z.totalUnits, lastTo + 1);
    const nextTo = Math.min(z.totalUnits, nextFrom + 4);
    z.slotRanges.push({ fromSlot: nextFrom, toSlot: nextTo, vehicleType: z.allowedVehicleTypes[0] || 'Car' });
  }

  removeRangeFromBuilderZone(zoneIdx: number, rangeIdx: number): void {
    const z = this.floorBuilderForm.zones[zoneIdx];
    if (z) z.slotRanges.splice(rangeIdx, 1);
  }

  closeAddFloorModal(): void {
    this.showAddFloorModal.set(false);
  }

  async submitAddFloor(): Promise<void> {
    const name = this.floorBuilderForm.floorName.trim();
    if (!name) {
      this.showToast('Please enter a floor name (e.g. 2nd Floor, 3rd Floor).', 'error');
      return;
    }
    const ownerId = this.resolveCreateOwnerId(this.newFloorOwnerId());
    if (!ownerId) {
      this.showToast('Please select an owner — a super-admin must select an owner to create a floor.', 'error');
      return;
    }
    try {
      const created = await this.slotService.createFloorWithZones({
        buildingName: this.floorBuilderForm.buildingName,
        floorName: name,
        ownerId,
        zones: this.floorBuilderForm.zones,
      });
      this.selectedZoneId.set('all');
      this.showToast(`Floor "${created.name}" created with ${this.floorBuilderForm.zones.length} zone(s)!`, 'success');
      this.closeAddFloorModal();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Floor create failed.', 'error');
    }
  }

  getFloorZoneCount(floorId: string): number {
    // Zone count per floor is computed by the backend floors response.
    return this.floors().find((f) => f.id === floorId)?.zoneCount ?? 0;
  }

  showEditFloorModal = signal<boolean>(false);
  editingFloor = signal<ParkingFloor | null>(null);
  editFloorNameInput = '';
  editFloorOrderInput = 0;

  zonesForEditingFloor = computed(() => {
    const fl = this.editingFloor();
    if (!fl) return [];
    return this.allZones().filter(z => (z.floorId || 'floor-ground') === fl.id);
  });

  openEditFloorModal(floor: ParkingFloor, event?: Event): void {
    event?.stopPropagation();
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Only Owner or Super Admin can customize floors.', 'error');
      return;
    }
    this.editingFloor.set(floor);
    this.editFloorNameInput = floor.name;
    this.editFloorOrderInput = floor.levelOrder;
    this.showEditFloorModal.set(true);
  }

  closeEditFloorModal(): void {
    this.showEditFloorModal.set(false);
    this.editingFloor.set(null);
  }

  async submitEditFloorName(): Promise<void> {
    const fl = this.editingFloor();
    const clean = this.editFloorNameInput.trim();
    if (!fl || !clean) {
      this.showToast('Please enter a valid floor name.', 'error');
      return;
    }
    try {
      const levelOrder = Number(this.editFloorOrderInput);
      await this.slotService.renameParkingFloor(
        fl.id, clean, Number.isFinite(levelOrder) ? levelOrder : undefined,
      );
      this.editingFloor.set({ ...fl, name: clean, levelOrder });
      this.showToast(`Floor renamed to "${clean}".`, 'success');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Floor rename failed.', 'error');
    }
  }

  addZoneToEditingFloor(): void {
    const fl = this.editingFloor();
    if (!fl) return;
    this.selectedFloorId.set(fl.id);
    this.closeEditFloorModal();
    this.openCreateZoneModal();
  }

  customizeZoneFromFloorModal(zone: ParkingZone): void {
    this.closeEditFloorModal();
    this.openEditZoneModal(zone);
  }

  deleteConfirmTarget = signal<{
    type: 'floor' | 'zone'; id: string; name: string;
    canDelete: boolean; deleteBlockReason: string | null;
  } | null>(null);

  deleteFloor(floorId: string, event?: Event): void {
    event?.stopPropagation();
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Guards and Managers cannot delete floors.', 'error');
      return;
    }
    // Even the last floor can be deleted; only parked/reserved data blocks it (backend decides).
    const fl = this.floors().find(f => f.id === floorId);
    if (!fl) return;

    this.deleteConfirmTarget.set({
      type: 'floor', id: floorId, name: fl.name,
      canDelete: fl.canDelete !== false, deleteBlockReason: fl.deleteBlockReason ?? null,
    });
  }

  vehicleUnits = computed<VehicleUnitConfig[]>(() => {
    return this.slotService.vehicleUnits().filter(u => u.isActive);
  });

  allZones = computed<ParkingZone[]>(() => {
    return this.slotService.zones();
  });

  overallStats = computed(() => {
    return this.slotService.zoneOverallStats();
  });

  zoneSummaries = computed<ZoneSummaryView[]>(() => {
    return this.slotService.zoneSummaries();
  });

  monthlyMembers = computed<VehicleRegistration[]>(() => {
    return this.regService.activeRegistrations().filter(r => r.packageType === 'Monthly');
  });

  filteredZones = computed<ZoneSummaryView[]>(() => {
    const list = this.zoneSummaries();
    const floorId = this.selectedFloorId();
    const zoneId = this.selectedZoneId();
    const query = this.searchQuery().trim().toUpperCase();
    const statusFilter = this.activeStatusFilter();

    return list
      .filter(s => (s.zone.floorId || 'floor-ground') === floorId)
      .filter(s => zoneId === 'all' || s.zone.id === zoneId)
      .map(s => {
        let allocations = s.allocations;

        if (statusFilter === 'daily') {
          allocations = allocations.filter(a => !a.isMonthly);
        } else if (statusFilter === 'monthly') {
          allocations = allocations.filter(a => a.isMonthly);
        }

        if (query) {
          allocations = allocations.filter(a => {
            const plate = (a.vehicleNumber || '').toUpperCase();
            const token = (a.token || '').toUpperCase();
            const name = (a.customerName || a.driverName || '').toUpperCase();
            return plate.includes(query) || token.includes(query) || name.includes(query);
          });
        }

        return {
          ...s,
          allocations,
        };
      });
  });

  activeVehicleConfig = computed<VehicleUnitConfig>(() => {
    const list = this.vehicleUnits();
    const sel = this.selectedVehicleType();
    return list.find(v => v.type.toLowerCase() === sel.toLowerCase()) || list[0];
  });

  packageMembersList = computed(() => {
    const members = this.monthlyMembers();
    const allocations = this.slotService.zoneAllocations().filter(a => a.isMonthly);

    return members.map((member: VehicleRegistration) => {
      const alloc = allocations.find(
        a => a.vehicleNumber.toUpperCase() === member.vehicleNumber.toUpperCase() ||
             a.token.toUpperCase() === member.token.toUpperCase()
      );

      const zone = alloc ? this.allZones().find(z => z.id === alloc.zoneId) : null;
      const zoneLabel = zone ? zone.name : (member.assignedSlot || 'Zone A');

      return {
        member,
        assignedZone: zoneLabel,
        unitSpan: alloc ? alloc.unitSpan : 4,
        isParked: alloc ? alloc.status === 'parked' : false,
      };
    });
  });

  ngOnInit(): void {
    void this.regService.refreshFromBackend();
    this.slotService.syncZoneDataFromStorage();
    if (this.isSuperAdmin()) this.ownerService.refreshFromBackend();
    this.route.queryParams.subscribe(params => {
      const floorId = params['floorId'];
      const zoneId = params['zoneId'];
      const slot = params['slot'];

      let resolvedZoneId: string | undefined = zoneId;
      if (floorId && this.floors().some(f => f.id === floorId)) {
        this.selectedFloorId.set(floorId);
      } else if (zoneId) {
        const z = this.slotService.zones().find(item => item.id === zoneId);
        if (z?.floorId) this.selectedFloorId.set(z.floorId);
      } else if (slot) {
        const prefix = String(slot).split('-')[0]?.trim().toUpperCase();
        const z = this.slotService.zones().find(item => item.code.toUpperCase() === prefix);
        if (z) {
          if (z.floorId) this.selectedFloorId.set(z.floorId);
          resolvedZoneId = z.id;
        }
      }

      if (this.highlightTimer) {
        clearTimeout(this.highlightTimer);
        this.highlightTimer = null;
      }

      if (slot) {
        this.activeStatusFilter.set('all');
        const normalizedSlot = String(slot).trim().toUpperCase();
        this.highlightedSlotCode.set(normalizedSlot);
        this.highlightedZoneId.set(resolvedZoneId ?? null);
        this.highlightTimer = setTimeout(() => {
          this.dismissHighlight();
        }, 3000);
      } else {
        this.highlightedSlotCode.set(null);
        this.highlightedZoneId.set(null);
      }

      if (resolvedZoneId && this.slotService.zones().some(z => z.id === resolvedZoneId)) {
        this.selectedZoneId.set(resolvedZoneId);
        setTimeout(() => {
          const targetSlot = this.highlightedSlotCode();
          const slotEl = targetSlot
            ? document.getElementById(`slot-${resolvedZoneId}-${targetSlot}`)
            : null;
          if (slotEl) {
            slotEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } else {
            document.getElementById(`zone-${resolvedZoneId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        }, 180);
      }
    });
  }

  isHighlightedSlot(zone: ParkingZone, col: number): boolean {
    const targetSlot = this.highlightedSlotCode();
    if (!targetSlot) return false;
    const targetZoneId = this.highlightedZoneId();
    if (targetZoneId && zone.id !== targetZoneId) return false;
    const formattedCol = col < 10 ? `0${col}` : `${col}`;
    return `${zone.code}-${formattedCol}`.toUpperCase() === targetSlot;
  }

  dismissHighlight(): void {
    if (this.highlightTimer) {
      clearTimeout(this.highlightTimer);
      this.highlightTimer = null;
    }
    this.highlightedSlotCode.set(null);
    this.highlightedZoneId.set(null);
  }


  zoneCodeOf(zoneId: string): string {
    const zone = this.allZones().find(z => z.id === zoneId);
    return (zone?.code || '').trim().toUpperCase();
  }

  targetZoneName(): string {
    const zone = this.allZones().find(z => z.id === this.targetZoneForPark());
    return zone ? zone.name : 'Parking Zone';
  }

  selectZone(zoneId: string): void {
    this.selectedZoneId.set(zoneId);
  }

  setStatusFilter(tab: ZoneFilterTab): void {
    this.activeStatusFilter.set(tab);
  }

  selectVehicleType(type: string): void {
    this.selectedVehicleType.set(type);
    if (this.entryMode() === 'daily') {
      this.parkForm.vehicleType = type;
    }
  }

  // Default vehicle is one selected in this zone (the clicked slot range first), never a code guess.
  private defaultVehicleTypeForZone(zoneId: string, slotNum?: number): string {
    const zone = this.allZones().find((z) => z.id === zoneId);
    const options = this.getAvailableVehicleTypesForZone(zoneId);
    if (slotNum && zone?.slotRanges?.length) {
      const designated = zone.slotRanges.find((r) => slotNum >= r.fromSlot && slotNum <= r.toSlot)?.vehicleType;
      const match = options.find((o) => o.type.toLowerCase() === (designated || '').toLowerCase());
      if (match) return match.type;
    }
    return options[0]?.type || 'Car';
  }

  // A vehicle picked outside this zone's selected list moves the modal to its selected zone.
  private autoSelectZoneForVehicle(vehicleType: string): void {
    const current = this.allZones().find((z) => z.id === this.parkForm.zoneId);
    if (!current || this.slotService.zoneAllowsVehicle(current, vehicleType)) return;
    const target = this.slotService.findZoneForVehicle(vehicleType, current.ownerId);
    if (!target || target.id === current.id) return;
    this.parkForm.zoneId = target.id;
    this.targetZoneForPark.set(target.id);
    this.selectedTargetSlot.set(null);
    this.selectedSubSlot.set(null);
    this.parkForm.targetStartUnit = undefined;
    this.showToast(
      `${vehicleType} is not selected in ${current.name}, so ${target.name} was selected automatically.`,
      'info',
    );
  }

  openParkModalForZone(zoneId: string): void {
    this.targetZoneForPark.set(zoneId);
    this.selectedTargetSlot.set(null);
    this.selectedSubSlot.set(null);
    this.parkForm.zoneId = zoneId;
    this.parkForm.targetStartUnit = undefined;
    this.parkForm.vehicleNumber = '';
    this.parkForm.customerName = '';
    this.parkForm.mobileNumber = '';
    this.parkForm.token = '';
    this.foundMonthlyMember.set(null);
    this.modalPackagePlan.set(null);
    this.modalStep.set('type');
    this.onSelectDailyCategory(this.defaultVehicleTypeForZone(zoneId));
    this.showParkModal.set(true);
    void this.refreshParkPreview();
  }

  openParkModalForSlot(zoneId: string, slotNum: number, subSlot?: 'A' | 'B' | 'C'): void {
    const summary = this.zoneSummaries().find(s => s.zone.id === zoneId);
    const blk = summary ? this.getBlock(summary, slotNum) : null;
    if (blk?.status === 'package_reserved') {
      return;
    }

    this.targetZoneForPark.set(zoneId);
    this.selectedTargetSlot.set({ zoneId, slotNum });
    this.selectedSubSlot.set(subSlot || null);
    this.parkForm.zoneId = zoneId;
    this.parkForm.targetStartUnit = slotNum;
    this.parkForm.vehicleNumber = '';
    this.parkForm.customerName = '';
    this.parkForm.mobileNumber = '';
    this.parkForm.token = '';
    this.foundMonthlyMember.set(null);
    this.modalStep.set('type');
    this.modalPackagePlan.set(null);

    if (subSlot) {
      const subType = this.subSlotTargetType() === 'Car' ? 'Car' : 'Bike';
      // Sub-slot type still respects the selected list; otherwise the zone default wins.
      const zone = this.allZones().find((z) => z.id === zoneId);
      this.onSelectDailyCategory(
        this.slotService.zoneAllowsVehicle(zone, subType)
          ? subType
          : this.defaultVehicleTypeForZone(zoneId, slotNum),
      );
    } else {
      this.onSelectDailyCategory(this.defaultVehicleTypeForZone(zoneId, slotNum));
    }
    this.showParkModal.set(true);
    void this.refreshParkPreview();
  }

  openParkModalForSubSlot(zoneId: string, slotNum: number, subSlot: 'A' | 'B' | 'C', subType: 'Bike' | 'Car' = 'Bike'): void {
    this.subSlotTargetType.set(subType);
    this.openParkModalForSlot(zoneId, slotNum, subSlot);
  }

  getAvailableVehicleTypesForZone(zoneId: string): { type: string; icon: string; label: string; desc?: string }[] {
    // Allowed vehicle choices per zone come from the backend zones/summary response.
    const selected = this.allZones().find((z) => z.id === zoneId)?.availableVehicleTypes ?? [];
    if (this.selectedSubSlot() !== null) {
      const wanted = this.subSlotTargetType() === 'Car'
        || (this.selectedSubSlot() === 'B' && this.zoneCodeOf(zoneId) === 'C' && this.parkForm.vehicleType === 'Car')
        ? ['Car']
        : ['Bike', 'Cycle'];
      const narrowed = selected.filter((o) => wanted.includes(o.type));
      // A sub-slot never offers a type the owner did not select for this zone.
      return narrowed.length > 0 ? narrowed : selected;
    }
    return selected;
  }

  onSelectDailyCategoryAndAdvance(cat: string): void {
    this.onSelectDailyCategory(cat);
    this.modalStep.set('package');
  }

  // Token: TN- plus 6 digits, as before.
  private generateToken(): string {
    const buf = new Uint32Array(1);
    do { crypto.getRandomValues(buf); } while (buf[0] >= 4294800000);
    return 'TN-' + String(100000 + (buf[0] % 900000));
  }

  selectPackagePlan(plan: 'daily' | 'subscribed' | 'new_monthly'): void {
    this.modalPackagePlan.set(plan);
    if (plan === 'daily') {
      this.parkForm.isMonthly = false;
      this.parkForm.token = this.generateToken();
      this.parkForm.vehicleNumber = '';
    } else if (plan === 'subscribed') {
      this.parkForm.isMonthly = true;
      this.parkForm.token = '';
      this.parkForm.vehicleNumber = '';
      this.parkForm.customerName = '';
      this.parkForm.mobileNumber = '';
      this.selectedMemberToken.set('');
      this.foundMonthlyMember.set(null);
    } else {
      this.parkForm.isMonthly = true;
    }
  }

  goToDailyRegistration(): void {
    const zoneId = this.parkForm.zoneId || 'zone-a';
    const target = this.selectedTargetSlot();
    const slotCode = target
      ? `${this.zoneCodeOf(zoneId) || 'A'}-${target.slotNum < 10 ? '0' + target.slotNum : target.slotNum}`
      : 'A-01';
    this.closeParkModal();
    this.router.navigate(['/registration'], {
      queryParams: {
        pkg: 'Daily',
        targetZone: zoneId,
        slot: slotCode,
        type: this.parkForm.vehicleType,
      }
    });
  }

  goToMonthlyRegistration(): void {
    const zoneId = this.parkForm.zoneId || 'zone-a';
    const target = this.selectedTargetSlot();
    const slotCode = target
      ? `${this.zoneCodeOf(zoneId) || 'A'}-${target.slotNum < 10 ? '0' + target.slotNum : target.slotNum}`
      : 'A-01';
    this.closeParkModal();
    this.router.navigate(['/registration'], {
      queryParams: {
        pkg: 'Monthly',
        targetZone: zoneId,
        slot: slotCode,
        type: this.parkForm.vehicleType,
      }
    });
  }

  showCreateZoneModal = signal(false);
  createZoneForm = {
    name: '',
    code: '',
    floorId: '',
    description: '',
    totalUnits: 30,
    allowedVehicleTypes: ['Car', 'Bike', 'CNG'] as string[],
    slotRanges: [] as SlotRangeRule[],
  };

  allVehicleTypeOptions = [
    { type: 'Bike', icon: 'two_wheeler', label: 'Bike' },
    { type: 'Cycle', icon: 'directions_bike', label: 'Cycle' },
    { type: 'Car', icon: 'directions_car', label: 'Car' },
    { type: 'CNG', icon: 'electric_rickshaw', label: 'CNG' },
    { type: 'Rickshaw', icon: 'pedal_bike', label: 'Rickshaw' },
    { type: 'Mini Bus', icon: 'directions_bus', label: 'Mini Bus' },
    { type: 'Truck', icon: 'local_shipping', label: 'Truck' },
    { type: 'Pickup', icon: 'local_shipping', label: 'Pickup' },
    { type: 'Ambulance', icon: 'medical_services', label: 'Ambulance' },
    { type: 'Bus', icon: 'directions_bus', label: 'Heavy Bus' },
  ];

  editingZoneId = signal<string | null>(null);

  openCreateZoneModal(): void {
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Guards and Managers cannot create parking zones.', 'error');
      return;
    }
    this.editingZoneId.set(null);
    this.selectedCreateOwnerId.set('');
    this.ownerService.refreshFromBackend();
    const nextCode = this.slotService.nextZoneCode([], this.createZoneOwnerId() || undefined);
    this.createZoneForm = {
      name: `Zone ${nextCode}`,
      code: nextCode,
      floorId: this.selectedFloorId(),
      description: `Custom Zone ${nextCode}`,
      totalUnits: 30,
      allowedVehicleTypes: [],
      slotRanges: [],
    };
    this.showCreateZoneModal.set(true);
  }

  // Changing the owner re-suggests that owner's smallest unused code while the name is still auto-generated.
  onCreateZoneOwnerChange(ownerId: string): void {
    this.selectedCreateOwnerId.set(ownerId);
    if (this.editingZoneId()) return;
    if (/^Zone [A-Z]{1,3}$/.test(this.createZoneForm.name.trim())) {
      const code = this.slotService.nextZoneCode([], ownerId || undefined);
      this.createZoneForm = { ...this.createZoneForm, name: `Zone ${code}`, code, description: `Custom Zone ${code}` };
    }
  }

  openEditZoneModal(zone: ParkingZone): void {
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Only Super Admin / Owner can customize zones.', 'error');
      return;
    }
    this.editingZoneId.set(zone.id);
    this.selectedCreateOwnerId.set(zone.ownerId || '');
    if (this.isSuperAdmin()) this.ownerService.refreshFromBackend();
    this.createZoneForm = {
      name: zone.name,
      code: zone.code,
      floorId: zone.floorId || '',
      description: zone.description || '',
      totalUnits: zone.totalUnits,
      allowedVehicleTypes: [...(zone.allowedVehicleTypes || ['Car', 'Bike'])],
      slotRanges: zone.slotRanges ? zone.slotRanges.map(r => ({ ...r })) : [],
    };
    this.showCreateZoneModal.set(true);
  }

  addRangeToEditZone(): void {
    const lastTo = this.createZoneForm.slotRanges.length > 0
      ? this.createZoneForm.slotRanges[this.createZoneForm.slotRanges.length - 1].toSlot
      : 0;
    const fromSlot = Math.min(this.createZoneForm.totalUnits, lastTo + 1);
    const toSlot = Math.min(this.createZoneForm.totalUnits, fromSlot + 4);
    this.createZoneForm.slotRanges.push({
      fromSlot,
      toSlot,
      vehicleType: this.createZoneForm.allowedVehicleTypes[0] || 'Car',
    });
  }

  removeRangeFromEditZone(idx: number): void {
    this.createZoneForm.slotRanges.splice(idx, 1);
  }

  closeCreateZoneModal(): void {
    this.showCreateZoneModal.set(false);
    this.editingZoneId.set(null);
  }

  toggleAllowedVehicleType(type: string): void {
    const idx = this.createZoneForm.allowedVehicleTypes.indexOf(type);
    if (idx >= 0) {
      this.createZoneForm.allowedVehicleTypes.splice(idx, 1);
    } else {
      this.createZoneForm.allowedVehicleTypes.push(type);
    }
    this.createZoneForm.slotRanges = this.buildEqualSlotRanges(
      Number(this.createZoneForm.totalUnits) || 30,
      this.createZoneForm.allowedVehicleTypes
    );
  }

  onCreateZoneUnitsChange(units: number): void {
    this.createZoneForm.totalUnits = units;
    const n = Number(units);
    if (n >= 1 && this.createZoneForm.allowedVehicleTypes.length > 0) {
      this.createZoneForm.slotRanges = this.buildEqualSlotRanges(n, this.createZoneForm.allowedVehicleTypes);
    }
  }

  async submitCreateZone(): Promise<void> {
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Guards and Managers cannot create parking zones.', 'error');
      return;
    }
    if (!this.createZoneForm.name.trim() || !this.createZoneForm.code.trim()) {
      this.showToast('Please provide Zone Name and Code!', 'error');
      return;
    }
    if (this.createZoneForm.allowedVehicleTypes.length === 0) {
      this.showToast('Please select at least 1 Allowed Vehicle Type!', 'error');
      return;
    }
    const editId = this.editingZoneId();
    if (editId) {
      const originalOwnerId = this.allZones().find((z) => z.id === editId)?.ownerId || '';
      const nextOwnerId = this.createZoneOwnerId();
      if (this.isSuperAdmin() && !nextOwnerId) {
        this.showToast('Please select an owner — a zone cannot be left without an owner.', 'error');
        return;
      }
      try {
        await this.slotService.updateParkingZoneFull(editId, {
          name: this.createZoneForm.name.trim(),
          code: this.createZoneForm.code.trim().toUpperCase(),
          totalUnits: Number(this.createZoneForm.totalUnits) || 30,
          description: this.createZoneForm.description.trim(),
          allowedVehicleTypes: [...this.createZoneForm.allowedVehicleTypes],
          slotRanges: this.createZoneForm.slotRanges,
          floorId: this.createZoneForm.floorId || undefined,
          // Owner transfer is super-admin only and sent only when it actually changed.
          ...(this.isSuperAdmin() && nextOwnerId && nextOwnerId !== originalOwnerId ? { ownerId: nextOwnerId } : {}),
        });
        this.showToast(`Zone "${this.createZoneForm.name.trim()}" customized successfully!`, 'success');
        this.closeCreateZoneModal();
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : 'Zone update failed.', 'error');
      }
      return;
    }
    const ownerId = this.resolveCreateOwnerId(this.createZoneOwnerId());
    if (!ownerId) {
      this.showToast('Please select an owner — a super-admin must select an owner to create a zone.', 'error');
      return;
    }
    try {
      const newZone = await this.slotService.addParkingZone({
        name: this.createZoneForm.name.trim(),
        code: this.createZoneForm.code.trim().toUpperCase(),
        description: this.createZoneForm.description.trim(),
        totalUnits: Number(this.createZoneForm.totalUnits) || 30,
        allowedVehicleTypes: [...this.createZoneForm.allowedVehicleTypes],
        floorId: this.createZoneForm.floorId || this.selectedFloorId(),
        slotRanges: this.createZoneForm.slotRanges,
        ownerId,
      });
      this.showToast(`Zone ${newZone.name} created successfully with ${newZone.totalUnits} slots!`, 'success');
      this.closeCreateZoneModal();
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Zone create failed.', 'error');
    }
  }

  loadDemoData(): void {
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Only Owner or Super Admin can load default zones.', 'error');
      return;
    }
    this.slotService.refreshAll();
    this.showToast('Parking data refreshed from database!', 'success');
  }

  setEntryMode(mode: ParkEntryMode): void {
    this.entryMode.set(mode);

    if (mode === 'token') {
      this.parkForm.isMonthly = true;
      this.parkForm.token = '';
      this.parkForm.vehicleNumber = '';
      this.parkForm.customerName = '';
      this.parkForm.mobileNumber = '';
      this.selectedMemberToken.set('');
      this.foundMonthlyMember.set(null);
    } else {
      this.selectedMemberToken.set('');
      this.foundMonthlyMember.set(null);
      this.parkForm.isMonthly = false;
      this.dailySelectedCategory.set('Car');
      this.dailyOtherSubType.set('Truck');
      this.parkForm.vehicleType = 'Car';
      this.parkForm.vehicleNumber = '';
      this.parkForm.token = this.generateToken();
      this.parkForm.customerName = '';
      this.parkForm.mobileNumber = '';
    }
  }

  goToMemberRegistration(): void {
    const zoneId = this.parkForm.zoneId || 'zone-a';
    this.closeParkModal();
    this.router.navigate(['/registration'], {
      queryParams: {
        pkg: 'Daily',
        targetZone: zoneId,
      }
    });
  }

  onSelectDailyCategory(cat: string): void {
    this.dailySelectedCategory.set(cat);
    if (cat === 'Other') {
      this.parkForm.vehicleType = this.dailyOtherSubType();
    } else {
      this.parkForm.vehicleType = cat;
    }
    if (this.showParkModal()) this.autoSelectZoneForVehicle(this.parkForm.vehicleType);
    void this.refreshParkPreview();
  }

  onSelectDailyOtherSubType(subType: string): void {
    this.dailyOtherSubType.set(subType);
    this.parkForm.vehicleType = subType;
    if (this.showParkModal()) this.autoSelectZoneForVehicle(subType);
    void this.refreshParkPreview();
  }


  private tokenSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private tokenSearchSeq = 0;

  onTokenInputChange(token: string): void {
    // A newer keystroke cancels any pending DB lookup, so it cannot overwrite the form.
    if (this.tokenSearchTimer) clearTimeout(this.tokenSearchTimer);
    const seq = ++this.tokenSearchSeq;
    const raw = (token || '').trim();
    this.parkForm.token = raw;
    this.selectedMemberToken.set(raw);

    if (!raw) {
      this.foundMonthlyMember.set(null);
      this.parkForm.vehicleNumber = '';
      this.parkForm.customerName = '';
      this.parkForm.mobileNumber = '';
      return;
    }

    const query = raw.toUpperCase();
    const numOnly = query.replace(/^TN-?/, '');

    const member = this.monthlyMembers().find(m => {
      const mToken = (m.token || '').trim().toUpperCase();
      return mToken === query || mToken.replace(/^TN-?/, '') === numOnly;
    });

    if (member) {
      this.applyMonthlyMember(member);
    } else {
      this.foundMonthlyMember.set(null);
      this.parkForm.vehicleNumber = '';
      this.parkForm.customerName = '';
      this.parkForm.mobileNumber = '';
      // Beyond the loaded first 100, the DB search decides; exact monthly token only.
      if (raw.length >= 3) {
        this.tokenSearchTimer = setTimeout(() => {
          void this.regService.searchActiveMembers(raw, 'Monthly')
            .then((rows) => {
              if (seq !== this.tokenSearchSeq) return;
              const serverMember = rows.find((m) => {
                const mToken = (m.token || '').trim().toUpperCase();
                return m.packageType === 'Monthly' &&
                  (mToken === query || mToken.replace(/^TN-?/, '') === numOnly);
              });
              if (serverMember) this.applyMonthlyMember(serverMember);
            })
            .catch(() => { /* Local not-found state already shows. */ });
        }, 300);
      }
    }
  }

  private applyMonthlyMember(member: VehicleRegistration): void {
    this.foundMonthlyMember.set(member);
    this.parkForm.token = member.token;
    this.parkForm.vehicleNumber = member.vehicleNumber;
    this.parkForm.customerName = member.customerName;
    this.parkForm.mobileNumber = member.mobileNumber;
    this.parkForm.isMonthly = true;

    const effectiveType = (member.vehicleType === 'Other' && member.otherTypeDetail)
      ? member.otherTypeDetail
      : (member.vehicleType || 'Car');

    const matchedConfig = this.vehicleUnits().find(
      v => v.type.toLowerCase() === effectiveType.toLowerCase() ||
           v.id.toLowerCase() === effectiveType.toLowerCase()
    );
    this.parkForm.vehicleType = matchedConfig ? matchedConfig.type : effectiveType;
    this.dailySelectedCategory.set(this.parkForm.vehicleType);
    this.autoSelectZoneForVehicle(this.parkForm.vehicleType);
    void this.refreshParkPreview();
  }

  onSelectMemberToken(token: string): void {
    this.onTokenInputChange(token);
  }

  closeParkModal(): void {
    this.showParkModal.set(false);
  }

  async confirmParkVehicle(): Promise<void> {
    await this.refreshParkPreview();
    const contig = this.modalContiguousSlots();
    if (!contig.isAvailable) {
      alert(contig.errorMessage || 'Cannot park: insufficient contiguous space for this vehicle in this slot!');
      return;
    }

    const plan = this.modalPackagePlan();
    if (plan === 'subscribed') {
      if (!this.parkForm.token.trim()) {
        alert('Please enter member token number (e.g. TN-849301)!');
        return;
      }
      if (!this.foundMonthlyMember()) {
        alert('No registered monthly member found with this token number! Please check and try again.');
        return;
      }
    } else if (plan === 'daily') {
      if (!this.parkForm.vehicleNumber.trim()) {
        const rand = Math.floor(1000 + Math.random() * 9000);
        this.parkForm.vehicleNumber = (this.parkForm.vehicleType.slice(0, 3).toUpperCase()) + '-' + rand;
      }
    }

    const res = await this.slotService.parkVehicleInZone({
      zoneId: this.parkForm.zoneId,
      vehicleNumber: this.parkForm.vehicleNumber,
      vehicleType: this.parkForm.vehicleType,
      otherTypeDetail: this.foundMonthlyMember()?.otherTypeDetail,
      token: this.parkForm.token || this.generateToken(),
      driverName: this.parkForm.customerName,
      customerName: this.parkForm.customerName,
      isMonthly: this.parkForm.isMonthly,
      targetStartUnit: this.parkForm.targetStartUnit,
      targetSubSlot: this.selectedSubSlot() || undefined,
    });

    if (res.success) {
      this.showToast(res.message, 'success');
      this.closeParkModal();
    } else {
      this.showToast(res.message, 'error');
    }
  }

  onVehicleBlockClick(vehicle: ZoneVehicleAllocation): void {
    this.inspectingAllocation.set(vehicle);
    this.showDetailsModal.set(true);
  }

  closeDetailsModal(): void {
    this.showDetailsModal.set(false);
    this.inspectingAllocation.set(null);
  }

  async confirmExitVehicle(): Promise<void> {
    const alloc = this.inspectingAllocation();
    if (!alloc) return;

    let res;
    try {
      res = await this.slotService.exitZoneAllocation(alloc.id);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Vehicle exit failed.', 'error');
      return;
    }
    if (res.success) {
      // Entry-exit only: the subscription and its DB record stay untouched.
      if (res.isMonthly) {
        this.showToast(`Monthly Member ${alloc.vehicleNumber} exited! Reserved slot added at the end.`, 'info');
      } else {
        this.showToast(`Vehicle ${alloc.vehicleNumber} exited! Space is now free for new vehicles.`, 'success');
      }
      this.closeDetailsModal();
    }
  }

  openVehicleConfigModal(): void {
    this.ownerService.refreshFromBackend();
    this.showVehicleConfigModal.set(true);
  }

  closeVehicleConfigModal(): void {
    this.showVehicleConfigModal.set(false);
  }

  async updateVehicleUnitSize(id: string, newSize: number): Promise<void> {
    const size = Math.max(1, Number(newSize) || 1);
    const ownerId = this.resolveSettingsOwnerId();
    if (this.isSuperAdmin() && !ownerId) {
      this.showToast('Please select an owner — a super-admin must select an owner to save vehicle settings.', 'error');
      return;
    }
    try {
      await this.slotService.updateVehicleUnitSize(id, size, ownerId);
      this.showToast('Vehicle unit ratio updated!', 'success');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Vehicle settings save failed.', 'error');
    }
  }

  deleteZone(zoneId: string): void {
    if (!this.canCreateZone()) {
      this.showToast('Access denied: Guards and Managers cannot delete parking zones.', 'error');
      return;
    }
    const zone = this.allZones().find(z => z.id === zoneId);
    if (!zone) return;

    this.deleteConfirmTarget.set({
      type: 'zone', id: zoneId, name: zone.name,
      canDelete: zone.canDelete !== false, deleteBlockReason: zone.deleteBlockReason ?? null,
    });
  }

  async confirmDeleteTarget(): Promise<void> {
    const tgt = this.deleteConfirmTarget();
    if (!tgt) return;
    if (!tgt.canDelete) {
      this.showToast(tgt.deleteBlockReason || 'This cannot be deleted.', 'error');
      return;
    }
    try {
      if (tgt.type === 'floor') {
        await this.slotService.deleteParkingFloor(tgt.id);
        if (this.editingFloor()?.id === tgt.id) {
          this.closeEditFloorModal();
        }
        this.selectedZoneId.set('all');
        this.showToast(`Floor "${tgt.name}" deleted.`, 'info');
      } else {
        await this.slotService.deleteParkingZone(tgt.id);
        this.showToast(`${tgt.name} deleted.`, 'info');
      }
      this.deleteConfirmTarget.set(null);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'Delete failed.', 'error');
    }
  }

  cancelDeleteTarget(): void {
    this.deleteConfirmTarget.set(null);
  }

  openPackageSlotsModal(): void {
    this.showPackageSlotsModal.set(true);
  }

  closePackageSlotsModal(): void {
    this.showPackageSlotsModal.set(false);
  }

  getPackageReservedSlotMap(summary: ZoneSummaryView): Map<number, string> {
    // Reserved slots are computed by the backend summary; this only reshapes them for the template.
    return new Map((summary.reservedSlots ?? []).map((r) => [r.unit, r.category]));
  }

  getPackageReservedSlotSet(summary: ZoneSummaryView): Set<number> {
    return new Set((summary.reservedSlots ?? []).map((r) => r.unit));
  }

  getUnparkedPackageQuota(zoneId: string): number {
    return this.zoneSummaries().find((s) => s.zone.id === zoneId)?.unparkedPackageQuota ?? 0;
  }

  getZoneVehicleBreakdown(summary: ZoneSummaryView): { type: string; icon: string; count: number; isMonthly: number }[] {
    return summary.vehicleBreakdown ?? [];
  }

  getSlotDesignatedType(zone: ParkingZone, slotNum: number): string | null {
    const summary = this.zoneSummaries().find((s) => s.zone.id === zone.id);
    return summary?.slots?.find((slot) => slot.unit === slotNum)?.designatedType ?? null;
  }

  getZoneSlotNumbers(total: number): number[] {
    return Array.from({ length: Math.max(1, total || 30) }, (_, i) => i + 1);
  }

  getCustomZoneRows(total: number): Array<{ left: number[]; right: number[] }> {
    const count = Math.max(1, total || 30);
    const leftCount = Math.ceil(count / 2);
    const leftSlots = Array.from({ length: leftCount }, (_, i) => i + 1);
    const rightSlots = Array.from({ length: count - leftCount }, (_, i) => leftCount + i + 1);

    const numRows = Math.max(Math.ceil(leftSlots.length / 5), Math.ceil(rightSlots.length / 5));
    const rows: Array<{ left: number[]; right: number[] }> = [];
    for (let r = 0; r < numRows; r++) {
      rows.push({
        left: leftSlots.slice(r * 5, r * 5 + 5),
        right: rightSlots.slice(r * 5, r * 5 + 5),
      });
    }
    return rows;
  }

  getBlock(summary: ZoneSummaryView, slotNum: number): ZoneBlockView {
    // Blocks (dual/tri/vehicle/reserved/free) are computed by the backend summary.
    const block = summary.blocks.find(
      (b) => slotNum >= b.startUnit && slotNum < b.startUnit + b.unitSpan,
    );
    if (block) {
      return {
        ...block,
        bike1: block.bike1 ?? block.subSlotA ?? undefined,
        bike2: block.bike2 ?? block.subSlotB ?? undefined,
        bike3: block.bike3 ?? block.subSlotC ?? undefined,
      };
    }
    return {
      blockId: `${summary.zone.id}-free-${slotNum}`,
      zoneId: summary.zone.id,
      zoneCode: summary.zone.code,
      startUnit: slotNum,
      unitSpan: 1,
      type: 'free',
      status: 'available',
    };
  }

  isSlotPrimary(summary: ZoneSummaryView, slotNum: number): boolean {
    return summary.slots?.find((slot) => slot.unit === slotNum)?.isPrimary ?? false;
  }

  isSlotExtension(summary: ZoneSummaryView, slotNum: number): boolean {
    return summary.slots?.find((slot) => slot.unit === slotNum)?.isExtension ?? false;
  }

  getExtensionLabel(summary: ZoneSummaryView, slotNum: number): string {
    return summary.slots?.find((slot) => slot.unit === slotNum)?.extensionLabel ?? '';
  }

  private showToast(text: string, type: 'success' | 'info' | 'error'): void {
    this.toastMessage.set({ text, type });
    setTimeout(() => {
      this.toastMessage.set(null);
    }, 4000);
  }
}
