
import { Injectable, effect, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, Observable, of, tap } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { environment } from '../../../environments/environment';
import { onSessionClear, sessionGeneration } from './session-state.util';

interface BackendPackage {
  id: string;
  ownerId?: string;
  name: string;
  vehicleType: string;
  dailyPrice: number;
  monthlyPrice: number;
  discountPercent: number;
  isActive: boolean;
  description?: string;
  updatedAt?: string;
}

export interface PackageMutationResult { ok: boolean; message?: string; }

export interface VehiclePackage {
  id: string;
  // Assigned owner from the backend; undefined means a global package only super-admin may delete.
  ownerId?: string;
  name: string;
  displayName: string;
  vehicleType: 'Car' | 'Bike' | 'Bus' | 'Cycle' | 'Other';
  otherTypeDetail?: string;
  icon: string;
  iconBg: string;
  iconColor: string;
  category: string;
  slotPrefix: string;
  dailyPrice: number;
  monthlyPrice: number;
  discountPercent?: number;
  badge?: string;
  updatedAt?: string;
}

const DEFAULT_PACKAGES: VehiclePackage[] = [
  {
    id: 'car',
    name: 'Car',
    displayName: 'Car Parking',
    vehicleType: 'Car',
    icon: 'directions_car',
    iconBg: '#e0f2fe',
    iconColor: '#0284c7',
    category: 'Standard',
    slotPrefix: 'C',
    dailyPrice: 100,
    monthlyPrice: 3500,
    discountPercent: 10,
    badge: 'Most Popular'
  },
  {
    id: 'bike',
    name: 'Bike',
    displayName: 'Motorcycle / Bike',
    vehicleType: 'Bike',
    icon: 'two_wheeler',
    iconBg: '#dcfce7',
    iconColor: '#16a34a',
    category: 'Two-Wheeler',
    slotPrefix: 'BK',
    dailyPrice: 30,
    monthlyPrice: 1200,
    discountPercent: 10,
    badge: 'Best Value'
  },
  {
    id: 'bus',
    name: 'Bus',
    displayName: 'Bus / Heavy Coach',
    vehicleType: 'Bus',
    icon: 'directions_bus',
    iconBg: '#e0f2fe',
    iconColor: '#0284c7',
    category: 'Heavy Transport',
    slotPrefix: 'B',
    dailyPrice: 250,
    monthlyPrice: 7000,
    discountPercent: 0
  },
  {
    id: 'cycle',
    name: 'Cycle',
    displayName: 'Bicycle / Pedal Cycle',
    vehicleType: 'Cycle',
    icon: 'pedal_bike',
    iconBg: '#e0f2fe',
    iconColor: '#0284c7',
    category: 'Eco-Friendly',
    slotPrefix: 'CY',
    dailyPrice: 10,
    monthlyPrice: 300,
    discountPercent: 1
  },
  {
    id: 'truck',
    name: 'Truck',
    displayName: 'Cargo Truck / Lorry',
    vehicleType: 'Other',
    otherTypeDetail: 'Truck',
    icon: 'local_shipping',
    iconBg: '#fae8ff',
    iconColor: '#a855f7',
    category: 'Commercial',
    slotPrefix: 'T',
    dailyPrice: 300,
    monthlyPrice: 7500,
    discountPercent: 5
  },
  {
    id: 'pickup',
    name: 'Pickup',
    displayName: 'Pickup Van',
    vehicleType: 'Other',
    otherTypeDetail: 'Pickup',
    icon: 'airport_shuttle',
    iconBg: '#d1fae5',
    iconColor: '#059669',
    category: 'Commercial',
    slotPrefix: 'P',
    dailyPrice: 180,
    monthlyPrice: 4500,
    discountPercent: 0
  },
  {
    id: 'microbus',
    name: 'Microbus',
    displayName: 'Microbus / Hiace',
    vehicleType: 'Other',
    otherTypeDetail: 'Microbus',
    icon: 'directions_car_filled',
    iconBg: '#e0e7ff',
    iconColor: '#4338ca',
    category: 'Commercial',
    slotPrefix: 'M',
    dailyPrice: 150,
    monthlyPrice: 4000,
    discountPercent: 10
  },
  {
    id: 'cng',
    name: 'CNG',
    displayName: 'CNG Auto-Rickshaw',
    vehicleType: 'Other',
    otherTypeDetail: 'CNG',
    icon: 'electric_rickshaw',
    iconBg: '#ccfbf1',
    iconColor: '#0d9488',
    category: 'Public Transit',
    slotPrefix: 'CNG',
    dailyPrice: 50,
    monthlyPrice: 1500,
    discountPercent: 0
  },
  {
    id: 'ambulance',
    name: 'Ambulance',
    displayName: 'Emergency Ambulance',
    vehicleType: 'Other',
    otherTypeDetail: 'Ambulance',
    icon: 'medical_services',
    iconBg: '#fee2e2',
    iconColor: '#dc2626',
    category: 'Emergency',
    slotPrefix: 'A',
    dailyPrice: 0,
    monthlyPrice: 0,
    discountPercent: 0
  },
  {
    id: 'van',
    name: 'Van',
    displayName: 'Delivery & Utility Van',
    vehicleType: 'Other',
    otherTypeDetail: 'Van',
    icon: 'rv_hookup',
    iconBg: '#ffedd5',
    iconColor: '#ea580c',
    category: 'Commercial',
    slotPrefix: 'V',
    dailyPrice: 80,
    monthlyPrice: 2000,
    discountPercent: 40
  }
];

