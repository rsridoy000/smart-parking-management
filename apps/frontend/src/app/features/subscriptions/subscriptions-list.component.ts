import { Component, OnInit, effect, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { RegistrationService } from '../../core/services/registration.service';
import { RoleService } from '../../core/services/role.service';
import { VehicleRegistration } from '../../shared/models/registration.model';
import { NzTableModule } from 'ng-zorro-antd/table';
import { NzTagModule } from 'ng-zorro-antd/tag';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzSelectModule } from 'ng-zorro-antd/select';
import { NzMessageService } from 'ng-zorro-antd/message';
import { NzBadgeModule } from 'ng-zorro-antd/badge';
import { NzModalModule } from 'ng-zorro-antd/modal';

@Component({
  selector: 'app-subscriptions-list',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    NzTableModule,
    NzTagModule,
    NzButtonModule,
    NzInputModule,
    NzSelectModule,
    NzBadgeModule,
    NzModalModule,
    RouterLink
  ],
  templateUrl: './subscriptions-list.component.html',
  styleUrl: './subscriptions-list.component.scss'
})
export class SubscriptionsListComponent implements OnInit {
  private regService = inject(RegistrationService);
  private message = inject(NzMessageService);
  private router = inject(Router);
  private roleService = inject(RoleService);

  // Code-based: every role renews an expired pass, guard included.
  canRenew = computed(() => {
    return this.roleService.hasPermission('subscriptions.renew');
  });

  // Active Action column is manage-only (super-admin, owner, manager); guard sees no active action.
  showActiveAction = computed(() => {
    return this.roleService.hasPermission('subscriptions.manage');
  });

  // Subscriptions Exit is manage-only too, so an expired row shows guard Renew only, others Renew + Exit.
  canExit = computed(() => {
    return this.roleService.hasPermission('entry-exit.process')
      && this.roleService.hasPermission('subscriptions.manage');
  });

  // KPI counts come from backend filtered totals, so they stay right past the first 100 loaded rows.
  private kpiTotals = signal<{ active: number; monthly: number; daily: number; expired: number } | null>(null);

  private async loadKpiTotals(): Promise<void> {
    try {
      const [active, monthly, daily, expired] = await Promise.all([
        this.regService.fetchFilteredPage({ status: 'Active' }, 1, 0),
        this.regService.fetchFilteredPage({ status: 'Active', packageType: 'Monthly' }, 1, 0),
        this.regService.fetchFilteredPage({ status: 'Active', packageType: 'Daily' }, 1, 0),
        this.regService.fetchFilteredPage({ status: 'Expired', packageType: 'Monthly' }, 1, 0),
      ]);
      this.kpiTotals.set({
        active: active.total, monthly: monthly.total, daily: daily.total, expired: expired.total,
      });
    } catch {
      this.kpiTotals.set(null);
    }
  }

  ngOnInit(): void {
    this.regService.checkAndAutoExpireMonthlySubscriptions();
    void this.regService.refreshFromBackend();
    void this.loadKpiTotals();
  }

  registrations = this.regService.allRegistrations;
  activeRegistrations = this.regService.activeRegistrations;
  expiredRegistrations = this.regService.expiredRegistrations;

  searchQuery = signal<string>('');

  // Server-filtered active rows; null means no filter, so the loaded list shows as before.
  private serverFiltered = signal<VehicleRegistration[] | null>(null);
  // Full match total beside the capped server page, so a 500-row cap is never silent.
  private serverFilteredTotal = signal<number | null>(null);
  // Server-filtered expired rows with their own total, so expired search never stops at the loaded first 100.
  private serverExpired = signal<VehicleRegistration[] | null>(null);
  private serverExpiredTotal = signal<number | null>(null);
  private filterTimer: ReturnType<typeof setTimeout> | null = null;
  private filterSeq = 0;
  // Full filtered set fetched for print; null prints the on-screen list as before.
  private printList = signal<VehicleRegistration[] | null>(null);

