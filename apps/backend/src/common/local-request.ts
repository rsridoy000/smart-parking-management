// A request is direct-local only when it reaches the backend from this PC itself, never through a proxy.
const LOOPBACK_IPS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

// Any forwarded header means a proxy (frontend, tunnel or LAN client) touched the request, so it is not the tunnel script.
// A browser form/fetch always sends Origin (and fetch metadata); the tunnel script sends neither.
const BROWSER_HEADERS = [
  'origin',
  'referer',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest',
];

const FORWARDED_HEADERS = [
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'x-forwarded-port',
  'forwarded',
  'x-real-ip',
  'cf-connecting-ip',
  'true-client-ip',
];

export interface LocalRequestLike {
  ip?: string;
  socket?: { remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
}

export function isDirectLoopbackRequest(req: LocalRequestLike): boolean {
  const headers = req.headers ?? {};
  for (const name of [...FORWARDED_HEADERS, ...BROWSER_HEADERS]) {
    const value = headers[name];
    if (Array.isArray(value) ? value.some((v) => v.trim()) : value?.trim()) {
      return false;
    }
  }
  const remote = req.socket?.remoteAddress || '';
  return LOOPBACK_IPS.includes(req.ip || '') && LOOPBACK_IPS.includes(remote);
}
