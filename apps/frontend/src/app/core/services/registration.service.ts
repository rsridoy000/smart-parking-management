import { Injectable, inject, signal, computed } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { VehicleRegistration, VehicleType } from '../../shared/models/registration.model';
import { ActivityItem } from '../../shared/models/dashboard.model';
import { environment } from '../../../environments/environment';
import * as QRCode from 'qrcode';
import { NzMessageService } from 'ng-zorro-antd/message';
import { onSessionClear, reportRefreshFailure, sessionGeneration } from './session-state.util';
import { fetchPage } from './pagination.util';

@Injectable({
  providedIn: 'root'
})
export class RegistrationService {
  private http = inject(HttpClient);
  private message = inject(NzMessageService);
  private readonly apiBase = `${environment.apiUrl}/api/registrations`;
  private readonly uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // Real-time Recent Activities signal (populated from live actions; no static demo data)
  private activities = signal<ActivityItem[]>([]);

  readonly recentActivities = this.activities.asReadonly();

  // Registered vehicles list (populated directly from PostgreSQL via /api/registrations)
  private registrations = signal<VehicleRegistration[]>([]);

  readonly allRegistrations = this.registrations.asReadonly();
  private totalSignal = signal<number>(0);
  readonly totalRegistrations = this.totalSignal.asReadonly();
  private loadedOffset = 0;
  private loadingNextPage = false;
  readonly hasMoreRegistrations = computed(() => this.loadedOffset < this.totalSignal());

  constructor() {
    onSessionClear(() => {
      this.registrations.set([]);
      this.activities.set([]);
      this.totalSignal.set(0);
      this.loadedOffset = 0;
    });
    // No auto-fetch here: only the page that opens loads its list, never every page.
  }

  // Only the first page loads up front; loadNextPage appends the next page on demand.
  async refreshFromBackend(): Promise<void> {
    const generation = sessionGeneration();
    try {
      const page = await fetchPage<VehicleRegistration>(async (limit, offset) => {
        const res = await firstValueFrom(
          this.http.get<{ registrations: VehicleRegistration[]; total: number }>(this.apiBase, {
            params: { limit, offset },
            withCredentials: true
          })
        );
        return {
          items: Array.isArray(res?.registrations) ? res.registrations : [],
          total: res?.total,
        };
      }, 0);
      if (generation !== sessionGeneration()) return;
      this.registrations.set(page.items);
      this.totalSignal.set(page.total);
      this.loadedOffset = page.nextOffset;
      this.checkAndAutoExpireMonthlySubscriptions();
      this.autoCleanupExpired15Days();
    } catch (err) {
      if (generation === sessionGeneration()) {
        reportRefreshFailure(this.message, err, this.registrations().length > 0);
      }
    }
  }

  async loadNextPage(): Promise<void> {
    if (this.loadingNextPage || !this.hasMoreRegistrations()) return;
    this.loadingNextPage = true;
    const generation = sessionGeneration();
    try {
      const page = await fetchPage<VehicleRegistration>(async (limit, offset) => {
        const res = await firstValueFrom(
          this.http.get<{ registrations: VehicleRegistration[]; total: number }>(this.apiBase, {
            params: { limit, offset },
            withCredentials: true
          })
        );
        return {
          items: Array.isArray(res?.registrations) ? res.registrations : [],
          total: res?.total,
        };
      }, this.loadedOffset);
      if (generation !== sessionGeneration()) return;
      const known = new Set(this.registrations().map(r => r.id));
      this.registrations.update(list => [...list, ...page.items.filter(r => !known.has(r.id))]);
      this.totalSignal.set(page.total);
      this.loadedOffset = page.nextOffset;
      this.checkAndAutoExpireMonthlySubscriptions();
      this.autoCleanupExpired15Days();
    } catch (err) {
      if (generation === sessionGeneration()) {
        reportRefreshFailure(this.message, err, this.registrations().length > 0);
      }
    } finally {
      this.loadingNextPage = false;
    }
  }

  // Refund search hits the DB so exited/expired passes are found, exact match first.
  async searchForRefund(query: string): Promise<VehicleRegistration[]> {
    const res = await firstValueFrom(
      this.http.get<{ registrations: VehicleRegistration[] }>(`${this.apiBase}/search`, {
        params: { q: query.trim() },
        withCredentials: true,
      })
    );
    return Array.isArray(res?.registrations) ? res.registrations : [];
  }

