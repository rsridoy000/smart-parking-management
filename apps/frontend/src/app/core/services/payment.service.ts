import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { NzMessageService } from 'ng-zorro-antd/message';
import { onSessionClear, reportRefreshFailure, sessionGeneration } from './session-state.util';
import { fetchPage } from './pagination.util';

export interface PaymentRecord {
  id: string;
  registrationId: string | null;
  token: string;
  customerName: string;
  mobileNumber?: string;
  vehicleNumber: string;
  vehicleType: string;
  otherTypeDetail?: string;
  packageType: 'Daily' | 'Monthly';
  amount: number;
  paymentMethod: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
  transactionId?: string;
  paymentStatus: 'Paid' | 'Failed' | 'Refunded';
  isExited?: boolean;
  paidAtIso: string;
  createdAt: string;
}

export interface PaymentSummary {
  totalCash: number;
  totalBkash: number;
  totalNagad: number;
  totalRocket: number;
  totalCollection: number;
  todayCash: number;
  todayBkash: number;
  todayNagad: number;
  todayRocket: number;
  todayCollection: number;
  todayGrossCollection: number;
  todayRefundTotal: number;
}

const EMPTY_SUMMARY: PaymentSummary = {
  totalCash: 0, totalBkash: 0, totalNagad: 0, totalRocket: 0, totalCollection: 0,
  todayCash: 0, todayBkash: 0, todayNagad: 0, todayRocket: 0, todayCollection: 0,
  todayGrossCollection: 0, todayRefundTotal: 0,
};

@Injectable({
  providedIn: 'root'
})
export class PaymentService {
  private http = inject(HttpClient);
  private message = inject(NzMessageService);
  private readonly apiBase = `${environment.apiUrl}/api/payments`;

  // This signal holds the DB payment list shown in Payment History; no demo rows.
  private paymentsSignal = signal<PaymentRecord[]>([]);
  readonly allPayments = this.paymentsSignal.asReadonly();
  // Backend rule: Today is today's received payments (a refund never changes it), Total nets completed refunds; same numbers as the dashboard.
  private summarySignal = signal<PaymentSummary>(EMPTY_SUMMARY);
  readonly summary = this.summarySignal.asReadonly();
  private totalSignal = signal<number>(0);
  readonly totalPayments = this.totalSignal.asReadonly();
  private loadedOffset = 0;
  private loadingNextPage = false;
  readonly hasMorePayments = computed(() => this.loadedOffset < this.totalSignal());

  constructor() {
    onSessionClear(() => {
      this.paymentsSignal.set([]);
      this.summarySignal.set(EMPTY_SUMMARY);
      this.totalSignal.set(0);
      this.loadedOffset = 0;
    });
    // No auto-fetch here: only the page that opens loads its list, never every page.
  }

  // Only the first page loads up front; loadNextPage appends the next page on demand.
  async refreshFromBackend(): Promise<void> {
    await this.loadPage(0, true);
  }

  async loadNextPage(): Promise<void> {
    if (this.loadingNextPage || !this.hasMorePayments()) return;
    this.loadingNextPage = true;
    try {
      await this.loadPage(this.loadedOffset, false);
    } finally {
      this.loadingNextPage = false;
    }
  }

  // Payment History filters run in the database, so matches beyond page one are never hidden.
  async fetchFilteredPage(
    filter: { search?: string; paymentMethod?: string; vehicleType?: string },
    limit = 100,
    offset = 0,
  ): Promise<{ items: PaymentRecord[]; total: number }> {
    const params: Record<string, string | number> = { limit, offset };
    for (const [key, value] of Object.entries(filter)) {
      if (value) params[key] = value;
    }
    const res = await firstValueFrom(
      this.http.get<{ payments: PaymentRecord[]; total: number }>(this.apiBase, {
        params,
        withCredentials: true,
      })
    );
    return {
      items: Array.isArray(res?.payments) ? res.payments : [],
      total: res?.total ?? 0,
    };
  }

  private async loadPage(offset: number, replace: boolean): Promise<void> {
    const generation = sessionGeneration();
    try {
      let summary: PaymentSummary | undefined;
      const page = await fetchPage<PaymentRecord>(async (limit, pageOffset) => {
        const res = await firstValueFrom(
          this.http.get<{ payments: PaymentRecord[]; total: number; summary?: PaymentSummary }>(this.apiBase, {
            params: { limit, offset: pageOffset },
            withCredentials: true
          })
        );
        if (res?.summary) summary = res.summary;
        return { items: Array.isArray(res?.payments) ? res.payments : [], total: res?.total };
      }, offset);
      if (generation !== sessionGeneration()) return;
      if (replace) {
        this.paymentsSignal.set(page.items);
      } else {
        const known = new Set(this.paymentsSignal().map(p => p.id));
        this.paymentsSignal.update(list => [...list, ...page.items.filter(p => !known.has(p.id))]);
      }
      this.totalSignal.set(page.total);
      this.loadedOffset = page.nextOffset;
      if (summary) this.summarySignal.set(summary);
    } catch (err) {
      if (generation === sessionGeneration()) {
        reportRefreshFailure(this.message, err, this.paymentsSignal().length > 0);
      }
    }
  }
}
