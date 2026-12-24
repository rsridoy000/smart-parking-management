import { Component, inject, OnDestroy, OnInit, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { EntryExitService, dhakaDateString, dhakaTimeString, msUntilNextDhakaMidnight, type EntryExitApiRecord, type EntryExitApiSummary } from '../../core/services/entry-exit.service';
import { RoleService } from '../../core/services/role.service';
import { RegistrationService } from '../../core/services/registration.service';
import { ParkingSlotService } from '../../core/services/parking-slot.service';
import { VehicleRegistration } from '../../shared/models/registration.model';
import { SMART_PARKING_LOGO } from '../../shared/constants/logo.constant';
import * as QRCode from 'qrcode';
import { jsPDF } from 'jspdf';

type EntryExitMode = 'entry' | 'exit';
type VehicleCategory = 'Cycle' | 'Bike' | 'Car' | 'Other';
type RecordsFilterType = 'All' | 'In' | 'Parked' | 'Exited';

interface VehicleCategoryConfig {
  type: VehicleCategory;
  name: string;
  icon: string;
  color: string;
  badgeBg: string;
  badgeColor: string;
  slotPrefix: string;
  totalSlots: number;
  hasPlateNumber: boolean;
}

export interface ParkedVehicleItem {
  id: string;
  serialNo?: number;
  token: string;
  vehicleNumber: string;
  category: VehicleCategory;
  subType?: string;
  slotNumber: string;
  floorName?: string;
  zoneName?: string;
  entryTime: Date;
  exitTime?: Date;
  durationText?: string;
  driverName?: string;
  driverPhone?: string;
  isMemberPlan: boolean;
  planName?: string;
  entryFeePaid: number;
  entryPaymentMethod: 'Cash' | 'bKash' | 'Nagad' | 'Free Plan';
  status: 'Parked' | 'Exited';
  amount?: number;
  paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Free Plan';
  paymentStatus?: 'Paid' | 'Pending';
  gate: string;
  guardName: string;
  qrCodeUrl?: string;
}

interface SlotGridItem {
  slotCode: string;
  isOccupied: boolean;
  vehicleItem?: ParkedVehicleItem;
}

@Component({
  selector: 'app-entry-exit',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './entry-exit.component.html',
  styleUrl: './entry-exit.component.scss',
})
export class EntryExitComponent implements OnInit, OnDestroy {
  private entryExitService = inject(EntryExitService);
  private route = inject(ActivatedRoute);
  roleService = inject(RoleService);
  regService = inject(RegistrationService);
  slotService = inject(ParkingSlotService);

  currentMode = signal<EntryExitMode>('entry');

  activeView = signal<'main' | 'checkin' | 'exit'>('main');

  isFormOpen = signal<boolean>(true);

  selectedCategory = signal<VehicleCategory>('Car');

  recordsFilter = signal<RecordsFilterType>('All');
  recordsSearchQuery = signal<string>('');

  guardName = computed(() => this.roleService.currentUser()?.name || 'Guard');
  guardGate = computed(() => this.roleService.currentUser()?.assignedBuilding || 'Main Gate');

  readonly categories: VehicleCategoryConfig[] = [
    {
      type: 'Cycle',
      name: 'Bicycle',
      icon: 'pedal_bike',
      color: '#10B981',
      badgeBg: '#DCFCE7',
      badgeColor: '#15803D',
      slotPrefix: 'A',
      totalSlots: 30,
      hasPlateNumber: false,
    },
    {
      type: 'Bike',
      name: 'Motorcycle',
      icon: 'two_wheeler',
      color: '#0891b2',
      badgeBg: '#CFFAFE',
      badgeColor: '#0E7490',
      slotPrefix: 'A',
      totalSlots: 30,
      hasPlateNumber: true,
    },
    {
      type: 'Car',
      name: 'Private Car',
      icon: 'directions_car',
      color: '#3B82F6',
      badgeBg: '#DBEAFE',
      badgeColor: '#1D4ED8',
      slotPrefix: 'B',
      totalSlots: 30,
      hasPlateNumber: true,
    },
    {
      type: 'Other',
      name: 'Heavy / Other',
      icon: 'directions_bus',
      color: '#F59E0B',
      badgeBg: '#FEF3C7',
      badgeColor: '#B45309',
      slotPrefix: 'C',
      totalSlots: 30,
      hasPlateNumber: true,
    },
  ];

  vehicles = signal<ParkedVehicleItem[]>([]);
  // Today in/out and parked counts come from the same database summary as the dashboard.
  gateSummary = signal<EntryExitApiSummary>({ todayIn: 0, todayOut: 0, currentlyParked: 0 });

  entryForm = {
    vehicleNumber: '',
    cycleToken: '',
    generalToken: '',
    driverName: '',
    driverPhone: '',
    subType: 'Microbus',
    entryPaymentMethod: 'Cash' as 'Cash' | 'bKash' | 'Nagad',
  };

  foundMember = signal<VehicleRegistration | null>(null);
  private lastResolvedSlotInfo: {
    floorId: string;
    floorName: string;
    zoneId: string;
    zoneName: string;
    zoneCode: string;
    slotCode: string;
    startUnit: number;
  } | null = null;

  memberSearchToken: string = '';
  memberSearchStatus: { found: boolean; message: string; member?: VehicleRegistration } | null = null;

  exitSearchToken: string = '';
  exitSearchStatus: { found: boolean; message: string; vehicle?: ParkedVehicleItem } | null = null;

  otherSubTypes = ['Bus', 'Truck', 'Microbus', 'Pickup', 'CNG', 'Ambulance'];

  lastEntrySlip: ParkedVehicleItem | null = null;
  showEntryModal = false;

  selectedExitVehicle: ParkedVehicleItem | null = null;
  exitSearchQuery = '';
  exitPaymentMethod: 'Cash' | 'bKash' | 'Nagad' = 'Cash';
  lastExitReceipt: { vehicle: ParkedVehicleItem; bill: any } | null = null;
  private lastReceiptAmount: number | undefined;
  showExitModal = false;

  actionMessage: { text: string; type: 'success' | 'error' | 'info' } | null = null;

  private midnightTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    void this.loadFromBackend();
    this.refreshTokens();
    this.handleRouteQueryParams();
    void this.regService.refreshFromBackend();
    this.scheduleMidnightReload();
  }

  ngOnDestroy(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
  }

  // A page left open overnight reloads at Dhaka midnight: today in/out reset, parked rows stay.
  private scheduleMidnightReload(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    this.midnightTimer = setTimeout(() => {
      void this.loadFromBackend();
      this.scheduleMidnightReload();
    }, msUntilNextDhakaMidnight());
  }

  // Gate records load from entry_exit_logs through the API; no mock or localStorage seed.
  async loadFromBackend(search?: string): Promise<void> {
    try {
      // Search runs in the DB, so matches beyond the first 1000 logs are found too.
      const res = await this.entryExitService.list(1000, 0, search ? { search } : {});
      // Merge the full parked and today sets so the paged log list can never hide either one.
      const byId = new Map<string, EntryExitApiRecord>();
      for (const log of [...(res.logs || res.records || []), ...(res.activeVehicles || []), ...(res.todayVehicles || [])]) {
        if (!byId.has(log.id)) byId.set(log.id, log);
      }
      const logs = [...byId.values()];
      const mapped = logs.map((log, index) => this.mapApiRecord(log, index));
      if (!logs.every((log) => log.serialNo != null)) {
        // Pre-restart fallback: a full reload renumbers chronologically (oldest #1, newest last),
        // so a new check-in takes the next serial and never duplicates an existing #1.
        if (!search) {
          [...mapped]
            .sort((a, b) => a.entryTime.getTime() - b.entryTime.getTime() || a.id.localeCompare(b.id))
            .forEach((rec, i) => { rec.serialNo = i + 1; });
        } else {
          // A search reload keeps each row's full-list serial; unknown rows go above the known max, never on top of one.
          const knownSerial = new Map(this.vehicles().map((v) => [v.id, v.serialNo]));
          let nextSerial = Math.max(0, ...[...knownSerial.values()].filter((v): v is number => !!v)) + 1;
          for (const rec of mapped) {
            const kept = knownSerial.get(rec.id);
            rec.serialNo = kept || nextSerial++;
          }
        }
      }
      this.vehicles.set(mapped);
      if (res.summary) this.gateSummary.set(res.summary);
    } catch (err) {
      this.showMessage(
        this.entryExitService.errorMessage(err, 'Entry-exit records load failed. Please check the backend.'),
        'error',
      );
    }
  }

  private mapApiRecord(log: EntryExitApiRecord, index: number): ParkedVehicleItem {
    const entryTime = new Date(log.entryTime);
    const exitTime = log.exitTime ? new Date(log.exitTime) : undefined;
    const isMonthly = log.packageType === 'Monthly';
    return {
      id: log.id,
      serialNo: log.serialNo ?? index + 1,
      token: log.token,
      vehicleNumber: log.vehicleNumber,
      category: this.categoryFromVehicleType(log.vehicleType),
      subType: log.vehicleType,
      slotNumber: log.slotCode || 'Dynamic',
      floorName: log.floorName || undefined,
      zoneName: log.zoneName || undefined,
      entryTime,
      exitTime,
      durationText: exitTime ? this.durationText(entryTime, exitTime) : undefined,
      driverName: log.customerName || undefined,
      driverPhone: log.mobileNumber || undefined,
      isMemberPlan: isMonthly,
      planName: isMonthly ? 'Monthly Pass (Subscribed)' : 'Daily Pass',
      entryFeePaid: isMonthly ? 0 : Number(log.amount) || 0,
      entryPaymentMethod: isMonthly ? 'Free Plan' : 'Cash',
      status: log.status,
      amount: log.status === 'Exited' ? Number(log.amount) || 0 : undefined,
      paymentStatus: log.status === 'Exited' ? 'Paid' : undefined,
      gate: this.guardGate(),
      guardName: this.guardName(),
    };
  }

  private categoryFromVehicleType(vehicleType: string): VehicleCategory {
    const vt = (vehicleType || '').toLowerCase();
    if (vt === 'cycle' || vt === 'bicycle') return 'Cycle';
    if (vt === 'bike' || vt === 'motorcycle') return 'Bike';
    if (vt === 'car' || vt === 'private car') return 'Car';
    return 'Other';
  }

  private durationText(entry: Date, exit: Date): string {
    const totalMinutes = Math.max(0, Math.floor((exit.getTime() - entry.getTime()) / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours} hr ${minutes} min` : `${minutes} min`;
  }

  // Today means the Asia/Dhaka day, matching the backend card counts on any device timezone.
  private isToday(date: Date): boolean {
    return dhakaDateString(date) === dhakaDateString(new Date());
  }

  private handleRouteQueryParams(): void {
    this.route.queryParams.subscribe(params => {
      const f = params['filter']?.toLowerCase();
      if (f === 'in') {
        this.recordsFilter.set('In');
        this.scrollToRecords();
      } else if (f === 'out') {
        this.recordsFilter.set('Exited');
        this.scrollToRecords();
      } else if (f === 'parked') {
        this.recordsFilter.set('Parked');
        this.scrollToRecords();
      } else if (f === 'all') {
        this.recordsFilter.set('All');
      }
    });
  }

  scrollToRecords(): void {
    setTimeout(() => {
      const el = document.getElementById('records-section') || document.querySelector('.records-table-container');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 150);
  }

  refreshTokens(): void {
    // Every entry token is a single TN-6digit token, cycle included.
    let token = this.regService.generateUniqueToken();
    while (this.vehicles().some(v => v.token === token && v.status === 'Parked')) {
      token = this.regService.generateUniqueToken();
    }
    this.entryForm.cycleToken = token;
    this.entryForm.generalToken = this.regService.generateUniqueToken();
  }

  get activeCategoryConfig(): VehicleCategoryConfig {
    return this.categories.find(c => c.type === this.selectedCategory()) || this.categories[0];
  }

  getCategoryConfig(type: VehicleCategory): VehicleCategoryConfig {
    return this.categories.find(c => c.type === type) || this.categories[0];
  }

  getDisplayVehicleType(category: VehicleCategory | string, subType?: string): string {
    if (subType && subType.trim()) {
      return subType.trim();
    }
    if (category === 'Other') {
      return this.entryForm.subType || 'Bus';
    }
    return this.getCategoryConfig(category as VehicleCategory)?.name || category;
  }

  getMemberDisplayCategory(member: VehicleRegistration, fallbackConfig: VehicleCategoryConfig): string {
    if (member.vehicleType === 'Other' && member.otherTypeDetail?.trim()) {
      return member.otherTypeDetail.trim();
    }
    if (member.vehicleType && member.vehicleType !== 'Other') {
      return member.vehicleType;
    }
    return fallbackConfig.name;
  }

  quickMemberTokens = computed(() => {
    return this.regService.allRegistrations()
      .filter(r => r.registrationStatus === 'Active' || r.registrationStatus === 'Approved')
      .slice(0, 5);
  });

  parkedTokensForQuickExit = computed(() => {
    return this.vehicles()
      .filter(v => v.status === 'Parked')
      .slice(0, 6);
  });

  onVehicleInputChange(): void {
    this.cancelServerMemberSearch();
    const isCycle = !this.activeCategoryConfig.hasPlateNumber;
    const query = isCycle
      ? this.entryForm.cycleToken.trim().toUpperCase()
      : this.entryForm.vehicleNumber.trim().toUpperCase();

    if (!query) {
      this.foundMember.set(null);
      return;
    }

    const match = this.regService.allRegistrations().find(r =>
      (r.registrationStatus === 'Active' || r.registrationStatus === 'Approved') &&
      (r.vehicleNumber.trim().toUpperCase() === query || r.token.trim().toUpperCase() === query)
    );

    if (match) {
      this.foundMember.set(match);
      this.entryForm.generalToken = match.token;
      if (match.vehicleType === 'Cycle') {
        this.entryForm.cycleToken = match.token;
      }
      if (!this.entryForm.driverName) this.entryForm.driverName = match.customerName;
      if (!this.entryForm.driverPhone) this.entryForm.driverPhone = match.mobileNumber;
    } else {
      this.foundMember.set(null);
      // Beyond the loaded first 100, the DB search decides; exact token/plate only.
      this.scheduleServerMemberSearch(query, (serverMatch) => {
        this.foundMember.set(serverMatch);
        this.entryForm.generalToken = serverMatch.token;
        if (serverMatch.vehicleType === 'Cycle') this.entryForm.cycleToken = serverMatch.token;
        if (!this.entryForm.driverName) this.entryForm.driverName = serverMatch.customerName;
        if (!this.entryForm.driverPhone) this.entryForm.driverPhone = serverMatch.mobileNumber;
      });
    }
  }

  private memberSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private memberSearchSeq = 0;

  // A newer keystroke or a local match cancels any pending DB lookup, so it cannot overwrite the form.
  private cancelServerMemberSearch(): void {
    if (this.memberSearchTimer) clearTimeout(this.memberSearchTimer);
    this.memberSearchSeq++;
  }

  // Debounced DB lookup for an exact active token/plate the loaded list does not hold.
  private scheduleServerMemberSearch(query: string, onFound: (match: VehicleRegistration) => void): void {
    if (this.memberSearchTimer) clearTimeout(this.memberSearchTimer);
    const seq = ++this.memberSearchSeq;
    if (query.length < 3) return;
    this.memberSearchTimer = setTimeout(() => {
      void this.regService.searchActiveMembers(query)
        .then((rows) => {
          if (seq !== this.memberSearchSeq) return;
          const match = rows.find((r) =>
            (r.registrationStatus === 'Active' || r.registrationStatus === 'Approved') &&
            (r.token.trim().toUpperCase() === query || r.vehicleNumber.trim().toUpperCase() === query));
          if (match) onFound(match);
        })
        .catch(() => { /* Local not-found state already shows; the gate submit still checks the DB. */ });
    }, 300);
  }

  searchMemberByToken(tokenQuery?: string): void {
    this.cancelServerMemberSearch();
    const query = (tokenQuery !== undefined ? tokenQuery : this.memberSearchToken).trim().toUpperCase();
    if (!query) {
      this.memberSearchStatus = null;
      this.foundMember.set(null);
      return;
    }

    this.memberSearchToken = query;

    // Already parked means already checked in: show an error, never auto-exit the vehicle.
    const directlyParked = this.vehicles().find(v =>
      v.status === 'Parked' &&
      ((v.token && v.token.trim().toUpperCase() === query) ||
        (v.vehicleNumber && v.vehicleNumber.trim().toUpperCase() === query))
    );
    if (directlyParked) {
      this.foundMember.set(null);
      this.memberSearchStatus = {
        found: false,
        message: `⚠️ Vehicle "${directlyParked.vehicleNumber}" Already Checked In! (Currently parked in Slot ${directlyParked.slotNumber}). Please check out first, then check in again.`
      };
      return;
    }

    let match: any = this.regService.allRegistrations().find(r =>
      r.registrationStatus !== 'Expired' &&
      ((r.token && r.token.trim().toUpperCase() === query) ||
        (r.vehicleNumber && r.vehicleNumber.trim().toUpperCase() === query))
    );
    if (!match) {
      match = this.regService.allRegistrations().find(r =>
        (r.registrationStatus === 'Active' || r.registrationStatus === 'Approved') &&
        ((r.token && r.token.trim().toUpperCase() === query) ||
          (r.vehicleNumber && r.vehicleNumber.trim().toUpperCase() === query))
      );
    }

    if (!match) {
      const vMatch = this.vehicles().find(v =>
        (v.token && v.token.trim().toUpperCase() === query) ||
        (v.vehicleNumber && v.vehicleNumber.trim().toUpperCase() === query)
      );
      if (vMatch) {
        match = {
          id: vMatch.id,
          token: vMatch.token,
          customerName: vMatch.driverName || '',
          mobileNumber: vMatch.driverPhone || '',
          vehicleType: vMatch.category,
          vehicleNumber: vMatch.vehicleNumber,
          packageType: vMatch.planName || 'Monthly Pass',
          assignedSlot: vMatch.slotNumber,
          registrationStatus: 'Active',
          rfidCardNumber: 'RFID-' + vMatch.token,
        };
      }
    }

    if (!match) {
      // Beyond the loaded first 100, the DB search decides; exact token/plate only.
      this.scheduleServerMemberSearch(query, (serverMatch) => this.applyMemberMatch(serverMatch, query));
    }
    this.applyMemberMatch(match, query);
  }

  private applyMemberMatch(match: any, query: string): void {
    if (match && match.registrationStatus === 'Upcoming') {
      this.foundMember.set(null);
      this.memberSearchStatus = {
        found: false,
        message: `Pass for "${match.vehicleNumber}" has not started yet. Check in on or after the start date.`
      };
      return;
    }

    if (match) {
      const alreadyParked = this.vehicles().find(v =>
        v.status === 'Parked' &&
        ((v.token && v.token.trim().toUpperCase() === query) ||
          (match.token && v.token && v.token.trim().toUpperCase() === match.token.trim().toUpperCase()) ||
          (match.vehicleNumber && v.vehicleNumber && v.vehicleNumber.trim().toUpperCase() === match.vehicleNumber.trim().toUpperCase()))
      );
      if (alreadyParked) {
        this.foundMember.set(null);
        this.memberSearchStatus = {
          found: false,
          message: `⚠️ Vehicle "${alreadyParked.vehicleNumber}" Already Checked In! (Currently parked in Slot ${alreadyParked.slotNumber}). Please check out first, then check in again.`
        };
        return;
      }

      this.foundMember.set(match);

      let cat: VehicleCategory = 'Car';
      const vType = (match.vehicleType || '').toLowerCase();
      if (vType === 'cycle' || vType === 'bicycle') cat = 'Cycle';
      else if (vType === 'bike' || vType === 'motorcycle') cat = 'Bike';
      else if (vType === 'car' || vType === 'private car') cat = 'Car';
      else cat = 'Other';

      this.selectedCategory.set(cat);
      if (cat === 'Other') {
        this.entryForm.subType = match.otherTypeDetail?.trim() || (match.vehicleType !== 'Other' ? match.vehicleType : '') || 'Bus';
      }

      this.entryForm.vehicleNumber = match.vehicleNumber || '';
      if (cat === 'Cycle') {
        this.entryForm.cycleToken = match.token;
      }
      this.entryForm.generalToken = match.token;
      this.entryForm.driverName = match.customerName || '';
      this.entryForm.driverPhone = match.mobileNumber || '';

      const previewSlot = this.getNextAvailableSlot(cat);
      const slotMsg = previewSlot
        ? `Slot ${previewSlot}`
        : (match.assignedSlot ? `Slot ${match.assignedSlot}` : 'Designated Area');
      this.memberSearchStatus = {
        found: true,
        message: `🌟 Active Pass: ${match.customerName} (${match.vehicleNumber}) — Assigned: ${slotMsg} — Ready for Check-in (Fee: 0 BDT).`,
        member: match
      };
    } else {
      this.foundMember.set(null);
      this.memberSearchStatus = {
        found: false,
        message: `No active member registration found with token/plate "${query}".`
      };
    }
  }

  clearMemberTokenSearch(): void {
    this.memberSearchToken = '';
    this.memberSearchStatus = null;
    this.foundMember.set(null);
    this.entryForm.vehicleNumber = '';
    this.entryForm.driverName = '';
    this.entryForm.driverPhone = '';
    this.refreshTokens();
  }

  searchExitVehicleByToken(tokenQuery?: string): void {
    const query = (tokenQuery !== undefined ? tokenQuery : this.exitSearchToken).trim().toUpperCase();
    if (!query) {
      this.exitSearchStatus = null;
      this.selectedExitVehicle = null;
      return;
    }

    this.exitSearchToken = query;

    const match = this.vehicles().find(v =>
      v.status === 'Parked' &&
      (v.token.trim().toUpperCase() === query || v.vehicleNumber.trim().toUpperCase() === query)
    );

    if (match) {
      this.selectedCategory.set(match.category);
      this.selectVehicleForExit(match);
      this.exitSearchStatus = {
        found: true,
        message: `Vehicle found in Slot ${match.slotNumber}: ${match.vehicleNumber} (Token: ${match.token}) — Checkout details auto-filled!`,
        vehicle: match
      };
    } else {
      this.selectedExitVehicle = null;
      this.exitSearchStatus = {
        found: false,
        message: `No currently parked vehicle found with token or plate "${query}".`
      };
    }
  }

  clearExitTokenSearch(): void {
    this.exitSearchToken = '';
    this.exitSearchStatus = null;
    this.selectedExitVehicle = null;
  }

  effectiveToken = computed(() => {
    const member = this.foundMember();
    if (member) {
      return member.token;
    }
    return this.activeCategoryConfig.hasPlateNumber
      ? this.entryForm.generalToken
      : this.entryForm.cycleToken;
  });

  activeParkedCount = computed(() => this.gateSummary().currentlyParked);

  todayInCount = computed(() => this.gateSummary().todayIn);

  todayExitCount = computed(() => this.gateSummary().todayOut);

  filteredRecords = computed(() => {
    const filter = this.recordsFilter();
    const query = this.recordsSearchQuery().trim().toUpperCase();

    const matches = this.vehicles().filter(v => {
      // Today's In is every vehicle that entered today, parked or already exited.
      if (filter === 'In' && !this.isToday(new Date(v.entryTime))) return false;
      if (filter === 'Parked' && v.status !== 'Parked') return false;
      // Today's Out is every vehicle that exited today, whenever it entered.
      if (filter === 'Exited' && !(v.status === 'Exited' && v.exitTime && this.isToday(new Date(v.exitTime)))) return false;

      if (!query) return true;
      return (
        v.vehicleNumber.toUpperCase().includes(query) ||
        v.token.toUpperCase().includes(query) ||
        v.slotNumber.toUpperCase().includes(query) ||
        (v.driverName && v.driverName.toUpperCase().includes(query)) ||
        (v.planName && v.planName.toUpperCase().includes(query)) ||
        (v.serialNo && `#${v.serialNo}`.includes(query)) ||
        (v.serialNo && String(v.serialNo) === query)
      );
    });

    return matches.sort((a, b) => (a.serialNo || 0) - (b.serialNo || 0));
  });

  readonly Math = Math;

  currentPage = signal<number>(1);
  readonly pageSize = signal<number>(10);

  totalPages = computed(() => {
    const total = this.filteredRecords().length;
    return Math.max(1, Math.ceil(total / this.pageSize()));
  });

  pageNumbers = computed(() => {
    const pages: number[] = [];
    const count = this.totalPages();
    for (let i = 1; i <= count; i++) {
      pages.push(i);
    }
    return pages;
  });

  paginatedRecords = computed(() => {
    const records = this.filteredRecords();
    const page = this.currentPage();
    const size = this.pageSize();
    const start = (page - 1) * size;
    return records.slice(start, start + size);
  });

  setPage(page: number): void {
    if (page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
    }
  }

  nextPage(): void {
    if (this.currentPage() < this.totalPages()) {
      this.currentPage.update(p => p + 1);
    }
  }

  prevPage(): void {
    if (this.currentPage() > 1) {
      this.currentPage.update(p => p - 1);
    }
  }

  private searchTimer: ReturnType<typeof setTimeout> | null = null;

  onSearchChange(val: string): void {
    this.recordsSearchQuery.set(val);
    this.currentPage.set(1);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    // A #N search is the displayed SL, matched locally; the server log search has no serial field.
    if (/^#\d+$/.test(val.trim())) return;
    this.searchTimer = setTimeout(() => void this.loadFromBackend(val.trim() || undefined), 300);
  }

  setRecordsFilter(f: RecordsFilterType): void {
    this.recordsFilter.set(f);
    this.currentPage.set(1);
  }

  getCategoryTotalSlots(category: VehicleCategory): number {
    const custom = this.slotService.configs().find(
      c => c.type.toLowerCase() === category.toLowerCase() || c.id === category.toLowerCase()
    );
    if (custom && custom.totalSlots) return custom.totalSlots;
    const def = this.categories.find(c => c.type === category);
    return def ? def.totalSlots : 50;
  }

  resolveNextSlot(category: VehicleCategory, subType?: string, isMonthly = false) {
    const member = this.foundMember();
    const vehicleTypeForLookup =
      category === 'Other'
        ? (subType || member?.otherTypeDetail || this.entryForm.subType || 'Bus')
        : category;
    return this.slotService.findFirstFreeSlotForVehicle(vehicleTypeForLookup, isMonthly || !!member);
  }

  getNextAvailableSlot(category: VehicleCategory): string | null {
    const resolved = this.resolveNextSlot(category, this.entryForm.subType, !!this.foundMember());
    this.lastResolvedSlotInfo = resolved;
    return resolved ? resolved.slotCode : null;
  }

  getCategorySlotStats(category: VehicleCategory) {
    const totalSlots = this.getCategoryTotalSlots(category);
    const filledCount = this.vehicles().filter(
      v => v.category === category && v.status === 'Parked'
    ).length;
    const emptyCount = Math.max(0, totalSlots - filledCount);
    const fillPercent = totalSlots > 0 ? Math.min(100, Math.round((filledCount / totalSlots) * 100)) : 0;
    const hasFreeSlot = !!this.resolveNextSlot(category, this.entryForm.subType, !!this.foundMember());

    return {
      total: totalSlots,
      filled: filledCount,
      empty: emptyCount,
      percent: fillPercent,
      isFull: !hasFreeSlot,
    };
  }

  resolvedNextSlot = computed(() => {
    return this.resolveNextSlot(this.selectedCategory(), this.entryForm.subType, !!this.foundMember());
  });

  activeSlotStats = computed(() => {
    return this.getCategorySlotStats(this.selectedCategory());
  });

  nextSlotCode = computed(() => {
    return this.resolvedNextSlot()?.slotCode || 'FULL';
  });

  nextSlotLocation = computed(() => {
    const info = this.resolvedNextSlot();
    return {
      floorName: info?.floorName || this.slotService.getFloorName(this.slotService.selectedFloorId()) || '—',
      zoneName: info?.zoneName || 'No Matching Zone',
      slotCode: info?.slotCode || 'FULL',
    };
  });

  tableCategoryData = computed(() => {
    return this.categories.map(cat => {
      const stats = this.getCategorySlotStats(cat.type);
      return {
        config: cat,
        stats,
      };
    });
  });

  activeCategorySlotsGrid = computed<SlotGridItem[]>(() => {
    const config = this.activeCategoryConfig;
    const totalSlots = this.getCategoryTotalSlots(config.type);
    const parkedMap = new Map<string, ParkedVehicleItem>();

    this.vehicles()
      .filter(v => v.category === config.type && v.status === 'Parked')
      .forEach(v => parkedMap.set(v.slotNumber.toUpperCase(), v));

    const grid: SlotGridItem[] = [];
    for (let i = 1; i <= totalSlots; i++) {
      const slotCode = `${config.slotPrefix}-${String(i).padStart(2, '0')}`;
      const isOccupied = parkedMap.has(slotCode.toUpperCase());
      grid.push({
        slotCode,
        isOccupied,
        vehicleItem: parkedMap.get(slotCode.toUpperCase()),
      });
    }
    return grid;
  });

  goToPage(page: 'main' | 'checkin' | 'exit'): void {
    this.activeView.set(page);
    this.actionMessage = null;
    if (page === 'checkin') {
      this.currentMode.set('entry');
      this.refreshTokens();
      this.foundMember.set(null);
      this.memberSearchToken = '';
      this.memberSearchStatus = null;
    } else if (page === 'exit') {
      this.currentMode.set('exit');
      this.exitSearchToken = '';
      this.exitSearchStatus = null;
      this.selectedExitVehicle = null;
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  backToMain(): void {
    this.activeView.set('main');
    this.actionMessage = null;
    this.foundMember.set(null);
    this.memberSearchToken = '';
    this.memberSearchStatus = null;
    this.exitSearchToken = '';
    this.exitSearchStatus = null;
    this.selectedExitVehicle = null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  clearSearch(): void {
    this.recordsSearchQuery.set('');
    this.currentPage.set(1);
    void this.loadFromBackend();
  }

  setMode(mode: EntryExitMode): void {
    this.currentMode.set(mode);
    this.goToPage(mode === 'entry' ? 'checkin' : 'exit');
  }

  toggleForm(): void {
    this.isFormOpen.update(v => !v);
  }

  setVehicleCategory(category: VehicleCategory): void {
    this.selectedCategory.set(category);
    this.actionMessage = null;
    this.refreshTokens();
    this.foundMember.set(null);
  }

  async processEntry(): Promise<void> {
    const cat = this.selectedCategory();
    const config = this.activeCategoryConfig;
    const member = this.foundMember();

    // Check-in is by registered token or plate; a new vehicle registers first and enters there.
    const identifier = (
      member?.token ||
      this.memberSearchToken.trim() ||
      this.entryForm.vehicleNumber.trim() ||
      (!config.hasPlateNumber ? this.entryForm.cycleToken.trim() : '')
    ).toUpperCase();
    if (!identifier) {
      this.showMessage('Enter a token or vehicle plate number to check in.', 'error');
      return;
    }

    const alreadyParked = this.vehicles().find(
      v => v.status === 'Parked' &&
        (v.token.trim().toUpperCase() === identifier ||
          v.vehicleNumber.trim().toUpperCase() === identifier ||
          (member && v.token.trim().toUpperCase() === member.token.trim().toUpperCase()) ||
          (member && v.vehicleNumber.trim().toUpperCase() === member.vehicleNumber.trim().toUpperCase()))
    );
    if (alreadyParked) {
      // Already inside is an error here and in the backend; it never auto-exits.
      this.showMessage(`⚠️ Vehicle "${alreadyParked.vehicleNumber}" Already Checked In! (Currently parked in Slot ${alreadyParked.slotNumber}). Please check out first, then check in again.`, 'error');
      return;
    }

    // Slot always comes from a zone where this vehicle is selected; an old assigned slot never bypasses that.
    const resolved = this.resolveNextSlot(cat, this.entryForm.subType, !!member);
    this.lastResolvedSlotInfo = resolved;
    const allocatedSlot = resolved?.slotCode || undefined;
    if (!allocatedSlot) {
      const displayType = this.getDisplayVehicleType(cat, this.entryForm.subType);
      const lookupType = cat === 'Other' ? (this.entryForm.subType || 'Bus') : cat;
      const anySelected = this.slotService.zones().some(
        (z) => this.slotService.zoneAllowsVehicle(z, lookupType),
      );
      this.showMessage(
        anySelected
          ? `Parking is FULL for ${displayType}. Check-in will be available when a slot opens in the selected zone.`
          : `${displayType} is not selected in any zone, so check-in is not available. In Zone Settings, select ${displayType} in the zone where you want to keep it.`,
        'error',
      );
      return;
    }

    let record;
    if (this.isProcessingEntry()) return;
    this.isProcessingEntry.set(true);
    try {
      const res = await this.entryExitService.process({
        action: 'check-in',
        token: identifier,
        slotId: allocatedSlot,
        zoneId: resolved?.zoneId,
        floorName: resolved?.floorName,
        zoneName: resolved?.zoneName,
      });
      record = res.record;
    } catch (err) {
      this.showMessage(
        this.entryExitService.errorMessage(err, 'Check-in failed. Please try again.'),
        'error',
      );
      await this.loadFromBackend();
      return;
    } finally {
      this.isProcessingEntry.set(false);
    }

    const newVehicle = this.mapApiRecord(record, 0);
    // The slip shows the next serial until the reload below replaces the list with server serials.
    if (record.serialNo == null) {
      newVehicle.serialNo = Math.max(0, ...this.vehicles().map((v) => v.serialNo || 0)) + 1;
    }
    try {
      newVehicle.qrCodeUrl = await QRCode.toDataURL(JSON.stringify({
        token: newVehicle.token,
        vehicleNumber: newVehicle.vehicleNumber,
        slotNumber: newVehicle.slotNumber,
        entryTime: newVehicle.entryTime.toISOString(),
      }), { width: 180, margin: 1 });
    } catch {
      newVehicle.qrCodeUrl = '';
    }

    if (resolved) {
      this.slotService.parkVehicleInZone({
        zoneId: resolved.zoneId,
        vehicleNumber: newVehicle.vehicleNumber,
        vehicleType: cat === 'Other' ? (this.entryForm.subType || 'Bus') : cat,
        token: newVehicle.token,
        driverName: newVehicle.driverName,
        customerName: member?.customerName || newVehicle.driverName,
        isMonthly: newVehicle.isMemberPlan,
        targetStartUnit: resolved.startUnit,
      });
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('smart_parking_vehicles_updated'));
    }

    await this.loadFromBackend();
    this.lastEntrySlip = newVehicle;
    this.showEntryModal = true;
    this.showMessage(
      `✅ Check-In Confirmed! ${newVehicle.vehicleNumber} (Token: ${newVehicle.token}) Slot ${newVehicle.slotNumber}.`,
      'success',
    );
    this.entryForm.vehicleNumber = '';
    this.entryForm.driverName = '';
    this.entryForm.driverPhone = '';
    this.foundMember.set(null);
    this.memberSearchToken = '';
    this.memberSearchStatus = null;
    this.refreshTokens();
    this.activeView.set('main');
  }

  parkedVehiclesForExit = computed(() => {
    const cat = this.selectedCategory();
    const query = this.exitSearchQuery.trim().toUpperCase();

    return this.vehicles().filter(v => {
      if (v.status !== 'Parked') return false;
      if (v.category !== cat) return false;
      if (!query) return true;
      return (
        v.vehicleNumber.toUpperCase().includes(query) ||
        v.token.toUpperCase().includes(query) ||
        v.slotNumber.toUpperCase().includes(query)
      );
    });
  });

  selectVehicleForExit(v: ParkedVehicleItem): void {
    this.selectedExitVehicle = v;
    this.exitPaymentMethod = 'Cash';
  }

  calculateBill(v: ParkedVehicleItem) {
    const now = new Date();
    const entry = new Date(v.entryTime);
    const exitT = v.exitTime ? new Date(v.exitTime) : now;
    const diffMs = Math.max(0, exitT.getTime() - entry.getTime());
    const totalMinutes = Math.floor(diffMs / 60000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;

    const durationText = hours > 0 ? `${hours} hr ${minutes} min` : `${minutes} min`;

    return {
      durationText,
      totalMinutes,
      totalAmount: 0,
      entryFormatted: dhakaTimeString(entry),
      exitFormatted: dhakaTimeString(exitT),
    };
  }

  // In-flight flags disable the buttons, so a double click cannot submit twice.
  isProcessingEntry = signal<boolean>(false);
  isProcessingExit = signal<boolean>(false);

  async processExit(): Promise<void> {
    if (this.isProcessingExit()) return;
    const v = this.selectedExitVehicle;
    if (!v) return;

    this.isProcessingExit.set(true);
    let record;
    try {
      const res = await this.entryExitService.process({
        action: 'check-out',
        token: v.token,
        paymentMethod: this.exitPaymentMethod,
      });
      record = res.record;
      this.lastReceiptAmount = res.receiptAmount;
    } catch (err) {
      // Not checked in (or already out) is an error; nothing changes locally.
      this.showMessage(
        this.entryExitService.errorMessage(err, 'Check-out failed. Please try again.'),
        'error',
      );
      await this.loadFromBackend();
      return;
    } finally {
      this.isProcessingExit.set(false);
    }

    const exitedVehicle = this.mapApiRecord(record, 0);
    const bill = this.calculateBill(exitedVehicle);
    // Receipt amount is always the backend package amount.
    bill.totalAmount = this.lastReceiptAmount ?? 0;
    this.lastReceiptAmount = undefined;
    void this.slotService.releaseZoneAllocationByTokenOrPlate(v.token || v.vehicleNumber).catch(() => { /* release already toasted the failure */ });
    try {
      const alloc = this.slotService.zoneAllocations().find(a =>
        (a.vehicleNumber && v.vehicleNumber && a.vehicleNumber.trim().toUpperCase() === v.vehicleNumber.trim().toUpperCase()) ||
        (a.token && v.token && a.token.trim().toUpperCase() === v.token.trim().toUpperCase())
      );
      if (alloc) {
        void this.slotService.exitZoneAllocation(alloc.id).catch(() => { /* exit already toasted the failure */ });
      }
    } catch { /* allocation lookup is best-effort; backend exit already succeeded */ }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('smart_parking_vehicles_updated'));
    }

    await this.loadFromBackend();
    this.lastExitReceipt = { vehicle: exitedVehicle, bill };
    this.showExitModal = true;
    this.selectedExitVehicle = null;
    this.exitSearchQuery = '';
    this.exitSearchToken = '';
    this.exitSearchStatus = null;
    this.activeView.set('main');
    this.showMessage(`🎉 Exit completed! Slot ${exitedVehicle.slotNumber} has been released.`, 'success');
  }

  openRecordDetails(item: ParkedVehicleItem): void {
    if (item.status === 'Parked') {
      this.lastEntrySlip = item;
      this.showEntryModal = true;
    } else {
      const bill = this.calculateBill(item);
      // Saved record amount comes from the backend; no frontend recalculation.
      bill.totalAmount = item.amount ?? 0;
      this.lastExitReceipt = { vehicle: item, bill };
      this.showExitModal = true;
    }
  }

  initiateExitFromTable(item: ParkedVehicleItem): void {
    this.goToPage('exit');
    this.searchExitVehicleByToken(item.token);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // Zone name comes from the loaded zones; an unknown slot shows a dash, never a guessed Zone A.
  getZoneFromSlot(slot?: string): string {
    const prefix = slot?.split('-')[0]?.trim().toUpperCase();
    if (prefix && /^[A-Z]{1,3}$/.test(prefix)) {
      const matched = this.slotService.zones().find(z => z.code.toUpperCase() === prefix);
      return matched ? matched.name : `Zone ${prefix}`;
    }
    return '—';
  }

  printEntrySlip(): void {
    if (!this.lastEntrySlip) return;
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [80, 130],
    });

    const slip = this.lastEntrySlip;
    const zoneName = slip.zoneName || this.getZoneFromSlot(slip.slotNumber);
    const displayCat = slip.category === 'Other' && slip.subType ? slip.subType : slip.category;
    doc.addImage(SMART_PARKING_LOGO, 'PNG', 26, 3, 28, 10);

    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.text('GATE ENTRY TOKEN SLIP', 40, 16.5, { align: 'center' });
    doc.line(5, 19, 75, 19);

    doc.setFontSize(9);
    doc.text(`Zone & Slot: ${zoneName} - ${slip.slotNumber}`, 8, 25);
    doc.text(`Category: ${displayCat}`, 8, 32);
    doc.text(`Vehicle / ID: ${slip.vehicleNumber}`, 8, 39);
    doc.text(`Token: ${slip.token}`, 8, 46);
    doc.text(`Type: ${slip.isMemberPlan ? 'Active Member Pass' : 'One-Time Visitor'}`, 8, 53);
    doc.text(`Fee: ${slip.isMemberPlan ? 'BDT 0 (Pre-Paid Plan)' : 'BDT ' + slip.entryFeePaid + ' (Paid)'}`, 8, 60);
    doc.text(`Entry Time: ${dhakaTimeString(new Date(slip.entryTime))}`, 8, 67);

    if (slip.qrCodeUrl) {
      doc.addImage(slip.qrCodeUrl, 'PNG', 25, 72, 30, 30);
    }

    doc.setFontSize(7);
    doc.text('Keep this token slip safe until checkout', 40, 115, { align: 'center' });
    doc.save(`Token_${slip.token}.pdf`);
  }

  printExitReceipt(): void {
    if (!this.lastExitReceipt) return;
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [80, 125],
    });

    const { vehicle, bill } = this.lastExitReceipt;
    const zoneName = vehicle.zoneName || this.getZoneFromSlot(vehicle.slotNumber);
    doc.addImage(SMART_PARKING_LOGO, 'PNG', 26, 3, 28, 10);

    doc.setFontSize(8);
    doc.setFont('helvetica', 'normal');
    doc.text('EXIT SETTLEMENT RECEIPT', 40, 16.5, { align: 'center' });
    doc.line(5, 19, 75, 19);

    doc.setFontSize(9);
    doc.text(`Zone & Released Slot: ${zoneName} - ${vehicle.slotNumber}`, 8, 25);
    doc.text(`Vehicle / ID: ${vehicle.vehicleNumber}`, 8, 32);
    doc.text(`Token: ${vehicle.token}`, 8, 39);
    doc.text(`Pass Type: ${vehicle.isMemberPlan ? 'Active Member Pass' : 'One-Time Visitor'}`, 8, 46);
    if (!vehicle.isMemberPlan) {
      doc.text(`Duration: ${bill.durationText || vehicle.durationText}`, 8, 53);
      doc.text(`Amount: BDT ${bill.totalAmount}`, 8, 60);
    } else {
      doc.text(`Payment: Paid (Pass)`, 8, 53);
    }

    doc.line(5, 65, 75, 65);
    doc.setFontSize(10);
    doc.setFont('helvetica', 'bold');
    doc.text(`STATUS: SETTLED & RELEASED`, 8, 73);

    doc.setFontSize(7);
    doc.setFont('helvetica', 'normal');
    doc.text(`Exit Time: ${bill.exitFormatted}`, 8, 82);
    doc.text('Thank you for choosing Smart Parking!', 40, 105, { align: 'center' });

    doc.save(`Receipt_${vehicle.token}.pdf`);
  }

  private showMessage(text: string, type: 'success' | 'error' | 'info'): void {
    this.actionMessage = { text, type };
    setTimeout(() => {
      if (this.actionMessage?.text === text) {
        this.actionMessage = null;
      }
    }, 5000);
  }
}