  // Gate/parking token lookup hits the DB, so an active member beyond the loaded first 100 is still found.
  async searchActiveMembers(query: string, packageType?: 'Daily' | 'Monthly'): Promise<VehicleRegistration[]> {
    const page = await this.fetchFilteredPage(
      { search: query.trim(), status: 'Active', packageType },
      10,
      0,
    );
    return page.items;
  }

  // Subscriptions filters run in the database, so a match beyond page one is never hidden.
  async fetchFilteredPage(
    filter: { search?: string; packageType?: string; vehicleType?: string; status?: string },
    limit = 100,
    offset = 0,
  ): Promise<{ items: VehicleRegistration[]; total: number }> {
    const params: Record<string, string | number> = { limit, offset };
    for (const [key, value] of Object.entries(filter)) {
      if (value) params[key] = value;
    }
    const res = await firstValueFrom(
      this.http.get<{ registrations: VehicleRegistration[]; total: number }>(this.apiBase, {
        params,
        withCredentials: true,
      })
    );
    return {
      items: Array.isArray(res?.registrations) ? res.registrations : [],
      total: res?.total ?? 0,
    };
  }

  private isBackendId(id?: string): boolean {
    return !!id && this.uuidPattern.test(id);
  }

  // Gate state lives in the database; this only tells open pages to reload it.
  releaseParkedVehicles(
    targets: Array<{ token?: string; vehicleNumber?: string }>,
    reason = 'Exited by Admin'
  ): void {
    void targets;
    void reason;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('smart_parking_vehicles_updated'));
    }
  }

  readonly activeRegistrations = computed(() => {
    return this.registrations()
      .filter(r => (r.registrationStatus === 'Active' || r.registrationStatus === 'Approved' || r.registrationStatus === 'Upcoming') && !this.isPastEndDate(r))
      .slice()
      .sort((a, b) => a.serialNo - b.serialNo);
  });

  readonly expiredRegistrations = computed(() => {
    return this.registrations()
      .filter(r => r.packageType === 'Monthly' && (r.registrationStatus === 'Expired' || ((r.registrationStatus === 'Active' || r.registrationStatus === 'Approved') && this.isPastEndDate(r))))
      .map(r => r.registrationStatus === 'Expired' ? r : { ...r, registrationStatus: 'Expired' as const })
      .slice()
      .sort((a, b) => b.serialNo - a.serialNo);
  });

  // Exact end time, so a Daily pass leaves the list 24 hours after it starts, not at midnight.
  private isPastEndDate(item: VehicleRegistration): boolean {
    if (!item.endDate) return false;
    const end = new Date(item.endDate);
    return !isNaN(end.getTime()) && end.getTime() < Date.now();
  }

  // Daily and Monthly both expire once the end date passes, not only Monthly.
  checkAndAutoExpireMonthlySubscriptions(): void {
    const expiredTargets: Array<{ token?: string; vehicleNumber?: string }> = [];

    this.registrations.update(list => list.map(item => {
      if ((item.registrationStatus === 'Active' || item.registrationStatus === 'Approved') && this.isPastEndDate(item)) {
        expiredTargets.push({ token: item.token, vehicleNumber: item.vehicleNumber });
        return {
          ...item,
          registrationStatus: 'Expired',
          expiredAt: item.expiredAt || item.endDate
        };
      } else if (item.registrationStatus === 'Expired') {
        expiredTargets.push({ token: item.token, vehicleNumber: item.vehicleNumber });
      }
      return item;
    }));

    if (expiredTargets.length > 0) {
      this.releaseParkedVehicles(expiredTargets, 'Subscription Expired (Auto-Exited)');
    }
  }

  // View-only cleanup: expired Daily leaves at once, expired Monthly after 15 days; DB rows stay.
  autoCleanupExpired15Days(): void {
    const fifteenDaysAgo = new Date();
    fifteenDaysAgo.setDate(fifteenDaysAgo.getDate() - 15);

    this.registrations.update(list => list.filter(item => {
      if (item.registrationStatus !== 'Expired') return true;
      if (item.packageType === 'Daily') return false;
      const reference = item.expiredAt || item.endDate;
      if (!reference) return true;
      const expDate = new Date(reference);
      return isNaN(expDate.getTime()) || expDate >= fifteenDaysAgo;
    }));
  }

  // Exit is saved in the DB first; the list only changes after the backend confirms.
  async exitVehicle(id: string): Promise<boolean> {
    const rec = this.registrations().find(r => r.id === id);
    if (!rec || !this.isBackendId(id)) return false;
    try {
      await firstValueFrom(
        this.http.patch(`${this.apiBase}/${id}/exit`, {}, { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } })
      );
    } catch {
      // Error toast comes from the global error interceptor; the record stays in the list.
      return false;
    }
    this.registrations.update(list => list.filter(r => r.id !== id));
    this.addActivity('logout', '#ef4444', `Admin/Owner exited vehicle ${rec.vehicleNumber} (Slot: ${rec.assignedSlot || 'Dynamic Space'})`);
    this.releaseParkedVehicles([{ token: rec.token, vehicleNumber: rec.vehicleNumber }], 'Exited by Admin');
    return true;
  }

  // Optimistic remove with rollback: the row returns if the backend refuses the delete.
  async deleteRegistration(id: string): Promise<boolean> {
    const rec = this.registrations().find(r => r.id === id);
    if (!rec || !this.isBackendId(id)) return false;
    const previous = this.registrations();
    this.registrations.update(list => list.filter(r => r.id !== id));
    try {
      await firstValueFrom(
        this.http.delete(`${this.apiBase}/${id}`, { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } })
      );
    } catch {
      // Error toast comes from the global error interceptor; restore the row here.
      this.registrations.set(previous);
      return false;
    }
    this.addActivity('delete', '#dc2626', `Removed vehicle record ${rec.vehicleNumber}. Token #${rec.token} & Slot ${rec.assignedSlot || 'Dynamic Space'} reset.`);
    this.releaseParkedVehicles([{ token: rec.token, vehicleNumber: rec.vehicleNumber }], 'Exited by Admin');
    return true;
  }

  isVehicleAlreadyActive(plateNumber: string): boolean {
    if (!plateNumber) return false;
    const cleanPlate = plateNumber.trim().toUpperCase();
    return this.registrations().some(r => 
      (r.registrationStatus === 'Active' || r.registrationStatus === 'Approved') &&
      r.vehicleNumber.trim().toUpperCase() === cleanPlate
    );
  }

  getExpiredRecord(plateNumber: string): VehicleRegistration | undefined {
    if (!plateNumber) return undefined;
    const clean = plateNumber.trim().toUpperCase();
    return this.registrations().find(r => 
      r.registrationStatus === 'Expired' && r.vehicleNumber.trim().toUpperCase() === clean
    );
  }

  getRecordById(id: string): VehicleRegistration | undefined {
    return this.registrations().find(r => r.id === id);
  }

  async updateAssignedSlot(id: string, newSlot: string): Promise<boolean> {
    const previousSlot = this.getRecordById(id)?.assignedSlot;
    this.registrations.update(list => list.map(r => r.id === id ? { ...r, assignedSlot: newSlot } : r));
    if (this.isBackendId(id)) {
      try {
        await firstValueFrom(this.http.patch(`${this.apiBase}/${id}/slot`, { assignedSlot: newSlot }, { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } }));
      } catch {
        // Error toast comes from the global error interceptor; restore the old slot here.
        this.registrations.update(list => list.map(r => r.id === id ? { ...r, assignedSlot: previousSlot } : r));
        return false;
      }
    }
    const rec = this.getRecordById(id);
    if (rec) {
      this.addActivity('grid_view', '#0891b2', `Assigned permanent slot ${newSlot} to Token #${rec.token} (${rec.customerName})`);
    }
    return true;
  }

  async removeAssignedSlot(id: string): Promise<boolean> {
    const rec = this.getRecordById(id);
    const previousSlot = rec?.assignedSlot;
    this.registrations.update(list => list.map(r => r.id === id ? { ...r, assignedSlot: '' } : r));
    if (this.isBackendId(id)) {
      try {
        await firstValueFrom(this.http.patch(`${this.apiBase}/${id}/slot`, { assignedSlot: '' }, { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } }));
      } catch {
        this.registrations.update(list => list.map(r => r.id === id ? { ...r, assignedSlot: previousSlot } : r));
        return false;
      }
    }
    if (rec) {
      this.addActivity('grid_view', '#ef4444', `Released permanent slot for Token #${rec.token} (${rec.customerName})`);
    }
    return true;
  }

  getNextSlot(type: VehicleType, otherTypeDetail?: string): { slotName: string; isFull: boolean } {
    let prefix = 'B';
    const vt = (type || '').toLowerCase();
    const ot = (otherTypeDetail || '').toLowerCase();
    if (vt === 'bike' || vt === 'cycle') {
      prefix = 'A';
    } else if (vt === 'car' || ot === 'cng' || ot === 'rickshaw') {
      prefix = 'B';
    } else {
      prefix = 'C';
    }

    const activeOfPrefix = this.registrations().filter(r => 
      (r.registrationStatus === 'Active' || r.registrationStatus === 'Approved') &&
      r.assignedSlot && r.assignedSlot.startsWith(prefix + '-')
    );

    const nextCount = activeOfPrefix.length + 1;
    if (nextCount > 30) {
      return { slotName: `${prefix}-FULL`, isFull: true };
    }

    const slotName = `${prefix}-${String(nextCount).padStart(2, '0')}`;
    return { slotName, isFull: false };
  }

  generateUniqueToken(vehicleType?: string): string {
    let token = '';
    let exists = true;
    while (exists) {
      const buf = new Uint32Array(1);
      do { crypto.getRandomValues(buf); } while (buf[0] >= 4294800000);
      token = vehicleType === 'Cycle' ? 'Cycle-' + String(100 + (buf[0] % 900)) : 'TN-' + String(100000 + (buf[0] % 900000));
      exists = this.registrations().some(r => r.token === token);
    }
    return token;
  }

  // Renew an expired vehicle (re-activates same token with new payment)
  async renewSubscription(id: string, months: number, paymentMethod: any, amount: number, trxId?: string, assignedSlot?: string, packageType?: string, allocationId?: string, knownRecord?: VehicleRegistration): Promise<VehicleRegistration | null> {
    // A server-filtered expired row may not be in the loaded list; the caller's record keeps its real token.
    const rec = this.registrations().find(r => r.id === id) || (knownRecord?.id === id ? knownRecord : undefined);
    if (!rec) return null;

    // Clear any stale 'Parked' record before re-entry
    this.releaseParkedVehicles([{ token: rec.token, vehicleNumber: rec.vehicleNumber }], 'Subscription Renewed');

    const startDate = new Date();
    const endDate = new Date();
    endDate.setMonth(endDate.getMonth() + months);

    const startStr = startDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const endStr = endDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });

    const slotInfo = this.getNextSlot(rec.vehicleType, rec.otherTypeDetail);
    const finalSlot = assignedSlot && assignedSlot.trim() ? assignedSlot.trim() : (rec.assignedSlot || slotInfo.slotName);
    const slotPrefix = finalSlot.split('-')[0]?.trim().toUpperCase();
    const resolvedFloor = rec.assignedFloorName || undefined;
    const resolvedZone = rec.assignedZoneName || (slotPrefix ? `Zone ${slotPrefix}` : 'Zone A');

    const qrCodeUrl = await this.generatePassQR({
      serial: rec.listSl ?? rec.serialNo,
      token: rec.token,
      slot: finalSlot,
      floor: resolvedFloor,
      zone: resolvedZone,
      name: rec.customerName,
      mobile: rec.mobileNumber,
      vehicle: rec.vehicleNumber,
      type: rec.vehicleType + (rec.otherTypeDetail ? ` (${rec.otherTypeDetail})` : ''),
      model: rec.vehicleModel,
      pkg: 'Monthly',
      startDate: startStr,
      endDate: endStr,
      validity: endStr,
      amount,
      payment: paymentMethod,
      approvedBy: rec.approvedBy || 'Smart Parking System',
      date: new Date().toLocaleString('en-GB', { hour12: true })
    });

    let updated: VehicleRegistration = {
      ...rec,
      assignedSlot: finalSlot,
      registrationStatus: 'Active',
      startDate: startStr,
      endDate: endStr,
      amount,
      paymentMethod,
      transactionId: trxId,
      qrCodeUrl,
      createdAt: new Date().toLocaleString('en-GB'),
      expiredAt: undefined
    };

    if (this.isBackendId(id)) {
      const res = await firstValueFrom(
        this.http.patch<{ registration: VehicleRegistration }>(
          `${this.apiBase}/${id}/renew`,
          { months, amount, paymentMethod, transactionId: trxId, assignedSlot: finalSlot, qrCodeUrl, packageType, allocationId },
          { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } }
        )
      );
      if (res?.registration) {
        updated = {
          ...res.registration,
          assignedFloorName: res.registration.assignedFloorName || resolvedFloor,
          assignedZoneName: res.registration.assignedZoneName || resolvedZone,
          startDate: res.registration.startDate
            ? new Date(res.registration.startDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
            : startStr,
          endDate: res.registration.endDate
            ? new Date(res.registration.endDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
            : endStr,
          createdAt: new Date(res.registration.createdAt || Date.now()).toLocaleString('en-GB', { hour12: true }),
          qrCodeUrl: res.registration.qrCodeUrl || qrCodeUrl,
          listSl: res.registration.listSl ?? rec.listSl,
          approvedBy: res.registration.approvedBy || rec.approvedBy
        };
      }
    }

    this.registrations.update(list => list.some(r => r.id === id) ? list.map(r => r.id === id ? updated : r) : [updated, ...list]);
    this.addActivity('autorenew', '#0891b2', `Renewed package for ${rec.customerName} - ${rec.vehicleNumber} (Token: ${rec.token})`);
    
    // Direct Entry into parking lot upon subscription renewal
    this.directCheckIn(updated);
    return updated;
  }

  async generatePassQR(data: {
    serial: number;
    token: string;
    slot: string;
    floor?: string;
    zone?: string;
    name: string;
    mobile: string;
    vehicle: string;
    type: string;
    model?: string;
    pkg: string;
    startDate?: string;
    endDate?: string;
    validity?: string;
    amount: number;
    payment: string;
    approvedBy?: string;
    date: string;
  }): Promise<string> {
    try {
      // QR origin comes from the backend (tunnel script saves it there), so every device builds the same scannable QR; no manual URL entry anywhere.
      let origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'http://localhost:4200';
      const host = typeof window !== 'undefined' ? window.location.hostname : '';
      const isPrivateLan = !host || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local') || host.startsWith('192.168.') || host.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
      if (!isPrivateLan && typeof window !== 'undefined' && window.location.protocol === 'https:') {
        // Opened through the tunnel/domain itself: refresh the saved origin for other devices, best effort.
        void firstValueFrom(
          this.http.put(`${environment.apiUrl}/api/parking/public-origin`, { origin }, { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } }),
        ).catch(() => { /* tunnel script already saved it; QR below still uses this origin */ });
      } else {
        try {
          const saved = await firstValueFrom(
            this.http.get<{ origin: string | null }>(`${environment.apiUrl}/api/parking/public-origin`, { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } }),
          );
          if (saved?.origin?.trim()) {
            origin = saved.origin.trim().replace(/\/+$/, '');
          } else {
            // No tunnel saved yet: QR stays on the current origin, so it scans only on this network until npm run tunnel runs.
            console.warn('QR origin: no tunnel saved in backend yet, using current origin', origin);
          }
        } catch {
          console.warn('QR origin: backend origin fetch failed, using current origin', origin);
        }
      }
      // Only the token travels in the QR; personal data is fetched after backend verification.
      const passUrl = `${origin}/pass?t=${encodeURIComponent(data.token)}&auto=1`;
      return await QRCode.toDataURL(passUrl, { width: 220, margin: 1 });
    } catch (e) {
      console.warn('QR code generation fallback', e);
      return '';
    }
  }

  // Registration is created in the DB via API; the saved record drives invoice and QR pass.
  async createRegistration(data: {
    customerName: string;
    mobileNumber: string;
    vehicleNumber: string;
    vehicleType: VehicleType;
    otherTypeDetail?: string;
    vehicleModel?: string;
    packageType: any;
    durationMonths?: number;
    startDate?: string;
    endDate?: string;
    amount: number;
    paymentMethod: any;
    transactionId?: string;
    approvedBy?: string;
    assignedSlot?: string;
    assignedFloorName?: string;
    assignedZoneName?: string;
    customToken?: string;
    allocationId?: string;
    ownerId?: string;
  }): Promise<VehicleRegistration> {
    const currentList = this.registrations();
    const nextSerialNo = currentList.length + 1;
    const randomId = 'REG-' + (1000 + nextSerialNo);

    const token = data.vehicleType === 'Cycle' && !/^(Cycle|cycle)-/.test(data.customToken || '') ? this.generateUniqueToken('Cycle') : (data.customToken || this.generateUniqueToken(data.vehicleType));
    
    const slotInfo = this.getNextSlot(data.vehicleType, data.otherTypeDetail);
    const finalSlot = data.assignedSlot && data.assignedSlot.trim() ? data.assignedSlot.trim() : slotInfo.slotName;

    const nowFormatted = new Date().toLocaleString('en-GB', { hour12: true });
    const slotPrefix = finalSlot.split('-')[0]?.trim().toUpperCase();
    const resolvedFloor = data.assignedFloorName || undefined;
    const resolvedZone = data.assignedZoneName || (slotPrefix ? `Zone ${slotPrefix}` : 'Zone A');

    const res = await firstValueFrom(
      this.http.post<{ registration: VehicleRegistration }>(
        this.apiBase,
        {
          customerName: data.customerName,
          mobileNumber: data.mobileNumber,
          vehicleNumber: data.vehicleNumber,
          vehicleType: data.vehicleType,
          otherTypeDetail: data.otherTypeDetail,
          vehicleModel: data.vehicleModel,
          packageType: data.packageType,
          durationMonths: data.durationMonths,
          startDate: data.startDate,
          amount: data.amount,
          paymentMethod: data.paymentMethod,
          transactionId: data.transactionId,
          assignedSlot: finalSlot,
          customToken: token,
          allocationId: data.allocationId,
          ownerId: data.ownerId,
          assignedFloorName: data.assignedFloorName,
          assignedZoneName: data.assignedZoneName
        },
        { withCredentials: true, headers: { 'X-Skip-Error-Toast': '1' } }
      )
    );

    const saved = res.registration;
    const formattedCreatedAt = new Date(saved.createdAt || Date.now()).toLocaleString('en-GB', { hour12: true });
    const qrCodeUrl = await this.generatePassQR({
      serial: saved.listSl ?? saved.serialNo ?? nextSerialNo,
      token: saved.token || token,
      slot: saved.assignedSlot || finalSlot,
      floor: saved.assignedFloorName || resolvedFloor,
      zone: saved.assignedZoneName || resolvedZone,
      name: saved.customerName || data.customerName,
      mobile: saved.mobileNumber || data.mobileNumber,
      vehicle: saved.vehicleNumber || data.vehicleNumber,
      type: (saved.vehicleType || data.vehicleType) + (data.otherTypeDetail ? ` (${data.otherTypeDetail})` : ''),
      model: saved.vehicleModel || data.vehicleModel,
      pkg: saved.packageType || data.packageType,
      startDate: data.startDate,
      endDate: data.endDate,
      validity: data.endDate || 'One Day Pass',
      amount: saved.amount ?? data.amount,
      payment: saved.paymentMethod || data.paymentMethod,
      approvedBy: saved.approvedBy || data.approvedBy || 'Smart Parking System',
      date: formattedCreatedAt || nowFormatted
    });

    const newRecord: VehicleRegistration = {
      ...saved,
      assignedFloorName: saved.assignedFloorName || resolvedFloor,
      assignedZoneName: saved.assignedZoneName || resolvedZone,
      startDate: saved.startDate
        ? new Date(saved.startDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
        : data.startDate,
      endDate: saved.endDate
        ? new Date(saved.endDate).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
        : data.endDate,
      createdAt: formattedCreatedAt,
      qrCodeUrl: qrCodeUrl || saved.qrCodeUrl,
      listSl: saved.listSl,
      approvedBy: saved.approvedBy || data.approvedBy
    };

    this.registrations.update(list => [newRecord, ...list]);

    this.addActivity(
      data.packageType === 'Monthly' ? 'credit_card' : 'login',
      '#0891b2',
      `New ${data.packageType} pass: ${data.customerName} - ${data.vehicleNumber} (Slot: ${slotInfo.slotName})`
    );

    this.directCheckIn(newRecord);

    return newRecord;
  }

  // First entry is written by the backend at registration/renew; just notify open pages.
  directCheckIn(record: VehicleRegistration): void {
    void record;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('smart_parking_vehicles_updated'));
    }
  }

  private addActivity(icon: string, iconColor: string, message: string): void {
    const newAct: ActivityItem = {
      id: 'ACT-' + Date.now(),
      icon,
      iconColor,
      message,
      timeAgo: 'Just now'
    };
    this.activities.update(list => [newAct, ...list.slice(0, 7)]);
  }
}
