import { Component, computed, inject, signal, OnDestroy, OnInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RoleService } from '../../core/services/role.service';
import {
  EntryExitService,
  dhakaDateString,
  msUntilNextDhakaMidnight,
  type EntryExitListFilter,
} from '../../core/services/entry-exit.service';

export interface DailyRecordItem {
  id: string;
  serialNo: number;
  vehicleNumber: string;
  vehicleType: string;
  memberName: string;
  phone: string;
  slot: string;
  floorName?: string;
  zoneName?: string;
  token: string;
  date: string;
  month: string;
  time: string;
  amount: number;
  packageType: 'Daily Pass' | 'Monthly Pass';
  status: 'Parked' | 'Exited';
  exitDate?: string;
  exitTime?: string;
}

@Component({
  selector: 'app-records',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './records.component.html',
  styleUrl: './records.component.scss',
})
export class RecordsComponent implements OnInit, OnDestroy {
  private roleService = inject(RoleService);
  private entryExitService = inject(EntryExitService);
  currentUser = this.roleService.currentUser;

  // Today is the Asia/Dhaka day and rolls over at midnight; older rows stay in All Records.
  private todayDate = signal(dhakaDateString(new Date()));
  get TODAY_DATE(): string {
    return this.todayDate();
  }

  private static dateString(date: Date): string {
    return dhakaDateString(date);
  }

  searchVehicle = signal<string>('');
  // Default view is Today (Asia/Dhaka); clearing the dates is the explicit All Records view.
  startDate = signal<string>(dhakaDateString(new Date()));
  endDate = signal<string>(dhakaDateString(new Date()));
  selectedVehicleType = signal<string>('all');
  selectedPackageType = signal<string>('all');
  selectedStatus = signal<string>('all');

  // Ten records per page; every filter auto-applies from page 1.
  readonly PAGE_SIZE = 10;
  currentPage = signal<number>(1);

  readonly vehicleTypesList = [
    { type: 'all', label: 'All Vehicles ', icon: 'commute' },
    { type: 'Car', label: 'Car', icon: 'directions_car' },
    { type: 'Bike', label: 'Bike ', icon: 'two_wheeler' },
    { type: 'Bus', label: 'Bus', icon: 'directions_bus' },
    { type: 'Cycle', label: 'Cycle', icon: 'pedal_bike' },
    { type: 'Truck', label: 'Truck', icon: 'local_shipping' },
    { type: 'Pickup', label: 'Pickup', icon: 'airport_shuttle' },
    { type: 'Microbus', label: 'Microbus', icon: 'directions_car_filled' },
    { type: 'CNG', label: 'CNG', icon: 'electric_rickshaw' },
    { type: 'Ambulance', label: 'Ambulance', icon: 'medical_services' },
    { type: 'Van', label: 'Van', icon: 'rv_hookup' },
  ];

  readonly packageTypesList = [
    { type: 'all', label: 'All Packages' },
    { type: 'Daily Pass', label: 'Daily Package' },
    { type: 'Monthly Pass', label: 'Monthly Package ' },
  ];

  readonly statusTypesList = [
    { type: 'all', label: 'All Status' },
    { type: 'Parked', label: 'Parked' },
    { type: 'Exited', label: 'Exited' },
  ];

  // Every row, count and KPI comes from the database API; filters run server-side.
  readonly pageRecords = signal<DailyRecordItem[]>([]);
  private printList = signal<DailyRecordItem[]>([]);
  readonly totalRecords = signal<number>(0);
  private filteredCollection = signal<number>(0);
  private summary = signal({
    todayRecords: 0,
    todayDaily: 0,
    todayMonthly: 0,
    todayCollection: 0,
  });
  readonly loading = signal<boolean>(false);
  loadError = signal<string>('');
  private requestSeq = 0;
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private midnightTimer: ReturnType<typeof setTimeout> | null = null;

