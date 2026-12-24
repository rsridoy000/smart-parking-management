#!/usr/bin/env bash
# Free public URL for QR pass scans outside the LAN: tunnel the frontend port only.
# The frontend calls same-origin /api, and the Angular proxy forwards it to the backend.
# The tunnel URL is saved to the backend automatically, so new QR codes scan from any network with no manual URL entry.
set -uo pipefail
PORT="${FRONTEND_PORT:-4200}"
BACKEND_PORT="${BACKEND_PORT:-3001}"
if ! command -v cloudflared >/dev/null 2>&1; then
  echo "cloudflared is not installed. Install it first: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"
  exit 1
fi
LOG_FILE="$(mktemp /tmp/sp-tunnel-XXXXXX.log)"
echo "Starting tunnel for http://localhost:${PORT} ..."
cloudflared tunnel --url "http://localhost:${PORT}" >"$LOG_FILE" 2>&1 &
TUNNEL_PID=$!
trap 'kill "$TUNNEL_PID" 2>/dev/null; rm -f "$LOG_FILE"' EXIT INT TERM

URL=""
for _ in $(seq 1 60); do
  URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG_FILE" | head -1 || true)"
  [ -n "$URL" ] && break
  kill -0 "$TUNNEL_PID" 2>/dev/null || break
  sleep 1
done

if [ -z "$URL" ]; then
  echo "Tunnel URL paowa jay nai. cloudflared log:"
  cat "$LOG_FILE"
  exit 1
fi

echo "Tunnel URL: $URL"
# Save to the backend (loopback-only endpoint) so every device builds QR codes with this origin.
if curl -s -f -X POST "http://localhost:${BACKEND_PORT}/api/parking/public-origin/local" \
    -H 'Content-Type: application/json' \
    -d "{\"origin\":\"$URL\"}" >/dev/null; then
  echo "Saved to backend. Notun QR scan korlei phone je kono network theke invoice/pass dekhabe."
else
  echo "WARNING: backend-e save holo na (backend cholche kina check korun: http://localhost:${BACKEND_PORT}/api/health)."
  echo "Tunnel cholche, kintu QR ekhono purano origin use korte pare."
fi
echo "Tunnel bondho korte Ctrl+C. Restart hole notun URL auto save hobe."
wait "$TUNNEL_PID"
