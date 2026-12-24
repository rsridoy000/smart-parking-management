import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { PaymentRecord, PaymentService } from '../../core/services/payment.service';
import { msUntilNextDhakaMidnight } from '../../core/services/entry-exit.service';

@Component({
  selector: 'app-payment-history',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './payment-history.component.html',
  styleUrl: './payment-history.component.scss',
})
export class PaymentHistoryComponent implements OnInit, OnDestroy {
  private paymentService = inject(PaymentService);
  payments = this.paymentService.allPayments;

  private midnightTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnInit(): void {
    void this.paymentService.refreshFromBackend();
    this.scheduleMidnightReload();
  }

  ngOnDestroy(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    if (this.filterTimer) clearTimeout(this.filterTimer);
  }

  // At Dhaka midnight Today Collection resets on its own, same as dashboard and records.
  private scheduleMidnightReload(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    this.midnightTimer = setTimeout(() => {
      void this.paymentService.refreshFromBackend();
      this.scheduleMidnightReload();
    }, msUntilNextDhakaMidnight());
  }

  // Collection from the backend summary: Dhaka day, same amount as dashboard and records.
  private summary = this.paymentService.summary;
  totalCash = computed(() => this.summary().totalCash);
  totalBkash = computed(() => this.summary().totalBkash);
  totalNagad = computed(() => this.summary().totalNagad);
  totalRocket = computed(() => this.summary().totalRocket);
  totalCollection = computed(() => this.summary().totalCollection);
  todayCash = computed(() => this.summary().todayCash);
  todayBkash = computed(() => this.summary().todayBkash);
  todayNagad = computed(() => this.summary().todayNagad);
  todayRocket = computed(() => this.summary().todayRocket);
  todayCollection = computed(() => this.summary().todayCollection);

  // South Asian Number Format helper (e.g. 18,45,200)
  formatAmount(val: number): string {
    return new Intl.NumberFormat('en-IN').format(val);
  }

  // Filters
  searchQuery = signal<string>('');
  methodFilter = signal<string>('all');
  categoryFilter = signal<string>('all');

  // Pagination (10 per page, matching Subscriptions page)
  readonly pageSize = 10;
  currentPage = signal<number>(1);
  readonly Math = Math;

  private serverFiltered = signal<PaymentRecord[] | null>(null);
  // Full match total beside the capped server page, so a 500-row cap is never silent.
  private serverFilteredTotal = signal<number | null>(null);
  private filterTimer: ReturnType<typeof setTimeout> | null = null;
  private filterSeq = 0;

  private scheduleServerFilter(): void {
    if (this.filterTimer) clearTimeout(this.filterTimer);
    const search = this.searchQuery().trim();
    const method = this.methodFilter();
    const category = this.categoryFilter();
    const seq = ++this.filterSeq;
    if (!search && method === 'all' && category === 'all') {
      this.serverFiltered.set(null);
      this.serverFilteredTotal.set(null);
      return;
    }
    const methodName = { cash: 'Cash', bkash: 'bKash', nagad: 'Nagad', rocket: 'Rocket' }[
      method.toLowerCase()
    ];
    this.filterTimer = setTimeout(() => {
      void this.paymentService
        .fetchFilteredPage(
          {
            search: search || undefined,
            paymentMethod: methodName,
            vehicleType: category === 'all' ? undefined : category,
          },
          500,
          0,
        )
        .then((page) => {
          if (seq !== this.filterSeq) return;
          this.serverFiltered.set(page.items);
          this.serverFilteredTotal.set(page.total);
        })
        .catch(() => {
          if (seq !== this.filterSeq) return;
          this.serverFiltered.set(null);
          this.serverFilteredTotal.set(null);
        });
    }, 300);
  }

  setMethodFilter(method: string): void {
    this.methodFilter.set(method);
    this.currentPage.set(1);
    this.scheduleServerFilter();
  }

  setCategoryFilter(cat: string): void {
    this.categoryFilter.set(cat);
    this.currentPage.set(1);
    this.scheduleServerFilter();
  }

  onSearchChange(query: string): void {
    this.searchQuery.set(query);
    this.currentPage.set(1);
    this.scheduleServerFilter();
  }

  setPage(page: number): void {
    if (page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
      // Reaching the last loaded page pulls the next server page in.
      if (page >= this.totalPages() - 1) void this.paymentService.loadNextPage();
    }
  }

  totalPages = computed(() => {
    return Math.max(1, Math.ceil(this.filteredPayments().length / this.pageSize));
  });

  pageNumbers = computed(() => {
    const total = this.totalPages();
    return Array.from({ length: total }, (_, i) => i + 1);
  });

