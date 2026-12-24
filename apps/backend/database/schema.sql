-- =============================================================================
-- SMART PARKING MANAGEMENT SYSTEM
-- PostgreSQL Database Schema
-- 14 TABLES + SEARCH INDEXES
-- =========================================================
-- KEY LEGEND (Human-Readable Guide):
--   [PK]               = Primary Key (unique ID of each row)
--   [FK -> table(col)] = Foreign Key linking to another table
--   [UQ]               = Unique value (no duplicates allowed)
-- =========================================================
-- Table of contents (prottek section-e table + tar index):
--   01. users                    (login, lockout, MFA, session version)
--   02. floors                   (owner-er floor)
--   03. zones                    (floor-er parking zone + slot range)
--   04. packages                 (Daily / Monthly package)
--   05. registrations            (customer vehicle registration)
--   06. slot_allocations         (slot-e vehicle allocation)
--   07. entry_exit_logs          (gate entry / exit)
--   08. payments                 (registration-er payment)
--   09. refund_requests          (payment refund)
--   10. audit_logs               (sob guruttopurno kajer audit trail)
--   11. revoked_tokens           (logout / token revoke — JTI blacklist)
--   12. password_reset_tokens    (forgot-password OTP — shudhu hash)
--   13. parking_settings         (parking area settings, owner onujayi)
--   14. invoices                 (registration invoice)
-- Email verification off: is_email_verified default TRUE, kono verify route nai.
-- Tarpor: BACKFILL / MIGRATION (purono DB-r jonno ALTER) ->
-- SEARCH INDEXES -> ANALYZE.
-- Niyom: plain password kokhono store hoy na — shudhu password_hash
-- (bcrypt). `display_password` column thakle drop kora hoy (niche dekho).
-- =========================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- =========================================================
-- 01. USERS
-- =========================================================
-- Prottek login-identity ekhanei: super-admin / owner / manager /
-- guard. owner_id diye manager/guard kar owner-er staff ta bojha jay.
-- password_hash chara kono password column nei.