@Injectable({
  providedIn: 'root'
})
export class PackagePricingService {
  private http = inject(HttpClient);
  private authService = inject(AuthService);
  private readonly packagesApiUrl = `${environment.apiUrl}/api/packages`;

  private packagesSignal = signal<VehiclePackage[]>([]);

  readonly packages = this.packagesSignal.asReadonly();
  // True only when the package list request failed, so an empty grid never looks like no packages exist.
  readonly packagesLoadFailed = signal<boolean>(false); readonly packagesLoaded = signal<boolean>(false);


  constructor() {
    onSessionClear(() => {
      this.packagesSignal.set([]);
    });
    effect(() => {
      const isAuth = this.authService.isAuthenticated();
      const user = this.authService.currentUser();
      if (isAuth && user) {
        this.refreshFromBackend();
      }
    });
  }


  refreshFromBackend(): void {
    const generation = sessionGeneration();
    this.http
      .get<{ packages: BackendPackage[] }>(this.packagesApiUrl)
      .pipe(catchError(() => of(null)))
      .subscribe((res) => {
        if (generation !== sessionGeneration()) return;
        if (!res || !Array.isArray(res.packages)) {
          this.packagesLoadFailed.set(true);
          return;
        }
        this.packagesLoadFailed.set(false); this.packagesLoaded.set(true);
        // Empty means the owner deleted every package; defaults never auto-return.
        if (res.packages.length === 0) {
          this.packagesSignal.set([]);
          return;
        }
        const mapped = res.packages
          .filter((bp) => bp.isActive !== false)
          .map((bp) => this.mapBackendPackage(bp));
        // An all-inactive list is really empty; keeping the old list would show deleted packages.
        this.packagesSignal.set(mapped);
      });
  }

  private isBackendId(id: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  }

  private mutationError(err: unknown, fallback: string): PackageMutationResult {
    const raw = (err as { error?: { message?: string | string[] } })?.error?.message;
    const message = Array.isArray(raw) ? raw[0] : raw;
    return { ok: false, message: message?.trim() || fallback };
  }

  private mapBackendPackage(bp: BackendPackage): VehiclePackage {
    const key = (bp.vehicleType || bp.name || '').toLowerCase();
    const def = DEFAULT_PACKAGES.find(
      (d) =>
        d.name.toLowerCase() === (bp.name || '').toLowerCase() ||
        (d.otherTypeDetail || d.name).toLowerCase() === key
    );
    if (def) {
      return {
        ...def,
        id: bp.id,
        ownerId: bp.ownerId,
        dailyPrice: bp.dailyPrice,
        monthlyPrice: bp.monthlyPrice,
        discountPercent: bp.discountPercent || 0,
        updatedAt: bp.updatedAt,
      };
    }
    const knownTypes = ['Car', 'Bike', 'Bus', 'Cycle'];
    const matchedType = knownTypes.find((t) => t.toLowerCase() === key);
    return {
      id: bp.id,
      ownerId: bp.ownerId,
      name: bp.name,
      displayName: bp.name,
      vehicleType: (matchedType as VehiclePackage['vehicleType']) || 'Other',
      otherTypeDetail: matchedType ? undefined : bp.vehicleType,
      icon: 'commute',
      iconBg: '#e0f2fe',
      iconColor: '#0284c7',
      category: 'Commercial',
      slotPrefix: (bp.name || 'P').charAt(0).toUpperCase(),
      dailyPrice: bp.dailyPrice,
      monthlyPrice: bp.monthlyPrice,
      discountPercent: bp.discountPercent || 0,
      updatedAt: bp.updatedAt,
    };
  }

