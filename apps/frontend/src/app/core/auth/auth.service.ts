import { Injectable, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, tap, catchError, of, map, shareReplay, finalize, timeout } from 'rxjs';
import { User } from '../../shared/models/user.model';
import { environment } from '../../../environments/environment';
import { emitSessionClear } from '../services/session-state.util';

export interface LoginResult {
  success: boolean;
  user?: User;
  message?: string;
}

@Injectable({
  providedIn: 'root',
})
export class AuthService {
  private static readonly CACHED_USER_KEY = 'smart_parking_cached_user_v1';
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiUrl}/api/auth`;

  currentUser = signal<User | null>(null);
  isAuthenticated = signal<boolean>(false);
  isChecking = signal<boolean>(true);

  private inFlightCheck: Observable<boolean> | null = null;
  private lastVerifiedAt = 0;

  checkSession(): Observable<boolean> {
    // Instant navigation: a user verified this session renders immediately;
    // /me revalidates in the background at most once a minute. The backend
    // still enforces auth on every API call, so security is unchanged.
    if (!this.currentUser()) {
      // Reload: restore the cached profile (written only after a verified
      // login//me) so the shell renders in <1s instead of blocking the
      // whole navigation on a possibly cold/slow /me. Background
      // revalidation below clears it if the session is really gone.
      const cached = this.readCachedUser();
      if (cached) {
        this.currentUser.set(cached);
        this.isAuthenticated.set(true);
      }
    }
    if (this.currentUser()) {
      this.isChecking.set(false);
      if (Date.now() - this.lastVerifiedAt > 60_000 && !this.inFlightCheck) {
        this.fetchSession().subscribe();
      }
      return of(true);
    }
    return this.fetchSession();
  }

  private readCachedUser(): User | null {
    try {
      const raw = localStorage.getItem(AuthService.CACHED_USER_KEY);
      if (!raw) return null;
      const user = JSON.parse(raw) as User;
      return user && user.id && user.role ? user : null;
    } catch {
      return null;
    }
  }

  private writeCachedUser(user: User | null): void {
    try {
      if (user) localStorage.setItem(AuthService.CACHED_USER_KEY, JSON.stringify(user));
      else localStorage.removeItem(AuthService.CACHED_USER_KEY);
    } catch {
      // Storage unavailable (private mode): reload falls back to /me.
    }
  }

  private fetchSession(): Observable<boolean> {
    // Auth + permission guards on one navigation share a single /me call.
    if (this.inFlightCheck) return this.inFlightCheck;
    this.isChecking.set(true);
    this.inFlightCheck = this.http.get<{ authenticated: boolean; user: User | null }>(`${this.apiUrl}/me`).pipe(
      timeout(8000),
      map((res) => {
        if (res.authenticated && res.user) {
          this.currentUser.set(res.user);
        this.writeCachedUser(res.user);
          this.lastVerifiedAt = Date.now();
          this.isAuthenticated.set(true);
          return true;
        }
        return false;
      }),
      catchError((err) => {
        // Timeout/network failure is not proof the session ended: keep a
        // cached user rendering (backend still enforces every API call).
        // Only a real auth rejection, or no user at all, ends the session.
        const status = err?.status;
        if (this.currentUser() && status !== 401 && status !== 403) {
          return of(true);
        }
        return of(false);
      }),
      tap((valid) => {
        if (!valid) {
          if (this.currentUser()) emitSessionClear();
          this.currentUser.set(null);
          this.lastVerifiedAt = 0;
          this.isAuthenticated.set(false);
          this.writeCachedUser(null);
        }
        this.isChecking.set(false);
      }),
      shareReplay(1),
      finalize(() => {
        this.inFlightCheck = null;
      })
    );
    return this.inFlightCheck;
  }

  refreshToken(): Observable<boolean> {
    return this.http.post<{ success: boolean; user: User }>(`${this.apiUrl}/refresh`, {}).pipe(
      map((res) => {
        if (res.success && res.user) {
          this.currentUser.set(res.user);
        this.writeCachedUser(res.user);
          this.lastVerifiedAt = Date.now();
          this.isAuthenticated.set(true);
          return true;
        }
        return false;
      }),
      catchError(() => {
        if (this.currentUser()) emitSessionClear();
        this.currentUser.set(null);
        this.lastVerifiedAt = 0;
        this.isAuthenticated.set(false);
          this.writeCachedUser(null);
        return of(false);
      })
    );
  }

  login(identifier: string, pass: string, rememberMe?: boolean): Observable<LoginResult> {
    return this.http
      .post<{ success: boolean; user: User }>(`${this.apiUrl}/login`, {
        email: identifier,
        password: pass,
        rememberMe,
      })
      .pipe(
        map((res) => {
          if (res.success && res.user) {
            // A different user must never briefly see the previous user's cached lists.
            if (this.currentUser() && this.currentUser()?.id !== res.user.id) emitSessionClear();
            this.currentUser.set(res.user);
        this.writeCachedUser(res.user);
            this.lastVerifiedAt = Date.now();
            this.isAuthenticated.set(true);
            return { success: true, user: res.user };
          }
          return { success: false, message: 'Login failed. Please check credentials.' };
        }),
        catchError((err) => {
          const rawMsg = err.error?.message;
          const message =
            rawMsg ||
            (err.status === 401
              ? 'Invalid email/phone or password'
              : err.status === 403
              ? 'Account temporarily locked or access forbidden.'
              : 'Login failed. Server unreachable.');
          return of({ success: false, message });
        })
      );
  }

  // Honest logout: returns false — and keeps the session — when the backend cannot be reached.
  logout(): Observable<boolean> {
    return this.http.post<{ success: boolean }>(`${this.apiUrl}/logout`, {}).pipe(
      map((res) => {
        const ok = res?.success === true;
        if (ok) {
          emitSessionClear();
          this.currentUser.set(null);
          this.lastVerifiedAt = 0;
          this.isAuthenticated.set(false);
          this.writeCachedUser(null);
        }
        return ok;
      }),
      catchError(() => of(false))
    );
  }

  // No Gmail/SMTP yet: the OTP goes to the server log as [OTP SIMULATION]; the boss reads it from the terminal.
  forgotPassword(email: string): Observable<{ ok: boolean; message?: string }> {
    return this.http
      .post<{ success: boolean; message?: string }>(`${this.apiUrl}/forgot-password`, {
        email: email.trim(),
      })
      .pipe(
        map((res) => ({ ok: res?.success === true, message: res?.message })),
        catchError((err) => of({ ok: false, message: err.error?.message || 'Reset code request failed.' }))
      );
  }

  resetPassword(email: string, otp: string, newPassword: string): Observable<{ ok: boolean; message?: string }> {
    return this.http
      .post<{ success: boolean; message?: string }>(`${this.apiUrl}/reset-password`, {
        email: email.trim(),
        otp: otp.trim(),
        newPassword: newPassword.trim(),
      })
      .pipe(
        map((res) => ({ ok: res?.success === true, message: res?.message })),
        catchError((err) => of({ ok: false, message: err.error?.message || 'Password reset failed.' }))
      );
  }

  // Settings loads the saved profile from the database on every visit.
  getSettings(): Observable<{ ok: boolean; user?: User; message?: string }> {
    return this.http.get<{ success: boolean; user: User }>(`${this.apiUrl}/settings`).pipe(
      map((res) =>
        res?.success && res.user
          ? { ok: true, user: res.user }
          : { ok: false, message: 'Could not load saved settings.' }
      ),
      catchError((err) =>
        of({ ok: false, message: err.error?.message || 'Could not load saved settings.' })
      )
    );
  }

  changePassword(currentPassword: string, newPassword: string): Observable<{ ok: boolean; message?: string }> {
    return this.http
      .post<{ success: boolean; message?: string }>(`${this.apiUrl}/change-password`, {
        currentPassword,
        newPassword,
      })
      .pipe(
        tap((res) => {
          // Only a real password change ends the session; a refused change keeps the user logged in.
          if (res?.success === true) {
            emitSessionClear();
            this.currentUser.set(null);
            this.lastVerifiedAt = 0;
            this.isAuthenticated.set(false);
          this.writeCachedUser(null);
          }
        }),
        map((res) => ({ ok: res?.success === true, message: res?.message })),
        catchError((err) => of({ ok: false, message: err.error?.message || 'Password change failed.' }))
      );
  }
}
