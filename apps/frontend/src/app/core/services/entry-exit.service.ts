import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { onSessionClear } from './session-state.util';

export interface EntryExitApiRecord {
  id: string;
  registrationId: string | null;
  token: string;
  vehicleNumber: string;
  vehicleType: string;
  packageType: 'Daily' | 'Monthly';
  customerName: string | null;
  mobileNumber: string | null;
  floorName: string | null;
  zoneName: string | null;
  serialNo?: number;
  slotCode: string | null;
  entryTime: string;
  exitTime: string | null;
  status: 'Parked' | 'Exited';
  amount: number;
}

export interface EntryExitApiSummary {
  todayIn: number;
  todayOut: number;
  currentlyParked: number;
  todayRecords?: number;
  todayDaily?: number;
  todayMonthly?: number;
  todayCollection?: number;
}

// Records filters run in the database; empty fields are simply not sent.
export interface EntryExitListFilter {
  search?: string;
  vehicleType?: string;
  packageType?: 'Daily' | 'Monthly';
  status?: 'Parked' | 'Exited';
  startDate?: string;
  endDate?: string;
}

export interface EntryExitListResponse {
  activeVehicles: EntryExitApiRecord[];
  todayVehicles?: EntryExitApiRecord[];
  logs: EntryExitApiRecord[];
  records: EntryExitApiRecord[];
  summary: EntryExitApiSummary;
  total?: number;
  filteredCollection?: number;
  limit?: number;
  offset?: number;
}

// The daily reset follows the Asia/Dhaka calendar day, whatever timezone the device uses.
export function dhakaDateString(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

// Clock time in Asia/Dhaka, matching the Dhaka date beside it on every device.
export function dhakaTimeString(date: Date): string {
  return date.toLocaleTimeString('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
  });
}

// Day label like "17 Dec 2026" in Asia/Dhaka, whatever timezone the device uses.
export function dhakaDateLabel(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month')} ${part('year')}`;
}

// Milliseconds until the next Asia/Dhaka midnight, plus a small buffer past the boundary.
export function msUntilNextDhakaMidnight(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const elapsedSec = part('hour') * 3600 + part('minute') * 60 + part('second');
  return (86400 - elapsedSec) * 1000 + 1000;
}

// Gate movement comes from the database API only, never from localStorage.
@Injectable({ providedIn: 'root' })
export class EntryExitService {
  private http = inject(HttpClient);
  private readonly apiBase = `${environment.apiUrl}/api/entry-exit`;

  constructor() {
    // No list is cached here; the hook keeps logout clearing uniform if caching is added later.
    onSessionClear(() => undefined);
  }

  async list(
    limit?: number,
    offset?: number,
    filter: EntryExitListFilter = {},
  ): Promise<EntryExitListResponse> {
    const params: Record<string, string> = {};
    if (limit !== undefined) params['limit'] = String(limit);
    if (offset !== undefined) params['offset'] = String(offset);
    for (const [key, value] of Object.entries(filter)) {
      if (value) params[key] = value;
    }
    return firstValueFrom(
      this.http.get<EntryExitListResponse>(this.apiBase, { withCredentials: true, params }),
    );
  }

  async process(input: {
    action: 'check-in' | 'check-out';
    token?: string;
    plateNumber?: string;
    slotId?: string;
    zoneId?: string;
    floorName?: string;
    zoneName?: string;
    paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
  }): Promise<{ action: string; record: EntryExitApiRecord; receiptAmount?: number }> {
    return firstValueFrom(
      this.http.post<{ action: string; record: EntryExitApiRecord; receiptAmount?: number }>(
        this.apiBase,
        input,
        { withCredentials: true },
      ),
    );
  }

  // Backend conflict messages (already parked / not checked in) reach the guard as-is.
  errorMessage(err: unknown, fallback: string): string {
    const message = (err as { error?: { message?: string | string[] } })?.error?.message;
    if (Array.isArray(message)) return message.join(', ');
    return message || fallback;
  }
}