  constructor() {
    effect(() => {
      const search = this.searchQuery().trim();
      const pkg = this.selectedPackage();
      const vehicle = this.selectedVehicleType();
      if (this.filterTimer) clearTimeout(this.filterTimer);
      const seq = ++this.filterSeq;
      this.printList.set(null);
      if (!search && pkg === 'All' && vehicle === 'All') {
        this.serverFiltered.set(null);
        this.serverFilteredTotal.set(null);
        this.serverExpired.set(null);
        this.serverExpiredTotal.set(null);
        return;
      }
      this.filterTimer = setTimeout(() => {
        const filter = {
          search: search || undefined,
          packageType: pkg === 'All' ? undefined : pkg,
          vehicleType: vehicle === 'All' ? undefined : vehicle,
        };
        void Promise.all([
          this.regService.fetchFilteredPage({ ...filter, status: 'Active' }, 500, 0),
          this.regService.fetchFilteredPage({ ...filter, status: 'Expired' }, 500, 0),
        ])
          .then(([activePage, expiredPage]) => {
            if (seq !== this.filterSeq) return;
            this.serverFiltered.set(activePage.items);
            this.serverFilteredTotal.set(activePage.total);
            this.serverExpired.set(expiredPage.items);
            this.serverExpiredTotal.set(expiredPage.total);
          })
          .catch(() => {
            if (seq !== this.filterSeq) return;
            this.serverFiltered.set(null);
            this.serverFilteredTotal.set(null);
            this.serverExpired.set(null);
            this.serverExpiredTotal.set(null);
          });
      }, 300);
    });
    // Header search lands here with ?search=<token>, so the clicked member is already filtered.
    inject(ActivatedRoute).queryParamMap.subscribe((params) => {
      const search = params.get('search');
      if (search) {
        this.searchQuery.set(search);
        this.activePageIndex = 1;
      }
    });
  }

  selectedPackage = signal<'All' | 'Monthly' | 'Daily'>('All');
  selectedVehicleType = signal<string>('All');

  readonly vehicleFilterOptions = [
    { label: 'All Vehicles', value: 'All' },
    { label: 'Car', value: 'Car' },
    { label: 'Bike', value: 'Bike' },
    { label: 'Bus', value: 'Bus' },
    { label: 'Cycle', value: 'Cycle' },
    { label: 'CNG / Auto', value: 'CNG' },
    { label: 'Truck', value: 'Truck' },
    { label: 'Pickup', value: 'Pickup' },
    { label: 'Microbus', value: 'Microbus' },
    { label: 'Ambulance', value: 'Ambulance' },
    { label: 'Van', value: 'Van' },
    { label: 'Other', value: 'Other' }
  ];

  Math = Math;

