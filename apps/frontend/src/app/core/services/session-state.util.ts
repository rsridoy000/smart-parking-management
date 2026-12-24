import type { NzMessageService } from 'ng-zorro-antd/message';

// One event clears every user-scoped cache, so services never import each other in a circle.
export const SESSION_CLEAR_EVENT = 'sp:logout';

// Member/vehicle-bearing keys only; slot structure, building name and login preference stay.
const USER_SCOPED_STORAGE_KEYS = [
  'smart_parking_vehicles',
  'smart_parking_vehicles_v5',
  'smart_parking_physical_allocations_v5',
  'smart_parking_zone_allocations_v8',
];

// Bumped on every session clear; a refresh started before logout must never write its result after.
let generation = 0;
export function sessionGeneration(): number {
  return generation;
}

export function onSessionClear(clear: () => void): void {
  if (typeof window !== 'undefined') {
    window.addEventListener(SESSION_CLEAR_EVENT, clear);
  }
}

export function emitSessionClear(): void {
  generation += 1;
  if (typeof window === 'undefined') return;
  try {
    for (const key of USER_SCOPED_STORAGE_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Storage may be unavailable; in-memory caches still clear below.
  }
  window.dispatchEvent(new Event(SESSION_CLEAR_EVENT));
}

const recentToasts = new Map<string, number>();

// The same failure from the interceptor and a service must toast only once.
export function showErrorToastOnce(
  message: NzMessageService,
  text: string,
  status = 0,
): void {
  const key = `${status}:${text}`;
  const now = Date.now();
  if (now - (recentToasts.get(key) ?? 0) < 2500) return;
  recentToasts.set(key, now);
  message.error(text);
}

export function reportRefreshFailure(
  message: NzMessageService,
  error: unknown,
  hadData: boolean,
): void {
  const status = (error as { status?: number })?.status ?? 0;
  // Before login there is nothing stale to warn about, so stay silent.
  if (!hadData && (status === 401 || status === 403)) return;
  showErrorToastOnce(
    message,
    'Data refresh failed — showing previous data. Please check the connection and try again.',
    status,
  );
}
