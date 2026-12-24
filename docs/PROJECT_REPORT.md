# Smart Parking Management System — Project Report

**Last Updated:** 2026-12-12  
**Stack:** Angular 20 (Standalone + Signals + NG-ZORRO + Tailwind CSS) · NestJS 11 · PostgreSQL (`pg`)

---

## 1. Frontend — Completed Work

### Architecture & Routing
- **Unified Dashboard:** Consolidated all 4 roles (`super-admin`, `owner`, `manager`, `guard`) into a single `SuperAdminDashboardComponent` controlled by `RoleService` and permission checks.
- **Clean Route Structure (`app.routes.ts`):**
  - `/dashboard`, `/package` (with `/packages` redirect), `/parking-area`, `/entry-exit`, `/subscriptions`, `/records`, `/payments`, `/reports`, `/settings`, `/pass`.
  - **5-Step Vehicle Registration URLs:** `/registration` → `/registration/package` → `/registration/summary` → `/registration/payment` → `/member/invoice`.
  - **Role-Scoped Management Sections:** Separate URLs per role (`/super-admin/owner-management`, `/super-admin/manager-management`, `/owner/manager-management`, `/super-admin/guard-management`, `/owner/guard-management`, `/manager/guard-management`).
- **Performance Optimization:** Removed `PreloadAllModules`, eagerly loaded `MainLayoutComponent`, and bypassed full-screen blocking loader on background `GET` requests so sidebar navigation and reloads stay fast.

### Security & Interceptors
- **Route Guards:** `authGuard` and unified `permissionGuard` (mapped to `@smart-parking/shared-types`, with role-prefix isolation for role-split management paths).
- **HTTP Interceptors:**
  - `errorInterceptor`: Global error toast handler (skips silent auth checks).
  - `authInterceptor`: Sends `HttpOnly` cookies (`withCredentials: true`) and automatically refreshes expired access tokens on `401` via `/api/auth/refresh` (single-flight retry).
  - `loadingInterceptor`: Shows global loader only for non-GET mutations.
- **Authentication entry:** Normal login page only, backed by real backend `/api/auth/login` credentials; changing account requires signing out and signing in with that account's credentials.

### Core Features & UI
- **Parking Area (`ParkingAreaComponent` & `ParkingSlotService`):** Multi-floor/zone/slot grid with Left | Road | Right layout, vehicle unit sizes, trailing Monthly Reserved slots, and full slot exit/sync.
- **Staff & Owner Management:** Shared `StaffManagementComponent` reused by both Manager Management and Guard Management; profile photos (`avatarUrl`) synced across all roles; plaintext password display removed (`bcrypt`-hashed only).
- **Registration, Invoice & PDF Export:** 5-step registration with `POST /api/member/invoice` integration, unified single-page print layout, `html2canvas` PDF vertical alignment fixes, and strict BD 11-digit phone validation (`^01[3-9]\d{8}$`).

---

## 2. Frontend — Gaps & Known Issues (Bad Report)

1. **Client-Side / `localStorage` Persistence:** Parking Area, Entry/Exit logs, and Payment History still rely primarily on `localStorage` instead of live PostgreSQL APIs (`MockDataService` has been completely removed).
2. **Standalone Payment History Page:** `PaymentHistoryComponent` still needs full backend-driven filtering and reporting.
3. **Build Warnings:** `ng build` emits CommonJS optimization bailout warnings from `canvg` (via `jspdf`) and Sass `@import` deprecation warnings for Tailwind.

---

## 3. Backend — Completed Work

### Security & Authentication
- **Strict Environment Config:** `JWT_SECRET` is required at startup (`>= 32` characters, no insecure fallback).
- **Authentication (`AuthController`, `AuthService`):**
  - `bcrypt` password hashing only (legacy `display_password` column dropped from `schema.sql`).
  - `HttpOnly` Cookie JWT (`sp_token` 15m) + signed JWT Refresh Token (`sp_refresh_token` 7d / 30d Remember Me).
  - DB-backed login lockout (`failed_attempts`, `locked_until` — 20 failed attempts → 1-minute lock with decay).
  - DB-backed `revoked_tokens` (JTI blacklist on logout), `audit_logs`, and `password_reset_tokens` (SHA-256 hashed OTP).
- **Global Security Middleware (`main.ts`):** `helmet`, strict CORS (`credentials: true`), `cookie-parser`, `express-rate-limit`, and global `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`).

### Authorization & Data Isolation
- **Global Default-Deny Guards (`app.module.ts`, `permissions.ts`):** `JwtAuthGuard` and `PermissionsGuard` run globally; routes without `@Public()` require authentication and an explicit `@Permissions(...)` code, logging `403` denials to `audit_logs`.
- **Role-Based Data Hiding (`UserManagementController`, `UsersRepository`):**
  - `super-admin` views all owners and staff; `owner` only views/manages their own property and staff; `manager` only views/manages their assigned owner's staff (`assertStaffScope`).
  - `sync-profile` enforces `caller.sub` for non-super-admins and blocks password changes (passwords change only via `POST /api/auth/change-password` with current password check).
- **Validation:** Unified BD 11-digit mobile validation (`^01[3-9]\d{8}$`) across DTOs (`user-management.dto.ts`, `member.controller.ts`, `registrations.controller.ts`).

### Database (`apps/backend/database/schema.sql`)
- Clean, column-aligned 13-table PostgreSQL schema (`users`, `floors`, `zones`, `packages`, `registrations`, `slot_allocations`, `entry_exit_logs`, `payments`, `refund_requests`, `audit_logs`, `revoked_tokens`, `email_verification_tokens`, `password_reset_tokens`) with triggers, partial unique indexes, and idempotent `ALTER TABLE` migrations.

---

## 4. Backend — Gaps & Known Issues (Bad Report)

1. **Stub / In-Memory Feature Controllers:** `EntryExitController` and `DashboardController` are permission-guarded, but are not yet backed by full PostgreSQL repositories (unlike `Auth`, `UserManagement`, `Member`, `Packages`, `Payments`, `Refunds`, and `Parking` repositories). *(Removed redundant `registrations/` folder; consolidated under `member/`.)*
2. **Email / SMTP Not Connected:** `forgot-password` OTP and email verification simulate OTP delivery in server logs (`[OTP SIMULATION]`) rather than sending real emails.
3. **No Automated Test Suite Run:** End-to-end API/integration test coverage (unit + e2e specs) is not yet automated across all modules.

---

## 5. Upcoming Tasks (Roadmap)

1. **Full PostgreSQL Integration for Remaining Modules:** Create dedicated repositories (`EntryExitRepository`, `PaymentRepository`) and connect them to frontend services, replacing remaining `localStorage` usage.
2. **Complete Payment History & Analytics:** Wire `/payments` and `/reports` to live PostgreSQL queries with date/method/owner filters.
3. **SMTP / Email Integration:** Connect a real mail provider (e.g. Nodemailer / SMTP) for forgot-password OTP and email verification.
4. **Automated Testing:** Add Jest unit/e2e tests for `AuthService`, `PermissionsGuard`, `UserManagementController`, and core frontend flows.