CREATE TABLE IF NOT EXISTS users (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    owner_code            VARCHAR(20)     UNIQUE NULL,
    staff_code            VARCHAR(20)     UNIQUE NULL,
    owner_id              UUID            NULL REFERENCES users (id) ON DELETE RESTRICT,
    role                  VARCHAR(20)     NOT NULL CHECK (
        role IN (
            'super-admin',
            'owner',
            'manager',
            'guard'
        )
    ),
    username              VARCHAR(30)     NOT NULL UNIQUE,
    email                 VARCHAR(100)    NOT NULL UNIQUE,
    full_name             VARCHAR(100)    NOT NULL,
    phone                 VARCHAR(14)     NULL,
    password_hash         TEXT            NOT NULL,
    building_name         VARCHAR(150)    NULL,
    avatar_color          VARCHAR(20)     NOT NULL DEFAULT '#0891b2',
    avatar_url            TEXT            NULL,
    bio                   TEXT            NULL,
    -- Settings page preferences: saved per user, restored on reload/login.
    notification_sms      BOOLEAN         NOT NULL DEFAULT TRUE,
    notification_email    BOOLEAN         NOT NULL DEFAULT TRUE,
    sound_alerts          BOOLEAN         NOT NULL DEFAULT TRUE,
    auto_print_receipt    BOOLEAN         NOT NULL DEFAULT FALSE,
    is_email_verified     BOOLEAN         NOT NULL DEFAULT TRUE,
    -- Login lockout (DB-backed, tai restart/reboot-e clear hoy na):
    -- failed_attempts = porpor bhul login-er sonkha, locked_until =

    failed_attempts       INT             NOT NULL DEFAULT 0,
    locked_until          TIMESTAMPTZ     NULL,
    -- Session version: password change / refresh-token reuse-e bare,
    -- tai age issue kora sob token ekbare ochol hoye jay.
    token_version         INT             NOT NULL DEFAULT 0,
    status                VARCHAR(10)     NOT NULL DEFAULT 'active' CHECK (
        status IN ('active', 'inactive')
    ),
    note                  TEXT            NULL,
    created_by            UUID            NULL REFERENCES users (id) ON DELETE SET NULL,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE SEQUENCE IF NOT EXISTS owner_code_seq START
WITH
    1 INCREMENT BY 1;

CREATE SEQUENCE IF NOT EXISTS manager_code_seq START
WITH
    1 INCREMENT BY 1;

CREATE SEQUENCE IF NOT EXISTS guard_code_seq START
WITH
    1 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION generate_user_codes()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.role = 'owner' AND NEW.owner_code IS NULL THEN
        NEW.owner_code := 'W-' || LPAD(nextval('owner_code_seq')::TEXT, 3, '0');
    ELSIF NEW.role = 'manager' AND NEW.staff_code IS NULL THEN
        NEW.staff_code := 'M-' || LPAD(nextval('manager_code_seq')::TEXT, 3, '0');
    ELSIF NEW.role = 'guard' AND NEW.staff_code IS NULL THEN
        NEW.staff_code := 'G-' || LPAD(nextval('guard_code_seq')::TEXT, 3, '0');
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS owner_code_trigger ON users;

DROP TRIGGER IF EXISTS user_code_trigger ON users;

CREATE TRIGGER user_code_trigger
BEFORE INSERT ON users
FOR EACH ROW
EXECUTE FUNCTION generate_user_codes();

-- =========================================================
-- 02. FLOORS
-- =========================================================
-- Owner-er building-er floor (B1, Ground, Level 1 ...).

CREATE TABLE IF NOT EXISTS floors (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    owner_id              UUID            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    name                  VARCHAR(80)     NOT NULL,
    floor_order           INTEGER         NOT NULL DEFAULT 0 CHECK (floor_order >= 0),
    is_default            BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_floors_owner_name UNIQUE (owner_id, name)
);

-- =========================================================
-- 03. ZONES
-- =========================================================
-- Floor-er bhitore zone (Zone A / B ...): slot range + kon vehicle
-- cholbe + maintenance / custom kina.

CREATE TABLE IF NOT EXISTS zones (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    floor_id              UUID            NOT NULL REFERENCES floors (id) ON DELETE RESTRICT,
    owner_id              UUID            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    name                  VARCHAR(80)     NOT NULL,
    code                  VARCHAR(10)     NOT NULL,
    total_slots           INTEGER         NOT NULL CHECK (total_slots > 0),
    allowed_vehicle_types TEXT            [] NOT NULL DEFAULT '{}',
    slot_ranges           JSONB           NOT NULL DEFAULT '[]'::jsonb CHECK (
        jsonb_typeof(slot_ranges) = 'array'
    ),
    is_maintenance        BOOLEAN         NOT NULL DEFAULT FALSE,
    is_custom             BOOLEAN         NOT NULL DEFAULT FALSE,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_zones_floor_code UNIQUE (floor_id, code)
);

-- =========================================================
-- 04. PACKAGES
-- =========================================================
-- Package pricing matches packages.service.ts: daily and monthly price plus discount.
CREATE TABLE IF NOT EXISTS packages (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    owner_id              UUID            NULL REFERENCES users (id) ON DELETE RESTRICT,
    package_name          VARCHAR(100)    NOT NULL,
    vehicle_type          VARCHAR(40)     NOT NULL,
    daily_price           NUMERIC(10, 2)  NOT NULL DEFAULT 0 CHECK (daily_price >= 0),
    monthly_price         NUMERIC(10, 2)  NOT NULL DEFAULT 0 CHECK (monthly_price >= 0),
    discount_percent      NUMERIC(5, 2)   NOT NULL DEFAULT 0 CHECK (
        discount_percent >= 0
        AND discount_percent <= 100
    ),
    is_active             BOOLEAN         NOT NULL DEFAULT TRUE,
    description           TEXT            NULL,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- =========================================================
-- 05. REGISTRATIONS
-- =========================================================
-- Customer-er vehicle registration: token + QR, package, meyad,
-- assigned floor / zone / slot, status.

CREATE TABLE IF NOT EXISTS registrations (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    owner_id              UUID            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_by            UUID            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    serial_no             BIGINT          NOT NULL CHECK (serial_no > 0),
    token                 VARCHAR(30)     NOT NULL UNIQUE,
    customer_name         VARCHAR(100)    NOT NULL,
    mobile_number         VARCHAR(14)     NOT NULL,
    vehicle_number        VARCHAR(40)     NOT NULL,
    vehicle_type          VARCHAR(40)     NOT NULL,
    vehicle_model         VARCHAR(100)    NULL,
    other_type_detail     VARCHAR(60)     NULL,
    package_id            UUID            NULL REFERENCES packages (id) ON DELETE RESTRICT, -- [FK -> packages(id)]
    package_type          VARCHAR(10)     NOT NULL CHECK (
        package_type IN ('Daily', 'Monthly')
    ),
    package_price         NUMERIC(10, 2)  NOT NULL CHECK (package_price >= 0),
    duration_days         INTEGER         NOT NULL CHECK (duration_days > 0),
    start_date            TIMESTAMPTZ     NOT NULL,
    end_date              TIMESTAMPTZ     NOT NULL,
    assigned_floor_id     UUID            NULL REFERENCES floors (id) ON DELETE SET NULL,
    assigned_zone_id      UUID            NULL REFERENCES zones (id) ON DELETE SET NULL,
    assigned_slot         VARCHAR(30)     NULL,
    qr_code_data          TEXT            NULL,
    status                VARCHAR(12)     NOT NULL DEFAULT 'Active' CHECK (
        status IN (
            'Active',
            'Expired',
            'Exited',
            'Cancelled'
        )
    ),
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_registrations_owner_serial UNIQUE (owner_id, serial_no),
    CONSTRAINT chk_registration_dates CHECK (end_date > start_date)
);

-- =========================================================
-- 06. SLOT ALLOCATIONS
-- =========================================================
-- Kon registration kon zone-er kon slot-e bosheche (OCCUPIED /
-- RELEASED / RESERVED / MAINTENANCE). Ekti registration-e ekti
-- active slot-e thakte pare (niche partial unique index dekho).

CREATE TABLE IF NOT EXISTS slot_allocations (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    owner_id              UUID            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    zone_id               UUID            NOT NULL REFERENCES zones (id) ON DELETE RESTRICT,
    registration_id       UUID            NULL REFERENCES registrations (id) ON DELETE SET NULL,
    slot_code             VARCHAR(30)     NOT NULL,
    vehicle_number        VARCHAR(40)     NOT NULL,
    vehicle_type          VARCHAR(40)     NOT NULL,
    start_unit            INTEGER         NOT NULL CHECK (start_unit > 0),
    unit_span             INTEGER         NOT NULL DEFAULT 1 CHECK (unit_span > 0),
    sub_slot              VARCHAR(5)      NOT NULL DEFAULT 'FULL' CHECK (
        sub_slot IN ('FULL', 'A', 'B', 'C')
    ),
    status                VARCHAR(15)     NOT NULL DEFAULT 'OCCUPIED' CHECK (
        status IN (
            'OCCUPIED',
            'RELEASED',
            'RESERVED',
            'MAINTENANCE'
        )
    ),
    allocated_at          TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    released_at           TIMESTAMPTZ     NULL,
    token                 VARCHAR(40)     NULL,
    driver_name           VARCHAR(120)    NULL,
    customer_name         VARCHAR(120)    NULL,
    is_monthly            BOOLEAN         NOT NULL DEFAULT FALSE,
    vehicle_icon          VARCHAR(60)     NULL
);

-- =========================================================
-- 07. ENTRY EXIT LOGS
-- =========================================================
-- Gate diye dhoka / berono: Parked obosthay exit_time NULL thake,
-- Exited hole exit_time baddhotamulok (niche CHECK dekho).

CREATE TABLE IF NOT EXISTS entry_exit_logs (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    registration_id       UUID            NULL REFERENCES registrations (id) ON DELETE SET NULL,
    owner_id              UUID            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    token                 VARCHAR(30)     NOT NULL,
    vehicle_number        VARCHAR(40)     NOT NULL,
    vehicle_type          VARCHAR(40)     NOT NULL,
    package_type          VARCHAR(10)     NOT NULL CHECK (
        package_type IN ('Daily', 'Monthly')
    ),
    floor_name            VARCHAR(80)     NULL,
    zone_name             VARCHAR(80)     NULL,
    slot_code             VARCHAR(30)     NULL,
    entry_time            TIMESTAMPTZ     NOT NULL DEFAULT NOW(),
    exit_time             TIMESTAMPTZ     NULL,
    status                VARCHAR(10)     NOT NULL DEFAULT 'Parked' CHECK (
        status IN ('Parked', 'Exited')
    ),
    entry_by              UUID            NULL REFERENCES users (id) ON DELETE SET NULL,
    exit_by               UUID            NULL REFERENCES users (id) ON DELETE SET NULL,
    record_amount         NUMERIC(10, 2)  NULL,
    CONSTRAINT chk_entry_exit_time CHECK (
        (
            status = 'Parked'
            AND exit_time IS NULL
        )
        OR (
            status = 'Exited'
            AND exit_time IS NOT NULL
        )
    )
);

-- =========================================================
-- 08. PAYMENTS (NO PENDING PAYMENT OPTION)
-- =========================================================
-- Registration-er payment: Cash / bKash / Nagad / Rocket. Payment
-- holei status Paid — Pending option nei.

CREATE TABLE IF NOT EXISTS payments (
    id              UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    registration_id UUID           NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
    owner_id        UUID           NOT NULL REFERENCES users(id)         ON DELETE RESTRICT,
    token           VARCHAR(30)    NOT NULL,
    customer_name   VARCHAR(100)   NOT NULL,
    vehicle_number  VARCHAR(40)    NOT NULL,
    package_type    VARCHAR(10)    NOT NULL
        CHECK (package_type IN ('Daily', 'Monthly')),
    amount          NUMERIC(10, 2) NOT NULL
        CHECK (amount > 0),
    payment_method  VARCHAR(10)    NOT NULL
        CHECK (payment_method IN ('Cash', 'bKash', 'Nagad', 'Rocket')),
    transaction_id  VARCHAR(100)   NULL UNIQUE,
    payment_status  VARCHAR(12)    NOT NULL DEFAULT 'Paid'
        CHECK (payment_status IN ('Paid', 'Failed', 'Refunded')),
    collected_by    UUID           NULL REFERENCES users(id) ON DELETE SET NULL,
    paid_at         TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

-- =========================================================
-- 08B. INVOICES
-- =========================================================
-- Registration/Renew holei invoice PostgreSQL-e save hoy,
-- jate QR code scan korle database theke verify & download kora jay.

CREATE TABLE IF NOT EXISTS invoices (
    id              UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_no      VARCHAR(40)    NOT NULL UNIQUE,
    registration_id UUID           NULL REFERENCES registrations(id) ON DELETE SET NULL,
    owner_id        UUID           NULL REFERENCES users(id)         ON DELETE SET NULL,
    token           VARCHAR(30)    NOT NULL,
    customer_name   VARCHAR(100)   NOT NULL,
    mobile_number   VARCHAR(20)    NOT NULL,
    vehicle_number  VARCHAR(40)    NOT NULL,
    vehicle_type    VARCHAR(40)    NOT NULL,
    package_type    VARCHAR(10)    NOT NULL CHECK (package_type IN ('Daily', 'Monthly')),
    duration_days   INTEGER        NOT NULL DEFAULT 1,
    amount          NUMERIC(10, 2) NOT NULL DEFAULT 0,
    payment_method  VARCHAR(10)    NOT NULL DEFAULT 'Cash',
    transaction_id  VARCHAR(100)   NULL,
    assigned_slot   VARCHAR(30)    NULL,
    issued_by       UUID           NULL REFERENCES users(id)         ON DELETE SET NULL,
    issued_at       TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_token ON invoices (token);
CREATE INDEX IF NOT EXISTS idx_invoices_registration_id ON invoices (registration_id);

-- =========================================================
-- 09. REFUND REQUESTS
-- =========================================================
-- Payment-er refund abedon: Pending -> Approved -> Completed (payout), ba Rejected.

CREATE TABLE IF NOT EXISTS refund_requests (
    id              UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id      UUID           NOT NULL REFERENCES payments(id)      ON DELETE RESTRICT,
    registration_id UUID           NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
    owner_id        UUID           NOT NULL REFERENCES users(id)         ON DELETE RESTRICT,
    refund_amount   NUMERIC(10, 2) NOT NULL
        CHECK (refund_amount > 0),
    reason          TEXT           NOT NULL,
    status          VARCHAR(10)    NOT NULL DEFAULT 'Pending'
        CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Completed')),
    refund_method   VARCHAR(10)    NOT NULL DEFAULT 'Cash'
        CHECK (refund_method IN ('Cash', 'bKash', 'Nagad', 'Rocket')),
    payout_number   VARCHAR(14)    NULL,
    admin_notes     TEXT           NULL,
    requested_by    UUID           NOT NULL REFERENCES users(id)         ON DELETE RESTRICT,
    approved_by     UUID           NULL     REFERENCES users(id)         ON DELETE SET NULL,
    reviewed_at     TIMESTAMPTZ    NULL,
    disbursed_by    UUID           NULL     REFERENCES users(id)         ON DELETE SET NULL,
    disbursed_at    TIMESTAMPTZ    NULL,
    disbursal_trx_id VARCHAR(100)  NULL UNIQUE,
    disbursal_notes TEXT           NULL,
    created_at      TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

-- =========================================================
-- 10. AUDIT LOGS
-- =========================================================
-- Login / logout / user toiri / 
-- kajer hisab. details JSONB-te thake; password/OTP kokhono ekhane
-- lekha hoy na.

CREATE TABLE IF NOT EXISTS audit_logs (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    user_id               UUID            NULL REFERENCES users (id) ON DELETE SET NULL,
    action                VARCHAR(80)     NOT NULL,
    entity_type           VARCHAR(80)     NOT NULL,
    entity_id             VARCHAR(100)    NULL,
    details               JSONB           NOT NULL DEFAULT '{}'::jsonb,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

-- =========================================================
-- 11. REVOKED TOKENS (logout survives backend restart)
-- =========================================================
-- Logout revokes a token by its JTI. Rows expire on their own
-- (access 15 min / refresh 7 or 30 days), so the table stays small.
-- A token is revoked if a live row exists for its JTI.

CREATE TABLE IF NOT EXISTS revoked_tokens (
    jti                   VARCHAR(100)    PRIMARY KEY,
    token_type            VARCHAR(20)     NOT NULL DEFAULT 'access',
    user_id               UUID            NULL REFERENCES users (id) ON DELETE SET NULL,
    expires_at            TIMESTAMPTZ     NOT NULL,
    revoked_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_revoked_tokens_expires_at ON revoked_tokens (expires_at);

-- =========================================================
-- 12. PASSWORD RESET TOKENS (forgot-password OTP)
-- =========================================================
-- 2026-12-08 (security batch): forgot-password flow-er jonno.
-- Shudhu OTP-r SHA-256 hash store hoy — raw OTP kokhono DB-te jay na.
-- OTP 6 digit, meyad 10 min, single-use (used_at), ar 5 bar bhul
-- chesta korle token batil hoye jay (attempts). Notun OTP chaile
-- ager unused token batil hoye jay. Gmail/SMTP ekhon nei — OTP
-- server log-e [OTP SIMULATION] hishebe dekha jay.

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id                    UUID            PRIMARY KEY DEFAULT gen_random_uuid (),
    user_id               UUID            NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    otp_hash              VARCHAR(64)     NOT NULL,
    expires_at            TIMESTAMPTZ     NOT NULL,
    used_at               TIMESTAMPTZ     NULL,
    attempts              INT             NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON password_reset_tokens (user_id);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires_at ON password_reset_tokens (expires_at);

-- =========================================================
-- BACKFILL / MIGRATION (purono database-r jonno ALTER)
-- =========================================================
-- Notun DB-te CREATE TABLE-ei sob column thake; ei ALTER-gulo
-- shudhu 2026-12-08-er ager schema.sql diye banano DB-ke soman
-- kore. IF NOT EXISTS / IF EXISTS thakay barbar chalano nirapod.

-- 2026-12-15: parking settings (vehicle units, building name, maintenance, capacities)
CREATE TABLE IF NOT EXISTS parking_settings (
    owner_id   UUID        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    key        VARCHAR(60) NOT NULL,
    value      JSONB       NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (owner_id, key)
);

-- 2026-12-17: app-wide settings (QR public/tunnel origin, sob device ek value pabe)
CREATE TABLE IF NOT EXISTS app_settings (
    key        VARCHAR(60) PRIMARY KEY,
    value      JSONB       NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2026-12-15: parking-area zone allocation-er extra field (token/driver/monthly)
ALTER TABLE slot_allocations ADD COLUMN IF NOT EXISTS token VARCHAR(40) NULL;
ALTER TABLE slot_allocations ADD COLUMN IF NOT EXISTS driver_name VARCHAR(120) NULL;
ALTER TABLE slot_allocations ADD COLUMN IF NOT EXISTS customer_name VARCHAR(120) NULL;
ALTER TABLE slot_allocations ADD COLUMN IF NOT EXISTS is_monthly BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE slot_allocations ADD COLUMN IF NOT EXISTS vehicle_icon VARCHAR(60) NULL;

-- 2026-12-07: plain-text password kokhono store hoy na. Shudhu
-- password_hash (bcrypt) thake. Purono display_password column
-- thakle drop koro (bhitore thaka plaintext value-soho).
ALTER TABLE users DROP COLUMN IF EXISTS display_password;

ALTER TABLE users DROP COLUMN IF EXISTS mfa_enabled;

ALTER TABLE users DROP COLUMN IF EXISTS mfa_secret;

-- Email verification is off: new users are verified by default.
ALTER TABLE users
ADD COLUMN IF NOT EXISTS failed_attempts INT NOT NULL DEFAULT 0;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ NULL;

ALTER TABLE users
ADD COLUMN IF NOT EXISTS token_version INT NOT NULL DEFAULT 0;

ALTER TABLE users ALTER COLUMN is_email_verified SET DEFAULT TRUE;

-- 2026-12-17: login phone optional, tai purono DB-teo NULL allow (partial unique index niche).
ALTER TABLE users ALTER COLUMN phone DROP NOT NULL;

-- Allow registrations even if no specific package row was linked
ALTER TABLE registrations ALTER COLUMN package_id DROP NOT NULL;

-- 2026-12-14: refund payout DB-te thakbe (method/number/notes/trx) + Completed status.
-- Packages owner: old DBs may lack owner_id; NULL means a global package.
ALTER TABLE packages
ADD COLUMN IF NOT EXISTS owner_id UUID NULL REFERENCES users (id) ON DELETE RESTRICT;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS refund_method VARCHAR(10) NOT NULL DEFAULT 'Cash';
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS payout_number VARCHAR(14) NULL;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS admin_notes TEXT NULL;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ NULL;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS disbursed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS disbursed_at TIMESTAMPTZ NULL;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS disbursal_trx_id VARCHAR(100) NULL;
ALTER TABLE refund_requests ADD COLUMN IF NOT EXISTS disbursal_notes TEXT NULL;
ALTER TABLE refund_requests DROP CONSTRAINT IF EXISTS refund_requests_status_check;
ALTER TABLE refund_requests ADD CONSTRAINT refund_requests_status_check
    CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Completed'));


-- 2026-12-14: settings preferences database-e save thakbe (profile-er motoi users row-te).
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_sms BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS notification_email BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS sound_alerts BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_print_receipt BOOLEAN NOT NULL DEFAULT FALSE;

-- =========================================================
-- SEARCH INDEXES
-- =========================================================
-- Table onujayi sajano: age users, tarpor baki table serial-e.
-- Partial unique index-gulo niyom dhore rakhe (ekti registration-e
-- ekti active slot / ekti Parked entry).

-- users
CREATE INDEX IF NOT EXISTS idx_users_owner_id ON users (owner_id);

-- One login phone per user in the DB too (+880/880/01 forms count as one, NULL/empty bad); skipped with a notice if old duplicates exist.
DO $$
BEGIN
    -- An older non-partial index would reject a second NULL/empty phone, so replace it with the partial one.
    IF EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE tablename = 'users' AND indexname = 'uq_users_phone_normalized'
          AND indexdef NOT ILIKE '% WHERE %'
    ) THEN
        DROP INDEX IF EXISTS uq_users_phone_normalized;
    END IF;
    IF EXISTS (
        SELECT 1 FROM users
        WHERE phone IS NOT NULL AND BTRIM(phone) <> ''
        GROUP BY (CASE
        WHEN REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') LIKE '+880%'
            THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') FROM 5)
        WHEN REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') LIKE '880%'
            THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') FROM 4)
        ELSE REGEXP_REPLACE(phone, '[\s\-()]', '', 'g')
    END)
        HAVING COUNT(*) > 1
    ) THEN
        RAISE NOTICE 'uq_users_phone_normalized skipped: duplicate phone numbers exist, fix them first.';
    ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS uq_users_phone_normalized
            ON users ((CASE
        WHEN REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') LIKE '+880%'
            THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') FROM 5)
        WHEN REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') LIKE '880%'
            THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\s\-()]', '', 'g') FROM 4)
        ELSE REGEXP_REPLACE(phone, '[\s\-()]', '', 'g')
    END))
            WHERE phone IS NOT NULL AND BTRIM(phone) <> '';
    END IF;
END $$;

-- floors
CREATE INDEX IF NOT EXISTS idx_floors_owner_id ON floors (owner_id);

-- zones
CREATE INDEX IF NOT EXISTS idx_zones_floor_id ON zones (floor_id);

CREATE INDEX IF NOT EXISTS idx_zones_owner_id ON zones (owner_id);

-- Zone code is owner-unique across floors; skipped with a notice if old duplicates exist.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM zones
        GROUP BY owner_id, UPPER(code)
        HAVING COUNT(*) > 1
    ) THEN
        RAISE NOTICE 'uq_zones_owner_code skipped: duplicate zone codes for one owner exist, rename them first.';
    ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS uq_zones_owner_code
            ON zones (owner_id, UPPER(code));
    END IF;
END $$;

-- packages
CREATE INDEX IF NOT EXISTS idx_packages_owner_active ON packages (
    owner_id,
    is_active,
    vehicle_type
);

-- One active package per vehicle type in one scope; skipped with a notice if old duplicates exist.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM packages
        WHERE is_active = TRUE
        GROUP BY owner_id, LOWER(BTRIM(vehicle_type))
        HAVING COUNT(*) > 1
    ) THEN
        RAISE NOTICE 'uq_packages_active_type skipped: duplicate active packages for one vehicle type exist, deactivate extras first.';
    ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS uq_packages_active_owner_type
            ON packages (owner_id, LOWER(BTRIM(vehicle_type)))
            WHERE is_active = TRUE AND owner_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS uq_packages_active_global_type
            ON packages (LOWER(BTRIM(vehicle_type)))
            WHERE is_active = TRUE AND owner_id IS NULL;
    END IF;
END $$;

-- registrations
CREATE INDEX IF NOT EXISTS idx_registrations_owner_status ON registrations (owner_id, status);

CREATE INDEX IF NOT EXISTS idx_registrations_owner_vehicle ON registrations (owner_id, vehicle_number);

ALTER TABLE registrations ADD COLUMN IF NOT EXISTS other_type_detail VARCHAR(60);

-- One active pass per vehicle per owner, and one pass per token, enforced in the DB too.
CREATE UNIQUE INDEX IF NOT EXISTS uq_registrations_active_vehicle ON registrations (owner_id, UPPER(vehicle_number))
WHERE
    status = 'Active';

CREATE UNIQUE INDEX IF NOT EXISTS uq_registrations_token_upper ON registrations (UPPER(token));

CREATE INDEX IF NOT EXISTS idx_registrations_owner_mobile ON registrations (owner_id, mobile_number);

CREATE INDEX IF NOT EXISTS idx_registrations_owner_created ON registrations (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_registrations_owner_dates ON registrations (
    owner_id,
    start_date,
    end_date
);

CREATE INDEX IF NOT EXISTS idx_registrations_package ON registrations (package_id);

CREATE INDEX IF NOT EXISTS idx_registrations_created_by ON registrations (created_by);

-- slot_allocations
CREATE INDEX IF NOT EXISTS idx_slot_allocations_zone_status ON slot_allocations (zone_id, status);

CREATE INDEX IF NOT EXISTS idx_slot_allocations_owner_status ON slot_allocations (owner_id, status);

CREATE INDEX IF NOT EXISTS idx_slot_allocations_registration ON slot_allocations (registration_id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_slot_active_registration ON slot_allocations (registration_id)
WHERE
    registration_id IS NOT NULL
    AND status IN ('OCCUPIED', 'RESERVED');

-- One occupied row per zone unit/sub-slot; skipped with a notice if old duplicates exist.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM slot_allocations
        WHERE status = 'OCCUPIED'
        GROUP BY zone_id, start_unit, sub_slot
        HAVING COUNT(*) > 1
    ) THEN
        RAISE NOTICE 'uq_slot_occupied_unit skipped: duplicate occupied slots exist, fix them first.';
    ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS uq_slot_occupied_unit
            ON slot_allocations (zone_id, start_unit, sub_slot)
            WHERE status = 'OCCUPIED';
    END IF;
END $$;

-- entry_exit_logs
CREATE INDEX IF NOT EXISTS idx_entry_exit_owner_status ON entry_exit_logs (owner_id, status);

CREATE INDEX IF NOT EXISTS idx_entry_logs_owner_time ON entry_exit_logs (owner_id, entry_time DESC);

CREATE INDEX IF NOT EXISTS idx_entry_logs_owner_vehicle ON entry_exit_logs (owner_id, vehicle_number);

CREATE INDEX IF NOT EXISTS idx_entry_logs_registration ON entry_exit_logs (registration_id);

CREATE INDEX IF NOT EXISTS idx_entry_logs_parked ON entry_exit_logs (owner_id, entry_time DESC)
WHERE
    status = 'Parked';

CREATE UNIQUE INDEX IF NOT EXISTS uq_entry_active_registration ON entry_exit_logs (registration_id)
WHERE
    registration_id IS NOT NULL
    AND status = 'Parked';

-- One parked row per token and vehicle per owner: double check-in is blocked in the DB too.
CREATE UNIQUE INDEX IF NOT EXISTS uq_entry_parked_token ON entry_exit_logs (owner_id, UPPER(token))
WHERE
    status = 'Parked';

CREATE UNIQUE INDEX IF NOT EXISTS uq_entry_parked_vehicle ON entry_exit_logs (owner_id, UPPER(vehicle_number))
WHERE
    status = 'Parked';

-- payments
CREATE INDEX IF NOT EXISTS idx_payments_owner_paid_at ON payments (owner_id, paid_at DESC);

CREATE INDEX IF NOT EXISTS idx_payments_registration ON payments (registration_id);

CREATE INDEX IF NOT EXISTS idx_payments_owner_status ON payments (
    owner_id,
    payment_status,
    paid_at DESC
);

-- refund_requests
CREATE INDEX IF NOT EXISTS idx_refunds_owner_status ON refund_requests (
    owner_id,
    status,
    created_at DESC
);

CREATE INDEX IF NOT EXISTS idx_refunds_payment ON refund_requests (payment_id);

-- audit_logs
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON audit_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs (entity_type, entity_id);

ANALYZE;