  // Price edit reports the real API result; the list changes only after the backend saves.
  // ownerScope is sent only when super-admin changed it: null makes the package global again.
  updatePackagePrice(id: string, dailyPrice: number, monthlyPrice: number, discountPercent: number = 0, ownerScope?: { ownerId: string | null }): Observable<PackageMutationResult> {
    const cleanDaily = Math.max(0, dailyPrice);
    const cleanMonthly = Math.max(0, monthlyPrice);
    const cleanDiscount = Math.min(100, Math.max(0, discountPercent));

    if (!this.isBackendId(id) || !this.authService.isAuthenticated()) {
      this.packagesSignal.update(list =>
        list.map(item =>
          item.id === id
            ? { ...item, dailyPrice: cleanDaily, monthlyPrice: cleanMonthly, discountPercent: cleanDiscount, ...(ownerScope ? { ownerId: ownerScope.ownerId ?? undefined } : {}) }
            : item
        )
      );
      return of({ ok: true });
    }
    return this.http
      .patch<{ package: BackendPackage }>(`${this.packagesApiUrl}/${encodeURIComponent(id)}`, {
        dailyPrice: cleanDaily,
        monthlyPrice: cleanMonthly,
        discountPercent: cleanDiscount,
        ...(ownerScope ? { ownerId: ownerScope.ownerId } : {}),
      }, { headers: { 'X-Skip-Error-Toast': '1' } })
      .pipe(
        tap((res) => {
          if (res?.package) {
            this.packagesSignal.update(list =>
              list.map(item => (item.id === id ? this.mapBackendPackage(res.package) : item))
            );
          }
        }),
        map((res) => ({ ok: !!res?.package })),
        catchError((err) => of(this.mutationError(err, 'Failed to update package. Please try again.')))
      );
  }

  // New package appears only after the backend creates it, so a failed save never looks successful.
  addPackage(newPkg: VehiclePackage): Observable<PackageMutationResult> {
    if (!this.authService.isAuthenticated()) {
      this.packagesSignal.update(list => [...list, newPkg]);
      return of({ ok: true });
    }
    return this.http
      .post<{ package: BackendPackage }>(this.packagesApiUrl, {
        name: newPkg.name,
        vehicleType: newPkg.otherTypeDetail || newPkg.name,
        dailyPrice: newPkg.dailyPrice,
        monthlyPrice: newPkg.monthlyPrice,
        discountPercent: newPkg.discountPercent || 0,
        // Super-admin scope choice: ownerId set = that owner only, absent = global for every owner.
        ownerId: newPkg.ownerId || undefined,
      }, { headers: { 'X-Skip-Error-Toast': '1' } })
      .pipe(
        tap((res) => {
          if (res?.package) {
            const saved = this.mapBackendPackage(res.package);
            this.packagesSignal.update(list =>
              list.some(item => item.id === saved.id) ? list : [...list, saved]
            );
          }
        }),
        map((res) => ({ ok: !!res?.package })),
        catchError((err) => of(this.mutationError(err, 'Failed to add package. Please try again.')))
      );
  }

  // Backend packages leave the list only after the API succeeds; local defaults delete locally.
  deletePackage(id: string): Observable<PackageMutationResult> {
    if (!this.isBackendId(id)) {
      this.packagesSignal.update(list => list.filter(item => item.id !== id));
      return of({ ok: true });
    }
    if (!this.authService.isAuthenticated()) {
      return of({ ok: false, message: 'Session expired. Please log in again.' });
    }
    return this.http
      .delete<{ package: BackendPackage }>(`${this.packagesApiUrl}/${encodeURIComponent(id)}`, { headers: { 'X-Skip-Error-Toast': '1' } })
      .pipe(
        tap(() => {
          this.packagesSignal.update(list => list.filter(item => item.id !== id));
        }),
        map(() => ({ ok: true })),
        catchError((err) => of(this.mutationError(err, 'Failed to delete package. Please try again.')))
      );
  }

  getPricingMap(): { Daily: Record<string, number>; Monthly: Record<string, number> } {
    const dailyMap: Record<string, number> = {};
    const monthlyMap: Record<string, number> = {};

    // Duplicate vehicle types resolve like the backend: owner package beats global, newest wins.
    const ordered = [...this.packagesSignal()].sort((a, b) => {
      const scope = Number(!!a.ownerId) - Number(!!b.ownerId);
      if (scope !== 0) return scope;
      return (a.updatedAt || '').localeCompare(b.updatedAt || '');
    });
    for (const pkg of ordered) {
      const key = pkg.otherTypeDetail || pkg.name;
      const discount = pkg.discountPercent || 0;
      dailyMap[key] = pkg.dailyPrice;
      monthlyMap[key] = (discount > 0)
        ? Math.round(pkg.monthlyPrice * (1 - discount / 100))
        : pkg.monthlyPrice;
    }

    dailyMap['Other'] = dailyMap['Truck'] || 200;
    monthlyMap['Other'] = monthlyMap['Truck'] || 5000;

    return { Daily: dailyMap, Monthly: monthlyMap };
  }
}