  // Validity shows day-month-year only, no time or extra text.
  formatValidDate(value?: string): string {
    if (!value) return '';
    const date = new Date(value);
    if (isNaN(date.getTime())) return '';
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka', day: '2-digit', month: '2-digit', year: 'numeric'
    }).formatToParts(date);
    const part = (type: string) => parts.find(p => p.type === type)?.value || '';
    return `${part('day')}-${part('month')}-${part('year')}`;
  }

  // Token search keeps the real full-list serial; page position is only a last fallback.
  displaySerial(item: VehicleRegistration, pageFallback: number): number {
    if (item.listSl != null) return item.listSl;
    const activeIndex = this.activeRegistrations().findIndex((r) => r.id === item.id);
    if (activeIndex >= 0) return activeIndex + 1;
    const expiredIndex = this.expiredRegistrations().findIndex((r) => r.id === item.id);
    if (expiredIndex >= 0) return expiredIndex + 1;
    return pageFallback;
  }

  // The one search box filters expired rows too; server rows win so matches beyond the loaded list show.
  get filteredExpiredList(): VehicleRegistration[] {
    const server = this.serverExpired();
    if (server) {
      return server
        .filter((r) => r.registrationStatus === 'Expired')
        .sort((a, b) => (a.listSl ?? a.serialNo) - (b.listSl ?? b.serialNo));
    }
    const pkg = this.selectedPackage();
    const vType = this.selectedVehicleType();
    const q = (this.searchQuery() || '').trim().toLowerCase();
    return this.expiredRegistrations().filter(r => {
      if (pkg !== 'All' && r.packageType !== pkg) return false;
      if (vType !== 'All' && r.vehicleType !== vType && (r.otherTypeDetail || '').toLowerCase() !== vType.toLowerCase()) return false;
      if (!q) return true;
      return [r.token, r.vehicleNumber, r.vehicleType, r.otherTypeDetail, r.vehicleModel, r.packageType, r.customerName, r.mobileNumber, r.assignedSlot, '#' + (r.listSl ?? r.serialNo)]
        .some(v => (v || '').toLowerCase().includes(q));
    });
  }
  activePageIndex = 1;
  activePageSize = 10;
  expiredPageIndex = 1;
  expiredPageSize = 10;

  get paginatedActiveList(): VehicleRegistration[] {
    const start = (this.activePageIndex - 1) * this.activePageSize;
    return this.filteredActiveList.slice(start, start + this.activePageSize);
  }

  get activeTotalPages(): number {
    return Math.max(1, Math.ceil(this.filteredActiveList.length / this.activePageSize));
  }

  get activePageNumbers(): number[] {
    const total = this.activeTotalPages;
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  onActivePageChange(page: number): void {
    if (page >= 1 && page <= this.activeTotalPages) {
      this.activePageIndex = page;
      // Reaching the last loaded page pulls the next server page in.
      if (page >= this.activeTotalPages - 1) void this.regService.loadNextPage();
    }
  }

  get paginatedExpiredList(): VehicleRegistration[] {
    const start = (this.expiredPageIndex - 1) * this.expiredPageSize;
    return this.filteredExpiredList.slice(start, start + this.expiredPageSize);
  }

  get expiredTotalPages(): number {
    return Math.max(1, Math.ceil(this.filteredExpiredList.length / this.expiredPageSize));
  }

  get expiredPageNumbers(): number[] {
    const total = this.expiredTotalPages;
    return Array.from({ length: total }, (_, i) => i + 1);
  }

  onExpiredPageChange(page: number): void {
    if (page >= 1 && page <= this.expiredTotalPages) {
      this.expiredPageIndex = page;
      if (page >= this.expiredTotalPages - 1) void this.regService.loadNextPage();
    }
  }

  get filteredActiveList(): VehicleRegistration[] {
    const server = this.serverFiltered();
    if (server) {
      return server
        .filter((r) => r.registrationStatus === 'Active' || r.registrationStatus === 'Approved')
        .sort((a, b) => (a.listSl ?? a.serialNo) - (b.listSl ?? b.serialNo));
    }
    let list = this.activeRegistrations();

    const pkg = this.selectedPackage();
    if (pkg !== 'All') {
      list = list.filter(r => r.packageType === pkg);
    }

    const vType = this.selectedVehicleType();
    if (vType !== 'All') {
      list = list.filter(r => {
        if (r.vehicleType === vType) return true;
        if (r.otherTypeDetail && r.otherTypeDetail.toLowerCase() === vType.toLowerCase()) return true;
        if (vType === 'CNG' && (r.vehicleType === 'Other' && (r.otherTypeDetail || '').toLowerCase().includes('cng'))) return true;
        return false;
      });
    }

    const q = (this.searchQuery() || '').trim().toLowerCase();
    if (q) {
      list = list.filter(r => {
        const token = (r.token || '').toLowerCase();
        const vehicleNo = (r.vehicleNumber || '').toLowerCase();
        const vehicleType = (r.vehicleType || '').toLowerCase();
        const otherDetail = (r.otherTypeDetail || '').toLowerCase();
        const model = (r.vehicleModel || '').toLowerCase();
        const pkgType = (r.packageType || '').toLowerCase();
        const customer = (r.customerName || '').toLowerCase();
        const mobile = (r.mobileNumber || '').toLowerCase();
        const slot = (r.assignedSlot || '').toLowerCase();
        const serial = '#' + (r.listSl ?? r.serialNo);

        return token.includes(q) ||
          vehicleNo.includes(q) ||
          vehicleType.includes(q) ||
          otherDetail.includes(q) ||
          model.includes(q) ||
          pkgType.includes(q) ||
          customer.includes(q) ||
          mobile.includes(q) ||
          slot.includes(q) ||
          serial.includes(q);
      });
    }

    return list;
  }

  setPackageFilter(pkg: 'All' | 'Monthly' | 'Daily'): void {
    this.selectedPackage.set(pkg);
    this.activePageIndex = 1;
    this.expiredPageIndex = 1;
  }

  setVehicleTypeFilter(type: string): void {
    this.selectedVehicleType.set(type);
    this.activePageIndex = 1;
    this.expiredPageIndex = 1;
  }

  clearAllFilters(): void {
    this.searchQuery.set('');
    this.selectedPackage.set('All');
    this.selectedVehicleType.set('All');
    this.activePageIndex = 1;
    this.expiredPageIndex = 1;
  }

  get isFilterActive(): boolean {
    return this.selectedPackage() !== 'All' || this.selectedVehicleType() !== 'All' || !!this.searchQuery().trim();
  }

  get activePassCount(): number {
    return this.kpiTotals()?.active ?? this.activeRegistrations().length;
  }

  get expiredCount(): number {
    return this.kpiTotals()?.expired ?? this.expiredRegistrations().length;
  }

  get monthlyActiveCount(): number {
    return this.kpiTotals()?.monthly
      ?? this.activeRegistrations().filter(r => r.packageType === 'Monthly').length;
  }

  get dailyCount(): number {
    return this.kpiTotals()?.daily
      ?? this.activeRegistrations().filter(r => r.packageType === 'Daily').length;
  }

  // True active total for badge/print/footer: server match total when filtered, KPI total otherwise.
  get activeDisplayTotal(): number {
    if (this.serverFilteredTotal() !== null) return this.serverFilteredTotal()!;
    // Filter fetch failed and the local list is showing, so its length is the honest total.
    return this.isFilterActive ? this.filteredActiveList.length : this.activePassCount;
  }

  get isActiveCapped(): boolean {
    return this.serverFilteredTotal() !== null
      && this.serverFilteredTotal()! > this.filteredActiveList.length;
  }

  get isActivePartiallyLoaded(): boolean {
    return this.serverFilteredTotal() === null && !this.isFilterActive
      && this.activeDisplayTotal > this.filteredActiveList.length;
  }

  // True expired total: server match total when filtered, KPI total otherwise, never the loaded length alone.
  get expiredDisplayTotal(): number {
    if (this.serverExpiredTotal() !== null) return this.serverExpiredTotal()!;
    return this.isFilterActive ? this.filteredExpiredList.length : this.expiredCount;
  }

  get isExpiredCapped(): boolean {
    return this.serverExpiredTotal() !== null
      && this.serverExpiredTotal()! > this.filteredExpiredList.length;
  }

  get isExpiredPartiallyLoaded(): boolean {
    return this.serverExpiredTotal() === null && !this.isFilterActive
      && this.expiredDisplayTotal > this.filteredExpiredList.length;
  }

  get printActiveList(): VehicleRegistration[] {
    return this.printList() ?? this.filteredActiveList;
  }

  get currentPrintDate(): string {
    return new Date().toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }

  // Print fetches every filtered page from the DB first, so print never stops at the loaded 100/500 rows.
  async printFilteredSubscriptions(): Promise<void> {
    const search = this.searchQuery().trim();
    const pkg = this.selectedPackage();
    const vehicle = this.selectedVehicleType();
    try {
      const all: VehicleRegistration[] = [];
      let total = Number.POSITIVE_INFINITY;
      while (all.length < total) {
        const page = await this.regService.fetchFilteredPage(
          {
            search: search || undefined,
            packageType: pkg === 'All' ? undefined : pkg,
            vehicleType: vehicle === 'All' ? undefined : vehicle,
            status: 'Active',
          },
          500,
          all.length,
        );
        if (!page.items.length) break;
        all.push(...page.items);
        total = page.total;
      }
      this.printList.set(
        all
          .filter((r) => r.registrationStatus === 'Active' || r.registrationStatus === 'Approved')
          .sort((a, b) => (a.listSl ?? a.serialNo) - (b.listSl ?? b.serialNo)),
      );
    } catch {
      this.printList.set(null);
      this.message.warning('Print data load failed — printing the subscriptions on this page.');
    }
    setTimeout(() => window.print(), 50);
  }

  isExitModalVisible = false;
  vehicleToExit: VehicleRegistration | null = null;

  openExitModal(item: VehicleRegistration): void {
    if (!this.canExit()) {
      this.message.error('You do not have permission to exit vehicles.');
      return;
    }
    this.vehicleToExit = item;
    this.isExitModalVisible = true;
  }

  closeExitModal(): void {
    this.isExitModalVisible = false;
    this.vehicleToExit = null;
  }

  async confirmExit(): Promise<void> {
    if (!this.vehicleToExit) return;
    if (!this.canExit()) {
      this.message.error('You do not have permission to exit vehicles.');
      this.closeExitModal();
      return;
    }
    const item = this.vehicleToExit;

    // Exit saves status Exited in the DB (history stays) and frees the slot; success toast only after the API confirms.
    const ok = await this.regService.exitVehicle(item.id);
    if (!ok) {
      // The global error interceptor already showed the failure toast; keep the modal open for retry.
      return;
    }
    if (item.registrationStatus === 'Expired') {
      this.message.success(`Vehicle ${item.vehicleNumber} (Token: ${item.token}) marked Exited and removed from expired history.`);
    } else {
      this.message.success(`Vehicle ${item.vehicleNumber} (Token: ${item.token}) exited and removed from subscriptions list.`);
    }
    this.closeExitModal();
    void this.loadKpiTotals();
  }

  exitVehicle(item: VehicleRegistration): void {
    this.openExitModal(item);
  }

  renewNow(item: VehicleRegistration): void {
    // Renew is only for expired passes; active vehicles have no renew action.
    if (item.registrationStatus !== 'Expired') {
      this.message.error('Renew is available only after the package expires.');
      return;
    }
    if (!this.canRenew()) {
      this.message.error('You do not have permission to renew subscriptions.');
      return;
    }
    this.router.navigate(['/registration'], { state: { renewRecord: item } });
  }
}
