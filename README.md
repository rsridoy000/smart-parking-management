# Smart Parking Management System

**Live demo:** https://smart-parking-management-indol.vercel.app/

**Demo login (Owner):**

- Username: `ridoy_owner`
- Password: `Sorry Bro 012`

A parking management system for multi-floor parking lots: member registration,
subscriptions, entry/exit at the gate, packages, payments and refunds — with
four staff roles (Super Admin, Owner, Manager, Security Guard) controlled by
one shared permission system.

- **Frontend:** Angular 20 (standalone components + signals, NG-ZORRO, SCSS)
- **Backend:** NestJS 11 (REST API, JWT in HttpOnly cookies, raw `pg` queries)
- **Database:** PostgreSQL (schema: `apps/backend/database/schema.sql`)
- **Shared code:** `libs/shared-types` — user roles, the permission registry
  and the password policy, used by both frontend and backend so they can
  never drift apart.

## Getting Started

Install once from the project root (npm workspaces cover every app and lib):

```bash
npm install
```

Run backend + frontend together:

```bash
npm run dev
```

- Frontend: http://localhost:4200
- Backend API: http://localhost:3001/api (health check: `/api/health`)

Other run commands (from the project root):

| Command | What it does |
|---------|--------------|
| `npm run dev` | Backend + frontend together |
| `npm run backend:dev` | Backend only, watch mode (restarts on change) |
| `npm run backend` | Backend only, no watch |
| `npm run frontend` | Frontend only (`ng serve`, port 4200) |
| `npm run backend:build` | Build shared-types + backend |
| `npm run frontend:build` | Build the frontend |
| `npm run tunnel` | Free public URL (cloudflared) for QR pass scans outside the LAN |

### QR pass public URL (outside Wi-Fi)

1. Run `npm run dev`, then in a second terminal run `npm run tunnel`
   (needs `cloudflared` installed once).
2. Open the printed `https://....trycloudflare.com` URL once in the browser —
   the app saves that origin automatically, and new QR codes use it.
   Or paste the URL with the **Public URL (QR)** button on the registration
   invoice screen.
3. Customers on mobile data can then scan the QR; the pass page loads from
   the tunnel origin and calls same-origin `/api` through the frontend proxy.

Quick-tunnel URLs change on every restart, so re-open the new URL (or paste it
again) before issuing new passes.

The backend reads its database connection and JWT secret from
`apps/backend/.env` (never commit that file).

## Tests

```bash
npm test              # shared-types tests + backend tests
npm run backend:test  # backend tests only (builds first, then node:test)
```

- `libs/shared-types/test/` — permission registry and password policy.
- `apps/backend/test/` — backend password policy, the permission guard
  (e.g. guard has no `payments.view`, manager has no `packages.manage`),
  and email/username lowercase + duplicate-check logic.

Both suites use Node's built-in test runner — no extra test dependencies.

## Roles and Permissions

One dashboard for all four roles; what each role sees and can do is decided
by **permission codes** (like `dashboard.view`, `packages.manage`,
`payments.view`) from the single registry in
`libs/shared-types/src/permissions.ts`:

- The **frontend** hides menus, cards and buttons the role has no code for,
  and the route guard blocks direct URLs without the code.
- The **backend** enforces the same codes on every route
  (`@Permissions('...')` + a global guard). A route with no code assigned
  stays closed to everyone (default-deny); only `@Public()` routes
  (login, refresh, logout, health, password reset) skip the guards.

| Role | Summary |
|------|---------|
| **Super Admin** | Full system control; creates and manages owners |
| **Owner** | Owns parking lots; manages own managers and guards, packages, refunds |
| **Manager** | Day-to-day operations; manages guards, views payments |
| **Security Guard** | Gate entry/exit, member registration and renewal; no payment history, no package editing |

## Project Structure

```
Smart Parking Management/
├── apps/
│   ├── frontend/            # Angular 20 app (port 4200)
│   │   └── src/app/
│   │       ├── core/        # auth, guards, interceptors, layouts, services
│   │       ├── features/    # top-level feature pages (dashboard, entry-exit,
│   │       │                #   registration, packages, parking-area, ...)
│   │       ├── shared/      # header, sidebar and other shared components
│   │       └── mock-data/   # demo/fallback data for not-yet-wired sections
│   └── backend/             # NestJS API (port 3001, /api prefix)
│       ├── src/             # auth, user-management, packages, parking,
│       │                    #   refunds, registrations, entry-exit, ...
│       └── database/
│           └── schema.sql   # PostgreSQL schema (13 tables)
├── libs/
│   └── shared-types/        # roles, permission registry, password policy
├── docs/                    # architecture overview, progress log, reports
├── PROJECT_ARCHITECTURE_AND_STATUS.md
└── README.md
```

Staff management pages (owners / managers / guards) share one component:
`apps/frontend/src/app/features/super-admin/staff-management/`, configured
per role by the thin wrappers next to it.

## Current Status

**Live on the backend + PostgreSQL:**

- Login / session (access cookie 15 min, refresh 7 days, Remember Me 30 days),
  logout with server-side token revocation, forgot/reset password
- User management (owners, managers, guards) with duplicate username/email
  protection — emails and usernames are always stored trimmed and lowercase
- Packages, parking slots/zones, refund requests (request + approve/reject)
- Permission-code access control on frontend and backend

**Still frontend-local (database wiring comes later):**

- Vehicle registration, subscriptions, entry/exit records, payment history
  and dashboard figures run on browser `localStorage` + mock data; the
  matching backend endpoints exist but are stubs for now.
- Member invoice PDF is generated in the browser; the backend
  `POST /api/member/invoice` endpoint does not save to the database yet.

Email verification is currently **off**: admin-created accounts are verified
directly and can log in right away.

## More Documentation

- `PROJECT_ARCHITECTURE_AND_STATUS.md` — full architecture, business logic
  and status report
- `docs/architecture/overview.md` — short architecture overview
- `docs/PROGRESS.md` — dated progress log
