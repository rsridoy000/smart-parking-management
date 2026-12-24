# Smart Parking Management — Architecture

> Last updated: 2026-12-12. Full detail: `PROJECT_ARCHITECTURE_AND_STATUS.md`
> in the project root. Run/test commands: `README.md`.

## System Overview

```
                    ┌─────────────────────────────┐
                    │      Angular 20 Frontend     │
                    │   (one SPA, all 4 roles)     │
                    │        port 4200             │
                    └─────────────┬───────────────┘
                                  │ HTTP (JWT in HttpOnly cookies)
                    ┌─────────────▼───────────────┐
                    │      NestJS 11 Backend       │
                    │     REST API, /api prefix    │
                    │        port 3001             │
                    └─────────────┬───────────────┘
                                  │ raw pg queries (parameterized)
                    ┌─────────────▼───────────────┐
                    │     PostgreSQL Database      │
                    │  schema: apps/backend/       │
                    │  database/schema.sql         │
                    └─────────────────────────────┘

        libs/shared-types is imported by BOTH sides:
        UserRole, the permission registry, the password policy.
```

## Roles and Permissions

Access is controlled by **permission codes** (`dashboard.view`,
`packages.manage`, `payments.view`, ...), defined once in
`libs/shared-types/src/permissions.ts` as a code-keyed registry:
each code names its component, the roles that hold it, and a description.

- **Frontend:** menus, dashboard cards and buttons hide by permission code;
  `permissionGuard` blocks a route whose code the role does not hold
  (fail-closed: a route with no known code stays closed).
- **Backend:** two global guards run on every route — `JwtAuthGuard`
  (who are you?) then `PermissionsGuard` (may your role do this?).
  Handlers declare their code with `@Permissions('...')`; a handler with
  no code is denied to everyone (default-deny). Only `@Public()` routes
  (login, refresh, logout, health, forgot/reset password, verify-email)
  skip the guards. Denied requests are written to `audit_logs`.

```
Super Admin   full control; creates/manages owners; sees every owner's staff
Owner         own lots; manages own managers + guards; packages; refund decisions
Manager       day-to-day operations; manages guards; views payments
Security Guard gate entry/exit, member registration + renewal; no payments,
              no package editing, no staff management
```

There is **one dashboard** for all roles
(`features/dashboard/super-admin-dashboard.component.ts`); sections and
cards show or hide by permission code. Every role lands on the dashboard
after login.

## Frontend Architecture

- **Angular 20 standalone components + signals**, NG-ZORRO UI, SCSS.
- **Feature pages are top-level** under `src/app/features/`:
  `auth`, `dashboard`, `entry-exit`, `packages`, `parking-area`,
  `pass-view`, `payment-history`, `records`, `registration`,
  `reports-analytics`, `settings`, `subscriptions`, and `super-admin/`
  (owners/manager/security management).
- **Staff management is one shared component**
  (`features/super-admin/staff-management/` + `staff-management.config.ts`);
  the owners/manager/security pages are thin wrappers that configure it.
- `src/app/core/` holds auth, guards (`auth`, `permission`, `role`),
  interceptors, the main layout and services; `src/app/shared/` holds the
  header, sidebar and other shared components. The header search finds
  members, vehicles, tokens and pages.
- **Live API sections:** login/session, user management, packages.
  **Still browser-local** (`localStorage` + `mock-data/`): registration,
  subscriptions, entry/exit records, payment history, dashboard figures —
  database wiring for these comes later.

## Backend Architecture

- **NestJS 11**, global `/api` prefix, port 3001, Helmet + CORS,
  rate-limited login, DTO validation (`class-validator`).
- Modules under `apps/backend/src/`: `auth`, `user-management`, `packages`,
  `parking`, `refunds`, `registrations`, `entry-exit`, `payments`,
  `dashboard`, `member`, `health`, plus `common/` (guards, decorators,
  permissions) and `database/` (`DatabaseService`, `UsersRepository`;
  `ParkingRepository` lives with the parking module).
- **Database-wired:** auth, user-management, packages, parking
  slots/zones, refunds. **Stubs for now** (endpoints exist, no DB writes):
  registrations, entry-exit, payments, dashboard, member invoice.
- Sessions: access cookie 15 minutes; refresh token 7 days
  (Remember Me: 30 days); logout revokes tokens server-side
  (`revoked_tokens` table). Email verification is currently off —
  admin-created accounts are verified directly.
- Emails and usernames are always stored trimmed and lowercase, and
  duplicate username/email is rejected on create and edit alike.

## Database

PostgreSQL, one schema file (`apps/backend/database/schema.sql`, 13 tables):
`users`, `floors`, `zones`, `packages`, `registrations`,
`slot_allocations`, `entry_exit_logs`, `payments`, `refund_requests`,
`audit_logs`, `revoked_tokens`, `email_verification_tokens`,
`password_reset_tokens`. No ORM — parameterized raw SQL through
repositories.

## Tests

Node's built-in test runner, no extra dependencies:

- `libs/shared-types/test/` — permission registry + password policy.
- `apps/backend/test/` — backend password policy, permission guard rules,
  email/username lowercase + duplicate check.

Run everything from the project root with `npm test`.
