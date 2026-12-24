import {
  HttpInterceptorFn,
  HttpRequest,
  HttpHandlerFn,
  HttpErrorResponse,
} from '@angular/common/http';
import { catchError, from, switchMap, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { emitSessionClear } from '../services/session-state.util';

const AUTH_API_BASE = `${environment.apiUrl}/api/auth`;
const REFRESH_LOCK_NAME = 'sp-refresh';
const REFRESH_DONE_KEY = 'sp_last_refresh_at';
let refreshPromise: Promise<boolean> | null = null;

function lastRefreshAt(): number {
  try {
    return Number(localStorage.getItem(REFRESH_DONE_KEY)) || 0;
  } catch {
    return 0;
  }
}

async function doRefresh(): Promise<boolean> {
  // Another tab may have rotated the cookies moments ago; refreshing again would revoke that session.
  if (Date.now() - lastRefreshAt() < 5000) return true;
  const res = await fetch(`${AUTH_API_BASE}/refresh`, {
    method: 'POST',
    credentials: 'include',
  }).catch(() => null);
  if (res?.ok) {
    try {
      localStorage.setItem(REFRESH_DONE_KEY, String(Date.now()));
    } catch {
      // The timestamp is only a cross-tab hint.
    }
    return true;
  }
  // The refresh may have failed only because another tab rotated first, so re-check its timestamp.
  if (Date.now() - lastRefreshAt() < 5000) return true;
  return false;
}

function refreshAccessTokenOnce(): Promise<boolean> {
  if (!refreshPromise) {
    // Web Locks serialise refresh across tabs; without it the timestamp check still guards rotation.
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    refreshPromise = (locks
      ? locks.request(REFRESH_LOCK_NAME, () => doRefresh())
      : doRefresh()
    )
      .catch(() => false)
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

function readCsrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  const match = document.cookie.match(/(?:^|;\s*)sp_csrf=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function withFreshCsrf(req: HttpRequest<unknown>): HttpRequest<unknown> {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    return req;
  }
  const csrf = readCsrfToken();
  return csrf
    ? req.clone({ setHeaders: { 'x-csrf-token': csrf } })
    : req.clone({ headers: req.headers.delete('x-csrf-token') });
}

function isCsrfError(error: HttpErrorResponse): boolean {
  const message = (error.error as { message?: string | string[] })?.message;
  const text = Array.isArray(message) ? message.join(' ') : message || '';
  return error.status === 403 && /csrf/i.test(text);
}

export const authInterceptor: HttpInterceptorFn = (
  req: HttpRequest<unknown>,
  next: HttpHandlerFn
) => {
  const cloned = withFreshCsrf(req.clone({ withCredentials: true }));

  const isAuthEndpoint =
    req.url.includes('/api/auth/login') ||
    req.url.includes('/api/auth/refresh') ||
    req.url.includes('/api/auth/logout');

  return next(cloned).pipe(
    catchError((error: HttpErrorResponse) => {
      if (isCsrfError(error) && !isAuthEndpoint) {
        // One retry only: re-read the cookie, refreshing first when it is missing entirely.
        const sent = cloned.headers.get('x-csrf-token');
        const current = readCsrfToken();
        const ready =
          current && current !== sent
            ? Promise.resolve(true)
            : refreshAccessTokenOnce();
        return from(ready).pipe(
          switchMap(() => next(withFreshCsrf(cloned))),
          catchError((retryError: HttpErrorResponse) => throwError(() => retryError))
        );
      }
      if (error.status === 401 && !isAuthEndpoint) {
        // One refresh + one retry, then stop — an unbounded retry would rotate the refresh token away each time.
        return from(refreshAccessTokenOnce()).pipe(
          switchMap((refreshed) => {
            if (refreshed) {
              // Refresh rotates the CSRF cookie, so the retry must re-read it instead of reusing the old header.
              return next(withFreshCsrf(cloned)).pipe(
                catchError((retryError: HttpErrorResponse) => {
                  return throwError(() => retryError);
                })
              );
            }
            // Session is gone: drop the previous user's cached lists before the guard sends us to login.
            emitSessionClear();
            return throwError(() => error);
          })
        );
      }
      return throwError(() => error);
    })
  );
};
