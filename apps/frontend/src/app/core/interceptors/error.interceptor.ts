import { HttpInterceptorFn, HttpErrorResponse, HttpResponse } from '@angular/common/http'; const getCache = new Map<string, { at: number; res: HttpResponse<unknown> }>();
import { inject } from '@angular/core';
import { catchError, of, retry, tap, throwError, timer } from 'rxjs';
import { NzMessageService } from 'ng-zorro-antd/message';
import { showErrorToastOnce } from '../services/session-state.util';

// No global toast for these URLs: the login page handles auth/network errors itself.
const SILENT_AUTH_URLS = ['/api/auth/me', '/api/auth/refresh', '/api/auth/login'];

// A cold serverless backend can answer 503 'Backend failed to start' (or drop the
// connection) while it is still waking up. GETs are safe to repeat, so retry them
// silently with backoff and only surface an error if every attempt fails. This
// keeps a slow cold start from showing a scary toast or leaving counts at 0.
function isBackendStarting(error: unknown): boolean {
  if (!(error instanceof HttpErrorResponse)) return false;
  if ([0, 502, 503, 504].includes(error.status)) return true;
  const text = `${error.error?.message ?? ''} ${error.message ?? ''}`;
  return /backend (failed to start|did not start)|starting/i.test(text);
}

export const errorInterceptor: HttpInterceptorFn = (req, next) => {
  const message = inject(NzMessageService);
  const retryable =
    req.method === 'GET' && !SILENT_AUTH_URLS.some((url) => req.url.includes(url));

  if (req.method !== 'GET') getCache.clear(); const cacheKey = req.urlWithParams; const cached = req.method === 'GET' && !SILENT_AUTH_URLS.some((u) => req.url.includes(u)) ? getCache.get(cacheKey) : undefined; if (cached && Date.now() - cached.at < 60000) return of(cached.res.clone()); return next(req).pipe(tap((event) => { if (req.method === 'GET' && event instanceof HttpResponse) getCache.set(cacheKey, { at: Date.now(), res: event.clone() }); }),
    retry({
      count: retryable ? 4 : 0,
      delay: (error, retryCount) => {
        if (!isBackendStarting(error)) return throwError(() => error);
        return timer([2000, 5000, 10000, 15000][retryCount - 1] ?? 15000);
      },
    }),
    catchError((error: HttpErrorResponse) => {
      if (req.headers.has('X-Skip-Error-Toast')) {
        return throwError(() => error);
      }
      const isSilentUrl =
        SILENT_AUTH_URLS.some((url) => req.url.includes(url)) ||
        (req.method === 'GET' && (req.url.includes('/api/registrations') || req.url.includes('/api/payments') || req.url.includes('/api/dashboard') || req.url.includes('/api/refunds') || req.url.includes('/api/entry-exit')));
      const isAuthError = error.status === 401 || error.status === 403;
      const isNetworkError = error.status === 0 || error.error instanceof ProgressEvent || error.message?.includes('Failed to fetch');
      if (isSilentUrl && req.method === 'GET' && !SILENT_AUTH_URLS.some((url) => req.url.includes(url))) {
        return throwError(() => error);
      }
      if (isSilentUrl && (isAuthError || isNetworkError)) {
        return throwError(() => error);
      }
      const errorMsg = error.error?.message || 'An unexpected error occurred. Please try again.';
      const finalMsg = Array.isArray(errorMsg) ? errorMsg[0] : errorMsg;
      showErrorToastOnce(message, finalMsg);
      return throwError(() => error);
    })
  );
};