  formatDatePart(createdAt?: string): string {
    if (!createdAt) return '—';
    const parts = createdAt.trim().split(',');
    if (parts.length > 1) return parts[0].trim();
    const spaceParts = createdAt.trim().split(' ');
    return spaceParts[0] || createdAt;
  }

  formatTimePart(createdAt?: string): string {
    if (!createdAt) return '';
    const parts = createdAt.trim().split(',');
    if (parts.length > 1) return parts.slice(1).join(',').trim();
    const spaceParts = createdAt.trim().split(' ');
    return spaceParts.slice(1).join(' ');
  }

  getVehicleTypeName(p: PaymentRecord): string {
    if (p.vehicleType === 'Other' && p.otherTypeDetail) {
      return p.otherTypeDetail;
    }
    return p.vehicleType || '—';
  }

  getVehicleIcon(p: PaymentRecord): string {
    const type = this.getVehicleTypeName(p).toLowerCase();
    if (type === '—') return 'commute';
    if (type.includes('bike')) return 'two_wheeler';
    if (type.includes('bus')) return 'directions_bus';
    if (type.includes('cycle')) return 'pedal_bike';
    if (type.includes('truck') || type.includes('pickup') || type.includes('van')) return 'local_shipping';
    if (type.includes('ambulance')) return 'emergency';
    if (type.includes('cng')) return 'electric_rickshaw';
    return 'directions_car';
  }

  getVehicleColor(p: PaymentRecord): string {
    const type = this.getVehicleTypeName(p).toLowerCase();
    if (type === '—') return '#64748b';
    if (type.includes('bike')) return '#7c3aed';
    if (type.includes('bus')) return '#d97706';
    if (type.includes('cycle')) return '#10b981';
    if (type.includes('truck') || type.includes('pickup') || type.includes('van')) return '#ea580c';
    if (type.includes('ambulance')) return '#ef4444';
    if (type.includes('cng')) return '#059669';
    return '#0284c7';
  }

  getTransactionId(p: PaymentRecord): string {
    if (!p.paymentMethod || p.paymentMethod === 'Cash') {
      return 'None';
    }
    return p.transactionId?.trim().toUpperCase() || '—';
  }

  copiedTrxId = signal<string>('');

  async copyTransactionId(p: PaymentRecord): Promise<void> {
    const trxId = this.getTransactionId(p);
    if (!trxId || trxId === 'None' || trxId === '—') return;
    try {
      await navigator.clipboard.writeText(trxId);
      this.copiedTrxId.set(trxId);
      setTimeout(() => this.copiedTrxId.set(''), 1500);
    } catch {
      // Clipboard unavailable
    }
  }

  filteredPayments = computed(() => {
    const server = this.serverFiltered();
    if (server) return server;
    const list = this.payments();
    const method = this.methodFilter().toLowerCase();
    const cat = this.categoryFilter().toLowerCase();
    const q = this.searchQuery().trim().toLowerCase();

    return list.filter(r => {
      const matchMethod = method === 'all' || (r.paymentMethod && r.paymentMethod.toLowerCase() === method);
      const matchCat = cat === 'all' ||
        (r.vehicleType && r.vehicleType.toLowerCase() === cat) ||
        (r.otherTypeDetail && r.otherTypeDetail.toLowerCase() === cat);
      const trxId = this.getTransactionId(r).toLowerCase();
      const matchSearch = !q ||
        (r.customerName && r.customerName.toLowerCase().includes(q)) ||
        (r.mobileNumber && r.mobileNumber.toLowerCase().includes(q)) ||
        (r.vehicleNumber && r.vehicleNumber.toLowerCase().includes(q)) ||
        (r.token && r.token.toLowerCase().includes(q)) ||
        (r.otherTypeDetail && r.otherTypeDetail.toLowerCase().includes(q)) ||
        trxId.includes(q) ||
        (r.id && r.id.toLowerCase().includes(q));

      return matchMethod && matchCat && matchSearch;
    });
  });

  // True total for the footer: server match total when filtered, whole-scope total otherwise.
  displayTotal = computed(() => {
    const serverTotal = this.serverFilteredTotal();
    if (serverTotal !== null) return serverTotal;
    const noFilter = !this.searchQuery().trim()
      && this.methodFilter() === 'all' && this.categoryFilter() === 'all';
    return noFilter ? this.paymentService.totalPayments() : this.filteredPayments().length;
  });
  isCapped = computed(
    () => this.serverFilteredTotal() !== null
      && this.serverFilteredTotal()! > this.filteredPayments().length,
  );
  isPartiallyLoaded = computed(
    () => this.serverFilteredTotal() === null
      && this.displayTotal() > this.filteredPayments().length,
  );

  paginatedPayments = computed(() => {
    const start = (this.currentPage() - 1) * this.pageSize;
    return this.filteredPayments().slice(start, start + this.pageSize);
  });
}
