import { Injectable, effect, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { catchError, map, Observable, of, tap } from 'rxjs';
import { AuthService } from '../auth/auth.service';
import { environment } from '../../../environments/environment';
import { onSessionClear, sessionGeneration } from './session-state.util';
import { User } from '../../shared/models/user.model';

export interface StaffMember {
  id: string;
  staffCode?: string;
  name: string;
  gmail: string;
  username: string;
  phone: string;
  role: 'manager' | 'guard';
  status: 'active' | 'inactive';
  avatarColor: string;
  avatarUrl?: string;
  joinedDate: string;
}

export interface ParkingOwner {
  id: string;
  ownerCode?: string;
  serialNo: number;
  fullName: string;
  gmail: string;
  username: string;
  phone: string;
  assignedBuilding: string;
  status: 'active' | 'inactive';
  avatarColor: string;
  avatarUrl?: string;
  createdAt: string;
  notes?: string;
  managers: StaffMember[];
  guards: StaffMember[];
}

export interface MutationResult {
  ok: boolean;
  message?: string;
}

@Injectable({
  providedIn: 'root',
})
export class OwnerService {
  private http = inject(HttpClient);
  private authService = inject(AuthService);
  private readonly ownersApiUrl = `${environment.apiUrl}/api/user-management`;

  private readonly AVATAR_COLORS = [
    '#0891b2',
    '#10b981',
    '#8b5cf6',
    '#f59e0b',
    '#ef4444',
    '#3b82f6',
    '#ec4899',
    '#14b8a6',
  ];

  owners = signal<ParkingOwner[]>([]);
  // True only when the owner list request failed, so forms never claim no owner exists on a network error.
  ownersLoadFailed = signal<boolean>(false);

  constructor() {
    onSessionClear(() => { this.owners.set([]); this.ownersLoadFailed.set(false); });
    effect(() => {
      const isAuth = this.authService.isAuthenticated();
      const user = this.authService.currentUser();
      if (isAuth && user && user.role !== 'guard') {
        this.refreshFromBackend();
      } else if (!isAuth) {
        this.owners.set([]);
      }
    });
  }

  refreshFromBackend(): void {
    const generation = sessionGeneration();
    this.http
      .get<{ owners: ParkingOwner[] }>(this.ownersApiUrl)
      .pipe(catchError(() => of(null)))
      .subscribe((res) => {
        if (generation !== sessionGeneration()) return;
        if (res && Array.isArray(res.owners)) {
          this.ownersLoadFailed.set(false);
          this.owners.set(res.owners);
        } else {
          // Keep the previous list; the interceptor toast plus this flag explain the empty select.
          this.ownersLoadFailed.set(true);
        }
      });
  }

  private randomColor(): string {
    return this.AVATAR_COLORS[Math.floor(Math.random() * this.AVATAR_COLORS.length)];
  }

  private formatDate(): string {
    const d = new Date();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  }

  private extractErrorMessage(err: unknown): string {
    const raw = (err as { error?: { message?: string | string[] } })?.error?.message;
    if (Array.isArray(raw)) return raw[0] || 'Operation failed';
    if (typeof raw === 'string' && raw.trim()) return raw;
    return 'Request failed. Please check your input and try again.';
  }

  addOwner(
    newOwnerData: Omit<ParkingOwner, 'id' | 'serialNo' | 'createdAt' | 'managers' | 'guards'> & {
      password?: string;
    }
  ): Observable<MutationResult> {
    return this.http
      .post<{ owner: ParkingOwner }>(this.ownersApiUrl, newOwnerData)
      .pipe(
        tap((res) => {
          if (res?.owner) {
            this.owners.update((curr) => [res.owner, ...curr]);
            this.refreshFromBackend();
          }
        }),
        map((res) => ({ ok: !!res?.owner })),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  updateOwner(id: string, changes: Partial<ParkingOwner>): Observable<MutationResult> {
    // Username is fixed: only super-admin may change it; other roles' usernames are dropped here.
    const isSuperAdmin = this.authService.currentUser()?.role === 'super-admin';
    const { username: _fixedUsername, ...rest } = changes;
    const safeChanges = isSuperAdmin ? changes : rest;
    return this.http
      .patch<{ owner: ParkingOwner }>(`${this.ownersApiUrl}/${encodeURIComponent(id)}`, safeChanges)
      .pipe(
        tap((res) => {
          if (res?.owner) {
            this.owners.update((curr) =>
              curr.map((o) => (o.id === id ? res.owner : o))
            );
            this.refreshFromBackend();
          }
        }),
        map((res) => ({ ok: !!res?.owner })),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  // UI changes only after the API succeeds, so a failure needs no rollback and shows no false success.
  toggleStatus(id: string): Observable<MutationResult> {
    return this.http
      .patch<{ owner: ParkingOwner | null }>(
        `${this.ownersApiUrl}/${encodeURIComponent(id)}/toggle-status`,
        {}
      )
      .pipe(
        tap((res) => {
          if (res?.owner) {
            this.owners.update((curr) =>
              curr.map((o) => (o.id === id ? res.owner! : o))
            );
          }
        }),
        map((res) =>
          res?.owner ? { ok: true } : { ok: false, message: 'Owner not found.' }
        ),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  // The owner leaves the list only after API success; failure keeps the row for retry.
  deleteOwner(id: string): Observable<MutationResult> {
    return this.http
      .delete<{ success: boolean }>(`${this.ownersApiUrl}/${encodeURIComponent(id)}`)
      .pipe(
        tap((res) => {
          if (res?.success) {
            this.owners.update((curr) => curr.filter((o) => o.id !== id));
          }
        }),
        map((res) =>
          res?.success ? { ok: true } : { ok: false, message: 'Failed to delete owner.' }
        ),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  addStaff(
    ownerId: string,
    data: {
      name: string;
      gmail: string;
      username: string;
      password?: string;
      phone: string;
      role: 'manager' | 'guard';
      status?: 'active' | 'inactive';
    }
  ): Observable<MutationResult> {
    return this.http
      .post<{ staff: StaffMember }>(
        `${this.ownersApiUrl}/${encodeURIComponent(ownerId)}/staff`,
        data
      )
      .pipe(
        tap((res) => {
          if (res?.staff) {
            this.owners.update((list) =>
              list.map((o) => {
                if (o.id !== ownerId) return o;
                if (data.role === 'manager') {
                  return { ...o, managers: [...o.managers, res.staff] };
                }
                return { ...o, guards: [...o.guards, res.staff] };
              })
            );
            this.refreshFromBackend();
          }
        }),
        map((res) => ({ ok: !!res?.staff })),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  updateStaff(
    ownerId: string,
    staffId: string,
    changes: Partial<StaffMember> & { password?: string; ownerId?: string }
  ): Observable<MutationResult> {
    const isSuperAdmin = this.authService.currentUser()?.role === 'super-admin';
    const { username: _fixedUsername, ...rest } = changes;
    const safeChanges = isSuperAdmin ? changes : rest;
    return this.http
      .patch<{ staff: StaffMember }>(
        `${this.ownersApiUrl}/${encodeURIComponent(ownerId)}/staff/${encodeURIComponent(staffId)}`,
        safeChanges
      )
      .pipe(
        tap(() => this.refreshFromBackend()),
        map((res) => ({ ok: !!res?.staff })),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  // Profile changes apply locally only after the database confirms the save.
  syncProfileFromUser(payload: {
    id?: string;
    username?: string;
    role: string;
    name?: string;
    email?: string;
    phone?: string;
    bio?: string | null;
    avatarUrl?: string | null;
  }): Observable<MutationResult & { user?: User }> {
    const uname = (payload.username || '').trim().toLowerCase();
    return this.http
      .post<{ success: boolean; user?: User }>(`${this.ownersApiUrl}/sync-profile`, payload)
      .pipe(
        tap((res) => {
          if (!res?.success) return;
          const saved = res.user;
          if (payload.role === 'owner') {
            this.owners.update((curr) =>
              curr.map((o) =>
                o.id === payload.id || (uname && o.username.toLowerCase() === uname)
                  ? {
                      ...o,
                      fullName: saved?.name || payload.name || o.fullName,
                      gmail: saved?.email || payload.email || o.gmail,
                      phone: saved?.phone || payload.phone || o.phone,
                      avatarUrl: saved ? saved.avatarUrl : o.avatarUrl,
                    }
                  : o
              )
            );
          } else if (payload.role === 'manager' || payload.role === 'guard') {
            const matches = (st: StaffMember) =>
              st.id === payload.id || (uname && st.username.toLowerCase() === uname);
            const patch = (st: StaffMember): StaffMember => ({
              ...st,
              name: saved?.name || payload.name || st.name,
              gmail: saved?.email || payload.email || st.gmail,
              phone: saved?.phone || payload.phone || st.phone,
              avatarUrl: saved ? saved.avatarUrl : st.avatarUrl,
            });
            this.owners.update((curr) =>
              curr.map((o) => ({
                ...o,
                managers: o.managers.map((m) => (matches(m) ? patch(m) : m)),
                guards: o.guards.map((g) => (matches(g) ? patch(g) : g)),
              }))
            );
          }
          const cur = this.authService.currentUser();
          if (cur && (cur.id === payload.id || cur.username === payload.username)) {
            this.authService.currentUser.set(
              saved
                ? { ...cur, ...saved, avatarUrl: saved.avatarUrl }
                : {
                    ...cur,
                    name: payload.name || cur.name,
                    email: payload.email || cur.email,
                    phone: payload.phone || cur.phone,
                    bio: payload.bio !== undefined ? (payload.bio ?? undefined) : cur.bio,
                    avatarUrl:
                      payload.avatarUrl !== undefined
                        ? payload.avatarUrl || undefined
                        : cur.avatarUrl,
                  }
            );
          }
          if (cur?.role !== 'guard') {
            this.refreshFromBackend();
          }
        }),
        map((res) =>
          res?.success
            ? { ok: true, user: res.user }
            : { ok: false, message: 'Profile was not saved. Please try again.' }
        ),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  toggleStaffStatus(ownerId: string, staffId: string): Observable<MutationResult> {
    return this.http
      .patch<{ staff: StaffMember | null }>(
        `${this.ownersApiUrl}/${encodeURIComponent(ownerId)}/staff/${encodeURIComponent(staffId)}/toggle-status`,
        {}
      )
      .pipe(
        tap((res) => {
          if (res?.staff) {
            const replace = (s: StaffMember) => (s.id === staffId ? res.staff! : s);
            this.owners.update((curr) =>
              curr.map((o) =>
                o.id === ownerId
                  ? { ...o, managers: o.managers.map(replace), guards: o.guards.map(replace) }
                  : o
              )
            );
          }
        }),
        map((res) =>
          res?.staff ? { ok: true } : { ok: false, message: 'Staff member not found.' }
        ),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

  deleteStaff(ownerId: string, staffId: string): Observable<MutationResult> {
    return this.http
      .delete<{ success: boolean }>(
        `${this.ownersApiUrl}/${encodeURIComponent(ownerId)}/staff/${encodeURIComponent(staffId)}`
      )
      .pipe(
        tap((res) => {
          if (res?.success) {
            this.owners.update((curr) =>
              curr.map((o) =>
                o.id === ownerId
                  ? {
                      ...o,
                      managers: o.managers.filter((m) => m.id !== staffId),
                      guards: o.guards.filter((g) => g.id !== staffId),
                    }
                  : o
              )
            );
          }
        }),
        map((res) =>
          res?.success ? { ok: true } : { ok: false, message: 'Failed to delete staff member.' }
        ),
        catchError((err) => of({ ok: false, message: this.extractErrorMessage(err) }))
      );
  }

}