  // Serial is the row position in the displayed (filtered) list, so it always starts at 1.
  private mapLogs(logs: Awaited<ReturnType<EntryExitService['list']>>['logs'], offset: number): DailyRecordItem[] {
    return logs.map((log, index) => {
      const pageSerial = offset + index + 1;
      const entry = new Date(log.entryTime);
      const exit = log.exitTime ? new Date(log.exitTime) : null;
      const date = RecordsComponent.dateString(entry);
      return {
        id: log.id,
        serialNo: pageSerial,
        vehicleNumber: log.vehicleNumber,
        vehicleType: log.vehicleType,
        memberName: log.customerName || 'Guest',
        phone: log.mobileNumber || '',
        slot: log.slotCode || 'Dynamic',
        floorName: log.floorName || undefined,
        zoneName: log.zoneName || undefined,
        token: log.token,
        date,
        month: date.slice(0, 7),
        time: entry.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' }),
        amount: Number(log.amount) || 0,
        packageType: log.packageType === 'Monthly' ? 'Monthly Pass' : 'Daily Pass',
        status: log.status,
        exitDate: exit ? RecordsComponent.dateString(exit) : undefined,
        exitTime: exit ? exit.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Dhaka' }) : undefined,
      } as DailyRecordItem;
    });
  }

  async ngOnInit(): Promise<void> {
    await this.loadRecords(1);
    this.scheduleMidnightReload();
  }

  ngOnDestroy(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    if (this.searchTimer) clearTimeout(this.searchTimer);
  }

  // At Dhaka midnight the today cards reset and records reload; parked rows remain in All Records.
  private scheduleMidnightReload(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    this.midnightTimer = setTimeout(() => {
      const wasTodayView = this.isTodayView();
      this.todayDate.set(dhakaDateString(new Date()));
      if (wasTodayView) { this.startDate.set(this.TODAY_DATE); this.endDate.set(this.TODAY_DATE); }
      void this.loadRecords(wasTodayView ? 1 : this.currentPage());
      this.scheduleMidnightReload();
    }, msUntilNextDhakaMidnight());
  }

  private currentFilter(): EntryExitListFilter {
    const pkg = this.selectedPackageType();
    const status = this.selectedStatus();
    return {
      search: this.searchVehicle().trim() || undefined,
      vehicleType: this.selectedVehicleType() === 'all' ? undefined : this.selectedVehicleType(),
      packageType: pkg === 'Daily Pass' ? 'Daily' : pkg === 'Monthly Pass' ? 'Monthly' : undefined,
      status: status === 'Parked' || status === 'Exited' ? status : undefined,
      startDate: this.startDate() || undefined,
      endDate: this.endDate() || undefined,
    };
  }

  private async loadRecords(page: number): Promise<void> {
    const seq = ++this.requestSeq;
    this.loading.set(true);
    try {
      const offset = (page - 1) * this.PAGE_SIZE;
      const res = await this.entryExitService.list(this.PAGE_SIZE, offset, this.currentFilter());
      if (seq !== this.requestSeq) return;
      this.currentPage.set(page);
      this.pageRecords.set(this.mapLogs(res.logs || res.records || [], offset));
      this.totalRecords.set(typeof res.total === 'number' ? res.total : this.pageRecords().length);
      this.filteredCollection.set(Number(res.filteredCollection) || 0);
      this.summary.set({
        todayRecords: Number(res.summary?.todayRecords) || 0,
        todayDaily: Number(res.summary?.todayDaily) || 0,
        todayMonthly: Number(res.summary?.todayMonthly) || 0,
        todayCollection: Number(res.summary?.todayCollection) || 0,
      });
      this.loadError.set('');
    } catch (err) {
      if (seq !== this.requestSeq) return;
      this.loadError.set(this.entryExitService.errorMessage(err, 'Records load failed. Please check the backend.'));
    } finally {
      if (seq === this.requestSeq) this.loading.set(false);
    }
  }

  // Any filter change goes back to page 1 and asks the database again.
  private reloadFromFirstPage(): void {
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = null;
    void this.loadRecords(1);
  }

