import { Injectable, computed, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { NzMessageService } from 'ng-zorro-antd/message';
import { onSessionClear, reportRefreshFailure, sessionGeneration } from './session-state.util';
import { fetchPage } from './pagination.util';

export type RefundMethod = 'bKash' | 'Nagad' | 'Rocket' | 'Cash';

// Whole-scope KPI counts from GET /refunds/summary; null until the backend sends them.
export interface RefundSummaryCounts {
  totalCount: number;
  todayCount: number;
  pendingCount: number;
  approvedCount: number;
  completedCount: number;
  rejectedCount: number;
}
export type RefundStatus = 'pending' | 'approved' | 'completed' | 'rejected';

export interface RefundRequest {
  id: string;
  serialNo: number;
  registrationId?: string;
  paymentId?: string;
  memberName: string;
  memberPhone: string;
  vehicleNumber: string;
  token?: string;
  buildingName: string;
  packageName: string;
  paidAmount: number;
  refundAmount: number;
  refundMethod: RefundMethod;
  payoutNumber?: string;
  reason: string;
  requestedBy: {
    name: string;
    role: 'super-admin' | 'owner' | 'manager' | 'guard';
    username?: string;
  };
  requestedAt: string;
  status: RefundStatus;
  reviewedBy?: {
    name: string;
    role: string;
  };
  reviewedAt?: string;
  adminNotes?: string;
  disbursedBy?: {
    name: string;
    role: string;
  };
  disbursedAt?: string;
  disbursalTrxId?: string;
  disbursalNotes?: string;
}

interface RefundApiRow {
  id: string;
  serialNo?: number;
  paymentId: string;
  registrationId: string;
  refundAmount: number;
  paymentAmount: number | null;
  reason: string;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Completed';
  refundMethod: RefundMethod;
  payoutNumber: string | null;
  adminNotes: string | null;
  requestedByName: string | null;
  requestedByRole: string | null;
  approvedByName: string | null;
  approvedByRole: string | null;
  reviewedAt: string | null;
  disbursedByName: string | null;
  disbursedByRole: string | null;
  disbursedAt: string | null;
  disbursalTrxId: string | null;
  disbursalNotes: string | null;
  customerName: string | null;
  memberPhone: string | null;
  vehicleNumber: string | null;
  token: string | null;
  packageName: string | null;
  buildingName: string | null;
  createdAt: string | null;
}

@Injectable({
  providedIn: 'root',
})
export class RefundRequestService {
  private http = inject(HttpClient);
  private message = inject(NzMessageService);
  private readonly apiBase = `${environment.apiUrl}/api/refunds`;

  requests = signal<RefundRequest[]>([]);
  private totalRefundSignal = signal<number>(0);
  readonly totalRefundAmount = this.totalRefundSignal.asReadonly();
  private totalSignal = signal<number>(0);
  readonly totalRequests = this.totalSignal.asReadonly();
  private summaryCountsSignal = signal<RefundSummaryCounts | null>(null);
  readonly summaryCounts = this.summaryCountsSignal.asReadonly();
  private loadedOffset = 0;
  private loadingNextPage = false;
  readonly hasMoreRequests = computed(() => this.loadedOffset < this.totalSignal());

  constructor() {
    onSessionClear(() => {
      this.requests.set([]);
      this.totalRefundSignal.set(0);
      this.totalSignal.set(0);
      this.summaryCountsSignal.set(null);
      this.loadedOffset = 0;
    });
    // No auto-fetch here: only the page that opens loads its list, never every page.
  }

  private formatDate(value?: string | null): string {
    const d = value ? new Date(value) : new Date();
    if (isNaN(d.getTime())) return '';
    // Refund dates follow the Asia/Dhaka day, whatever timezone the device uses.
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric',
    }).formatToParts(d);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('day')} ${part('month')} ${part('year')}`;
  }

  private mapRow(row: RefundApiRow, index: number, total: number): RefundRequest {
    return {
      id: row.id,
      // Server serial is filter-proof; total-index is only the pre-restart fallback.
      serialNo: row.serialNo ?? total - index,
      registrationId: row.registrationId,
      paymentId: row.paymentId,
      memberName: row.customerName || '',
      memberPhone: row.memberPhone || '',
      vehicleNumber: row.vehicleNumber || '',
      token: row.token || undefined,
      buildingName: row.buildingName || '',
      packageName: row.packageName || '',
      paidAmount: row.paymentAmount ?? row.refundAmount,
      refundAmount: row.refundAmount,
      refundMethod: row.refundMethod || 'Cash',
      payoutNumber: row.payoutNumber || undefined,
      reason: row.reason,
      requestedBy: {
        name: row.requestedByName || '',
        role: (row.requestedByRole as RefundRequest['requestedBy']['role']) || 'guard',
      },
      requestedAt: this.formatDate(row.createdAt),
      status: row.status.toLowerCase() as RefundStatus,
      reviewedBy: row.approvedByName
        ? { name: row.approvedByName, role: row.approvedByRole || '' }
        : undefined,
      reviewedAt: row.reviewedAt ? this.formatDate(row.reviewedAt) : undefined,
      adminNotes: row.adminNotes || undefined,
      disbursedBy: row.disbursedByName
        ? { name: row.disbursedByName, role: row.disbursedByRole || '' }
        : undefined,
      disbursedAt: row.disbursedAt ? this.formatDate(row.disbursedAt) : undefined,
      disbursalTrxId: row.disbursalTrxId || undefined,
      disbursalNotes: row.disbursalNotes || undefined,
    };
  }

  // Only the first page loads up front; loadNextPage appends the next page on demand.
  async refreshFromBackend(): Promise<void> {
    await Promise.all([this.loadPage(0, true), this.refreshSummary()]);
  }

  // KPI total and counts come from the whole database scope, never from the loaded page or filter.
  async refreshSummary(): Promise<void> {
    const generation = sessionGeneration();
    try {
      const res = await firstValueFrom(
        this.http.get<{ totalRefundAmount: number } & Partial<RefundSummaryCounts>>(
          `${this.apiBase}/summary`,
          { withCredentials: true },
        )
      );
      if (generation !== sessionGeneration()) return;
      this.totalRefundSignal.set(Number(res?.totalRefundAmount) || 0);
      // An older backend sends only the amount; keep counts null so the page falls back to loaded rows.
      if (typeof res?.totalCount === 'number') {
        this.summaryCountsSignal.set({
          totalCount: Number(res.totalCount) || 0,
          todayCount: Number(res.todayCount) || 0,
          pendingCount: Number(res.pendingCount) || 0,
          approvedCount: Number(res.approvedCount) || 0,
          completedCount: Number(res.completedCount) || 0,
          rejectedCount: Number(res.rejectedCount) || 0,
        });
        this.totalSignal.set(Number(res.totalCount) || 0);
      }
    } catch {
      // The list refresh already reports failures; keep the last known total.
    }
  }

  async loadNextPage(): Promise<void> {
    if (this.loadingNextPage || !this.hasMoreRequests()) return;
    this.loadingNextPage = true;
    try {
      await this.loadPage(this.loadedOffset, false);
    } finally {
      this.loadingNextPage = false;
    }
  }

  // Reports filters run in the database, so matches beyond page one are never hidden.
  async fetchFilteredPage(
    filter: { search?: string; status?: string },
    limit = 100,
    offset = 0,
  ): Promise<{ items: RefundRequest[]; total: number }> {
    const params: Record<string, string | number> = { limit, offset };
    for (const [key, value] of Object.entries(filter)) {
      if (value) params[key] = value;
    }
    const res = await firstValueFrom(
      this.http.get<{ refunds: RefundApiRow[]; total: number }>(this.apiBase, {
        params,
        withCredentials: true,
      })
    );
    const total = res?.total ?? 0;
    const rows = Array.isArray(res?.refunds) ? res.refunds : [];
    return {
      items: rows.map((row, i) => {
        const item = this.mapRow(row, offset + i, total);
        // Pre-restart fallback: a filtered row keeps the serial it had in the full list.
        if (row.serialNo == null) {
          const known = this.requests().find((r) => r.id === row.id);
          if (known) item.serialNo = known.serialNo;
        }
        return item;
      }),
      total,
    };
  }

  private async loadPage(offset: number, replace: boolean): Promise<void> {
    const generation = sessionGeneration();
    try {
      const page = await fetchPage<RefundApiRow>(async (limit, pageOffset) => {
        const res = await firstValueFrom(
          this.http.get<{ refunds: RefundApiRow[]; total: number }>(this.apiBase, {
            params: { limit, offset: pageOffset },
            withCredentials: true,
          })
        );
        return { items: Array.isArray(res?.refunds) ? res.refunds : [], total: res?.total };
      }, offset);
      if (generation !== sessionGeneration()) return;
      const mapped = page.items.map((row, i) => this.mapRow(row, offset + i, page.total));
      if (replace) {
        this.requests.set(mapped);
      } else {
        const known = new Set(this.requests().map(r => r.id));
        this.requests.update(list => [...list, ...mapped.filter(r => !known.has(r.id))]);
      }
      this.totalSignal.set(page.total);
      this.loadedOffset = page.nextOffset;
    } catch (err) {
      if (generation === sessionGeneration()) {
        reportRefreshFailure(this.message, err, this.requests().length > 0);
      }
    }
  }

  // The row is replaced with the backend version, so the status always matches the DB.
  private upsert(row: RefundApiRow): RefundRequest {
    const mapped = this.mapRow(row, 0, Math.max(this.totalSignal(), this.requests().length) + 1);
    const existing = this.requests().find((r) => r.id === row.id);
    if (existing && row.serialNo == null) {
      mapped.serialNo = existing.serialNo;
      this.requests.update((list) => list.map((r) => (r.id === row.id ? mapped : r)));
    } else {
      this.requests.update((list) => [mapped, ...list]);
      this.totalSignal.update((total) => total + 1);
    }
    return mapped;
  }

  async addRequest(
    data: Omit<RefundRequest, 'id' | 'serialNo' | 'requestedAt' | 'status'>
  ): Promise<RefundRequest> {
    const res = await firstValueFrom(
      this.http.post<{ refund: RefundApiRow }>(
        this.apiBase,
        {
          registrationId: data.registrationId,
          paymentId: data.paymentId,
          reason: data.reason,
          amount: data.refundAmount,
          refundMethod: data.refundMethod,
          payoutNumber: data.refundMethod === 'Cash' ? undefined : data.payoutNumber,
        },
        { withCredentials: true }
      )
    );
    const created = this.upsert(res.refund);
    // The new Pending request moves the KPI counts at once.
    await this.refreshSummary();
    return created;
  }

  // Approve/reject/payout update the list only from the backend reply, never optimistically.
  async approveRequest(id: string, adminNotes?: string): Promise<void> {
    const res = await firstValueFrom(
      this.http.patch<{ refund: RefundApiRow }>(
        `${this.apiBase}/${id}/approve`,
        { adminNotes },
        { withCredentials: true }
      )
    );
    this.upsert(res.refund);
    await this.refreshSummary();
  }

  async rejectRequest(id: string, adminNotes?: string): Promise<void> {
    const res = await firstValueFrom(
      this.http.patch<{ refund: RefundApiRow }>(
        `${this.apiBase}/${id}/reject`,
        { adminNotes },
        { withCredentials: true }
      )
    );
    this.upsert(res.refund);
    await this.refreshSummary();
  }

  async confirmPayout(
    id: string,
    payoutDetails?: { trxId?: string; notes?: string }
  ): Promise<void> {
    const res = await firstValueFrom(
      this.http.patch<{ refund: RefundApiRow }>(
        `${this.apiBase}/${id}/payout`,
        { trxId: payoutDetails?.trxId, notes: payoutDetails?.notes },
        { withCredentials: true }
      )
    );
    this.upsert(res.refund);
    // Payout just added to the completed total, so the KPI box moves at once.
    await this.refreshSummary();
  }
}