  todayRecordsCount = computed(() => this.summary().todayRecords);
  todayDailyCount = computed(() => this.summary().todayDaily);
  todayMonthlyCount = computed(() => this.summary().todayMonthly);
  todayCollectionFormatted = computed(
    () => `৳${this.summary().todayCollection.toLocaleString()}`,
  );

  isFilterActive = computed(
    () =>
      !!this.searchVehicle().trim() ||
      this.startDate() !== this.TODAY_DATE ||
      this.endDate() !== this.TODAY_DATE ||
      this.selectedVehicleType() !== 'all' ||
      this.selectedPackageType() !== 'all' ||
      this.selectedStatus() !== 'all',
  );

  isTodayView = computed(
    () =>
      this.startDate() === this.TODAY_DATE &&
      this.endDate() === this.TODAY_DATE &&
      !this.searchVehicle().trim() &&
      this.selectedVehicleType() === 'all' &&
      this.selectedStatus() === 'all',
  );

  // Print uses the full filtered set fetched on demand; the table shows one DB page.
  filteredRecords = computed(() =>
    this.printList().length ? this.printList() : this.pageRecords(),
  );

  displayTotal = computed(() => this.totalRecords());

  totalPages = computed(() => Math.max(1, Math.ceil(this.displayTotal() / this.PAGE_SIZE)));

  pageNumbers = computed(() => {
    const total = this.totalPages();
    const current = Math.min(this.currentPage(), total);
    const start = Math.max(1, Math.min(current - 3, total - 6));
    return Array.from({ length: Math.min(7, total) }, (_, i) => start + i);
  });

  pagedRecords = computed(() => this.pageRecords());

  pagedStartRecord = computed(() =>
    this.displayTotal() === 0 ? 0 : (this.currentPage() - 1) * this.PAGE_SIZE + 1,
  );

  pagedEndRecord = computed(() =>
    Math.min(this.currentPage() * this.PAGE_SIZE, this.displayTotal()),
  );

  filteredCollectionFormatted = computed(
    () => `৳${this.filteredCollection().toLocaleString()}`,
  );

  currentPrintDate = computed(() =>
    new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka' }),
  );

  // Print fetches every filtered row from the DB first, then opens the print view.
  async printRecords(): Promise<void> {
    try {
      // Print fetches every filtered page, not just the first 5000 rows.
      const all: DailyRecordItem[] = [];
      let total = Number.POSITIVE_INFINITY;
      while (all.length < total) {
        const res = await this.entryExitService.list(5000, all.length, this.currentFilter());
        const logs = res.logs || res.records || [];
        if (!logs.length) break;
        all.push(...this.mapLogs(logs, all.length));
        total = typeof res.total === 'number' ? res.total : all.length;
        this.filteredCollection.set(Number(res.filteredCollection) || 0);
      }
      this.printList.set(all);
    } catch (err) {
      this.loadError.set(
        this.entryExitService.errorMessage(err, 'Print data load failed — printing the records on this page.'),
      );
      this.printList.set(this.pageRecords());
    }
    setTimeout(() => window.print(), 50);
  }

  async goToPage(page: number): Promise<void> {
    if (page < 1 || page > this.totalPages() || page === this.currentPage()) return;
    await this.loadRecords(page);
  }

  onSearchChange(value: string): void {
    this.searchVehicle.set(value);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.reloadFromFirstPage(), 300);
  }

  clearSearch(): void {
    this.searchVehicle.set('');
    this.reloadFromFirstPage();
  }

  onVehicleTypeChange(value: string): void {
    this.selectedVehicleType.set(value);
    this.reloadFromFirstPage();
  }

  onPackageTypeChange(value: string): void {
    this.selectedPackageType.set(value);
    this.reloadFromFirstPage();
  }

  onStatusChange(value: string): void {
    this.selectedStatus.set(value);
    this.reloadFromFirstPage();
  }

  clickTodayRecords(): void {
    this.searchVehicle.set('');
    this.selectedVehicleType.set('all');
    this.selectedPackageType.set('all');
    this.selectedStatus.set('all');
    this.startDate.set(this.TODAY_DATE);
    this.endDate.set(this.TODAY_DATE);
    this.reloadFromFirstPage();
  }

  clickTodayDaily(): void {
    this.searchVehicle.set('');
    this.selectedVehicleType.set('all');
    this.selectedStatus.set('all');
    this.startDate.set(this.TODAY_DATE);
    this.endDate.set(this.TODAY_DATE);
    this.selectedPackageType.set('Daily Pass');
    this.reloadFromFirstPage();
  }

  clickTodayMonthly(): void {
    this.searchVehicle.set('');
    this.selectedVehicleType.set('all');
    this.selectedStatus.set('all');
    this.startDate.set(this.TODAY_DATE);
    this.endDate.set(this.TODAY_DATE);
    this.selectedPackageType.set('Monthly Pass');
    this.reloadFromFirstPage();
  }

  clickTodayCollection(): void {
    this.clickTodayRecords();
  }

  // Date select/change auto-applies at once (no button); only a complete real date or a clear counts.
  private static isRealDate(val: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
    const [y, m, d] = val.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }

  private applyDateRange(start: string, end: string): void {
    // A reversed range means the same Dhaka days, so swap instead of showing zero records.
    if (start && end && start > end) [start, end] = [end, start];
    if (start === this.startDate() && end === this.endDate()) return;
    this.startDate.set(start);
    this.endDate.set(end);
    this.reloadFromFirstPage();
  }

  onStartDateChange(val: string): void {
    if (val && !RecordsComponent.isRealDate(val)) return;
    this.applyDateRange(val, this.endDate());
  }

  onEndDateChange(val: string): void {
    if (val && !RecordsComponent.isRealDate(val)) return;
    this.applyDateRange(this.startDate(), val);
  }

  // Typing fires input with an empty value until the date is complete; apply only the finished date.
  onStartDateInput(val: string): void {
    if (RecordsComponent.isRealDate(val) && val !== this.startDate()) this.onStartDateChange(val);
  }

  onEndDateInput(val: string): void {
    if (RecordsComponent.isRealDate(val) && val !== this.endDate()) this.onEndDateChange(val);
  }

  clearDateFilter(): void {
    this.startDate.set('');
    this.endDate.set('');
    this.reloadFromFirstPage();
  }

  resetFilters(): void {
    this.searchVehicle.set('');
    this.startDate.set(this.TODAY_DATE);
    this.endDate.set(this.TODAY_DATE);
    this.selectedVehicleType.set('all');
    this.selectedPackageType.set('all');
    this.selectedStatus.set('all');
    this.reloadFromFirstPage();
  }

  getFloorFromSlot(slot?: string, explicitFloor?: string): string {
    return explicitFloor?.trim() || '—';
  }

  // Real zone name from the DB log; the slot prefix is only a fallback, never a guessed Zone A.
  getZoneFromSlot(slot?: string, zoneName?: string): string {
    if (zoneName?.trim()) return zoneName.trim();
    const prefix = slot?.split('-')[0]?.trim().toUpperCase();
    return prefix && /^[A-Z]{1,3}$/.test(prefix) ? `Zone ${prefix}` : '—';
  }

  getVehicleIcon(type: string): string {
    switch (type) {
      case 'Bike':
        return 'two_wheeler';
      case 'Bus':
        return 'directions_bus';
      case 'Cycle':
        return 'pedal_bike';
      case 'Truck':
        return 'local_shipping';
      case 'Pickup':
        return 'airport_shuttle';
      case 'Microbus':
        return 'directions_car_filled';
      case 'CNG':
        return 'electric_rickshaw';
      case 'Ambulance':
        return 'medical_services';
      case 'Van':
        return 'rv_hookup';
      default:
        return 'directions_car';
    }
  }
}
