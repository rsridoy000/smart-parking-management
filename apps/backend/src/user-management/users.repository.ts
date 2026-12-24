import { Injectable } from '@nestjs/common';
import type { UserRole } from '@smart-parking/shared-types';
import { DatabaseService } from '../database/database.service';

export interface DbUserRow {
  id: string;
  owner_id: string | null;
  owner_code?: string | null;
  staff_code?: string | null;
  role: UserRole;
  username: string;
  email: string;
  full_name: string;
  phone: string;
  password_hash: string;
  building_name: string | null;
  avatar_color: string;
  avatar_url?: string | null;
  bio: string | null;
  is_email_verified: boolean;
  failed_attempts: number;
  locked_until: Date | string | null;
  token_version: number;
  status: 'active' | 'inactive';
  note: string | null;
  created_at: Date | string;
  // Optional until the settings columns exist on an older database.
  notification_sms?: boolean | null;
  notification_email?: boolean | null;
  sound_alerts?: boolean | null;
  auto_print_receipt?: boolean | null;
}

export interface UserPreferences {
  notificationSMS: boolean;
  notificationEmail: boolean;
  soundAlerts: boolean;
  autoPrintReceipt: boolean;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  notificationSMS: true,
  notificationEmail: true,
  soundAlerts: true,
  autoPrintReceipt: false,
};

// One mapper so login, /me and the settings endpoint always agree on saved preferences.
export function preferencesFromRow(row: Partial<DbUserRow> | null | undefined): UserPreferences {
  return {
    notificationSMS: row?.notification_sms ?? DEFAULT_USER_PREFERENCES.notificationSMS,
    notificationEmail: row?.notification_email ?? DEFAULT_USER_PREFERENCES.notificationEmail,
    soundAlerts: row?.sound_alerts ?? DEFAULT_USER_PREFERENCES.soundAlerts,
    autoPrintReceipt: row?.auto_print_receipt ?? DEFAULT_USER_PREFERENCES.autoPrintReceipt,
  };
}

export interface DbPasswordResetToken {
  id: string;
  user_id: string;
  otp_hash: string;
  expires_at: Date | string;
  used_at: Date | string | null;
  attempts: number;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class UsersRepository {
  constructor(private readonly db: DatabaseService) {}

  private settingsColumnsReady: Promise<void> | null = null;

  // schema.sql is not auto-run, so the settings columns are added safely at first use.
  ensureSettingsColumns(): Promise<void> {
    if (!this.settingsColumnsReady) {
      this.settingsColumnsReady = this.db
        .query(
          `ALTER TABLE users
             ADD COLUMN IF NOT EXISTS notification_sms BOOLEAN NOT NULL DEFAULT TRUE,
             ADD COLUMN IF NOT EXISTS notification_email BOOLEAN NOT NULL DEFAULT TRUE,
             ADD COLUMN IF NOT EXISTS sound_alerts BOOLEAN NOT NULL DEFAULT TRUE,
             ADD COLUMN IF NOT EXISTS auto_print_receipt BOOLEAN NOT NULL DEFAULT FALSE`
        )
        .then(() => undefined)
        .catch((err) => {
          this.settingsColumnsReady = null;
          throw err;
        });
    }
    return this.settingsColumnsReady;
  }

  isValidUuid(value?: string | null): value is string {
    return !!value && UUID_REGEX.test(value);
  }

  async countUsers(): Promise<number> {
    const res = await this.db.query<{ cnt: number }>(
      'SELECT COUNT(*)::int AS cnt FROM users'
    );
    return res.rows[0]?.cnt || 0;
  }

  async findByIdentifier(identifier: string): Promise<DbUserRow | null> {
    const clean = identifier.trim().toLowerCase();
    const rawPhone = clean.replace(/[\s\-()]/g, '');
    // +8801... and 8801... log in as the stored 01... number.
    const cleanPhone = rawPhone.startsWith('+880')
      ? `0${rawPhone.slice(4)}`
      : rawPhone.startsWith('880')
        ? `0${rawPhone.slice(3)}`
        : rawPhone;
    // Legacy collisions resolve deterministically: exact email first, then username, then phone, then the super-admin alias.
    const res = await this.db.query<DbUserRow>(
      `SELECT * FROM users
       WHERE LOWER(email) = $1
          OR LOWER(username) = $1
          OR CASE WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '+880%'
                    THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 5)
                  WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '880%'
                    THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 4)
                  ELSE REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') END = $2
          OR (role = 'super-admin' AND $1 IN ('admin', 'superadmin'))
       ORDER BY CASE
                  WHEN LOWER(email) = $1 THEN 0
                  WHEN LOWER(username) = $1 THEN 1
                  WHEN CASE WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '+880%'
                    THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 5)
                  WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '880%'
                    THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 4)
                  ELSE REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') END = $2 THEN 2
                  ELSE 3
                END,
                created_at ASC
       LIMIT 1`,
      [clean, cleanPhone]
    );
    return res.rows[0] || null;
  }

  async findById(id: string): Promise<DbUserRow | null> {
    if (!this.isValidUuid(id)) return null;
    const res = await this.db.query<DbUserRow>(
      'SELECT * FROM users WHERE id = $1 LIMIT 1',
      [id]
    );
    return res.rows[0] || null;
  }

  // Per-request auth check loads no avatar/password: only the fields the guard decides on.
  async findAuthStateById(id: string): Promise<{
    id: string;
    role: UserRole;
    status: 'active' | 'inactive';
    owner_id: string | null;
    token_version: number;
  } | null> {
    if (!this.isValidUuid(id)) return null;
    const res = await this.db.query<{
      id: string;
      role: UserRole;
      status: 'active' | 'inactive';
      owner_id: string | null;
      token_version: number;
    }>(
      'SELECT id, role, status, owner_id, token_version FROM users WHERE id = $1 LIMIT 1',
      [id],
    );
    return res.rows[0] || null;
  }

  async findByUsername(username: string): Promise<DbUserRow | null> {
    const res = await this.db.query<DbUserRow>(
      'SELECT * FROM users WHERE LOWER(username) = $1 LIMIT 1',
      [username.trim().toLowerCase()]
    );
    return res.rows[0] || null;
  }

  // Case-insensitive duplicate check; excludeId lets an edit keep its own username/email.
  async findDuplicateUsernameOrEmail(
    username?: string | null,
    email?: string | null,
    excludeId?: string | null
  ): Promise<{ username: string; email: string } | null> {
    const res = await this.db.query<{ username: string; email: string }>(
      `SELECT username, email FROM users
       WHERE (($1::text IS NOT NULL AND LOWER(username) = $1)
          OR ($2::text IS NOT NULL AND LOWER(email) = $2))
         AND ($3::uuid IS NULL OR id <> $3::uuid)
       LIMIT 1`,
      [
        username?.trim().toLowerCase() || null,
        email?.trim().toLowerCase() || null,
        this.isValidUuid(excludeId) ? excludeId : null,
      ]
    );
    return res.rows[0] || null;
  }

  // Login identifiers must be unique across fields too, or one login string could match two accounts.
  async findIdentifierCollision(params: {
    username?: string | null;
    email?: string | null;
    phone?: string | null;
    excludeId?: string | null;
  }): Promise<'username' | 'email' | 'phone' | null> {
    const username = params.username?.trim().toLowerCase() || null;
    const email = params.email?.trim().toLowerCase() || null;
    const rawPhone = params.phone?.trim().replace(/[\s\-()]/g, '') || '';
    const phone = rawPhone.startsWith('+880')
      ? `0${rawPhone.slice(4)}`
      : rawPhone.startsWith('880')
        ? `0${rawPhone.slice(3)}`
        : rawPhone || null;
    if (!username && !email && !phone) return null;
    const res = await this.db.query<{ field: 'username' | 'email' | 'phone' }>(
      `SELECT CASE
                WHEN $1::text IS NOT NULL AND (LOWER(username) = $1 OR LOWER(email) = $1
                     OR REGEXP_REPLACE(phone, '[\\s-]', '', 'g') = $1) THEN 'username'
                WHEN $2::text IS NOT NULL AND (LOWER(email) = $2 OR LOWER(username) = $2) THEN 'email'
                ELSE 'phone'
              END AS field
       FROM users
       WHERE (($1::text IS NOT NULL AND (LOWER(username) = $1 OR LOWER(email) = $1
               OR REGEXP_REPLACE(phone, '[\\s-]', '', 'g') = $1))
          OR ($2::text IS NOT NULL AND (LOWER(email) = $2 OR LOWER(username) = $2))
          OR ($3::text IS NOT NULL AND
               CASE WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '+880%'
                    THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 5)
                    WHEN REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') LIKE '880%'
                    THEN '0' || SUBSTRING(REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') FROM 4)
                    ELSE REGEXP_REPLACE(phone, '[\\s\\-()]', '', 'g') END = $3))
         AND ($4::uuid IS NULL OR id <> $4::uuid)
       LIMIT 1`,
      [username, email, phone, this.isValidUuid(params.excludeId) ? params.excludeId : null]
    );
    return res.rows[0]?.field || null;
  }

  async insertUser(params: {
    ownerId: string | null;
    role: UserRole;
    username: string;
    email: string;
    fullName: string;
    phone: string;
    passwordHash: string;
    buildingName: string | null;
    avatarColor: string;
    avatarUrl?: string | null;
    bio: string | null;
    isEmailVerified: boolean;
    status: 'active' | 'inactive';
    note: string | null;
    createdBy?: string | null;
  }): Promise<DbUserRow> {
    const res = await this.db.query<DbUserRow>(
      `INSERT INTO users (
        owner_id, role, username, email, full_name, phone, password_hash,
        building_name, avatar_color, avatar_url, bio, is_email_verified, status, note, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING *`,
      [
        params.ownerId,
        params.role,
        // Username and email are always stored trimmed and lowercase, on create and edit alike.
        params.username.trim().toLowerCase(),
        params.email.trim().toLowerCase(),
        params.fullName,
        params.phone,
        params.passwordHash,
        params.buildingName,
        params.avatarColor,
        params.avatarUrl ?? null,
        params.bio,
        params.isEmailVerified,
        params.status,
        params.note,
        params.createdBy ?? null,
      ]
    );
    return res.rows[0];
  }

  async updateUser(
    id: string,
    params: {
      fullName: string | null;
      email: string | null;
      phone: string | null;
      status: 'active' | 'inactive' | null;
      buildingName: string | null;
      avatarColor: string | null;
      note: string | null;
      bio: string | null;
      hasBio?: boolean;
      passwordHash: string | null;
      hasAvatarUrl: boolean;
      avatarUrl: string | null;
      // Only super-admin may change the username; null keeps the previous one.
      username?: string | null;
      role?: string | null;
      ownerId?: string | null;
    }
  ): Promise<DbUserRow> {
    const res = await this.db.query<DbUserRow>(
      `UPDATE users SET
        full_name = COALESCE($2, full_name),
        email = COALESCE($3, email),
        phone = COALESCE($4, phone),
        status = COALESCE($5, status),
        building_name = COALESCE($6, building_name),
        avatar_color = COALESCE($7, avatar_color),
        note = COALESCE($8, note),
        bio = CASE WHEN $16::boolean THEN $9 ELSE bio END,
        password_hash = COALESCE($10, password_hash),
        avatar_url = CASE WHEN $11::boolean THEN $12 ELSE avatar_url END,
        username = COALESCE($13, username),
        role = COALESCE($14, role),
        owner_id = COALESCE($15, owner_id)
       WHERE id = $1
       RETURNING *`,
      [
        id,
        params.fullName,
        // An edited email is stored trimmed and lowercase so a case change cannot create a duplicate.
        params.email?.trim().toLowerCase() || null,
        params.phone,
        params.status,
        params.buildingName,
        params.avatarColor,
        params.note,
        params.bio,
        params.passwordHash,
        params.hasAvatarUrl,
        params.avatarUrl,
        params.username?.trim().toLowerCase() || null,
        params.role || null,
        params.ownerId || null,
        params.hasBio ?? params.bio !== null,
      ]
    );
    return res.rows[0];
  }

  async deleteUserById(id: string): Promise<void> {
    if (!this.isValidUuid(id)) return;
    await this.db.query('DELETE FROM users WHERE id = $1', [id]);
  }

  async findOwnerById(ownerId: string): Promise<DbUserRow | null> {
    if (!this.isValidUuid(ownerId)) return null;
    const res = await this.db.query<DbUserRow>(
      `SELECT * FROM users WHERE id = $1 AND role = 'owner' LIMIT 1`,
      [ownerId]
    );
    return res.rows[0] || null;
  }

  async findOwnersForViewer(userId: string, role: string): Promise<DbUserRow[]> {
    if (role === 'super-admin') {
      const res = await this.db.query<DbUserRow>(
        `SELECT * FROM users WHERE role = 'owner' ORDER BY created_at ASC`
      );
      return res.rows;
    }
    if (role === 'owner' && this.isValidUuid(userId)) {
      const res = await this.db.query<DbUserRow>(
        `SELECT * FROM users WHERE role = 'owner' AND id = $1`,
        [userId]
      );
      return res.rows;
    }
    if (role === 'manager' && this.isValidUuid(userId)) {
      const mgrRes = await this.db.query<{ owner_id: string | null }>(
        `SELECT owner_id FROM users WHERE id = $1 LIMIT 1`,
        [userId]
      );
      const ownerId = mgrRes.rows[0]?.owner_id;
      if (ownerId) {
        const res = await this.db.query<DbUserRow>(
          `SELECT * FROM users WHERE role = 'owner' AND id = $1`,
          [ownerId]
        );
        return res.rows;
      }
    }
    return [];
  }

  async findStaffByOwnerIds(ownerIds: string[]): Promise<DbUserRow[]> {
    if (ownerIds.length === 0) return [];
    const res = await this.db.query<DbUserRow>(
      `SELECT * FROM users
       WHERE role IN ('manager', 'guard') AND owner_id = ANY($1::uuid[])
       ORDER BY created_at ASC`,
      [ownerIds]
    );
    return res.rows;
  }

  async findStaffById(staffId: string, ownerId?: string): Promise<DbUserRow | null> {
    if (!this.isValidUuid(staffId)) return null;
    if (ownerId) {
      if (!this.isValidUuid(ownerId)) return null;
      const res = await this.db.query<DbUserRow>(
        `SELECT * FROM users WHERE id = $1 AND owner_id = $2 AND role IN ('manager', 'guard') LIMIT 1`,
        [staffId, ownerId]
      );
      return res.rows[0] || null;
    }
    const res = await this.db.query<DbUserRow>(
      `SELECT * FROM users WHERE id = $1 AND role IN ('manager', 'guard') LIMIT 1`,
      [staffId]
    );
    return res.rows[0] || null;
  }

  async updateStaffBuildingByOwner(ownerId: string, buildingName: string): Promise<void> {
    if (!this.isValidUuid(ownerId)) return;
    await this.db.query(
      `UPDATE users SET building_name = $2 WHERE owner_id = $1 AND role IN ('manager', 'guard')`,
      [ownerId, buildingName]
    );
  }

  async deleteStaffByOwner(ownerId: string): Promise<void> {
    if (!this.isValidUuid(ownerId)) return;
    await this.db.query(
      `DELETE FROM users WHERE owner_id = $1 AND role IN ('manager', 'guard')`,
      [ownerId]
    );
  }

  // Owner and staff delete in one transaction, so an FK failure rolls the staff back too.
  async deleteOwnerWithStaff(
    ownerId: string,
    callerId?: string
  ): Promise<'deleted' | 'not-found' | 'not-owner'> {
    if (!this.isValidUuid(ownerId)) return 'not-found';
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const target = await client.query<{ role: string }>(
        'SELECT role FROM users WHERE id = $1 LIMIT 1 FOR UPDATE',
        [ownerId]
      );
      if (!target.rows[0]) {
        await client.query('ROLLBACK');
        return 'not-found';
      }
      if (target.rows[0].role !== 'owner') {
        await client.query('ROLLBACK');
        return 'not-owner';
      }
      await client.query(
        `DELETE FROM refund_requests WHERE owner_id = $1`, [ownerId]); await client.query(`DELETE FROM invoices WHERE owner_id = $1 OR registration_id IN (SELECT id FROM registrations WHERE owner_id = $1)`, [ownerId]); for (const t of ['payments','entry_exit_logs','slot_allocations','registrations','packages','zones','floors','parking_settings']) await client.query('DELETE FROM ' + t + ' WHERE owner_id = $1', [ownerId]); for (const t of ['audit_logs','revoked_tokens','password_reset_tokens']) await client.query('DELETE FROM ' + t + ' WHERE user_id IN (SELECT id FROM users WHERE id = $1 OR owner_id = $1)', [ownerId]); await client.query(`DELETE FROM users WHERE owner_id = $1 AND role IN ('manager', 'guard')`,
        [ownerId]
      );
      await client.query(`DELETE FROM users WHERE id = $1 AND role = 'owner'`, [ownerId]);
      await client.query(
        `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
         VALUES ($1, 'OWNER_DELETED', 'users', $2, '{}'::jsonb)`,
        [this.isValidUuid(callerId) ? callerId : null, ownerId]
      );
      await client.query('COMMIT');
      return 'deleted';
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async deleteStaffMember(ownerId: string, staffId: string): Promise<void> {
    if (!this.isValidUuid(staffId) || !this.isValidUuid(ownerId)) return;
    await this.db.query(
      `DELETE FROM users WHERE id = $1 AND owner_id = $2 AND role IN ('manager', 'guard')`,
      [staffId, ownerId]
    );
  }

  async insertAuditLog(
    userId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    const validUserId = this.isValidUuid(userId) ? userId : null;
    await this.db.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details)
       VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [validUserId, action, entityType, entityId, JSON.stringify(details)]
    );
  }


  // Lockout decay: once a lock expires, the next failure restarts the counter from 1; an active lock is never extended.
  async recordFailedAttempt(
    userId: string,
    maxAttempts: number,
    lockoutMs: number
  ): Promise<{ count: number; lockedUntil: Date | null }> {
    const res = await this.db.query<{ failed_attempts: number; locked_until: Date | null }>(
      `UPDATE users
       SET failed_attempts = CASE
             WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1
             ELSE failed_attempts + 1 END,
           locked_until = CASE
             WHEN locked_until IS NOT NULL AND locked_until > NOW() THEN locked_until
             WHEN (CASE
                     WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN 1
                     ELSE failed_attempts + 1 END) >= $2
             THEN NOW() + ($3 || ' milliseconds')::interval
             WHEN locked_until IS NOT NULL AND locked_until <= NOW() THEN NULL
             ELSE locked_until END
       WHERE id = $1
       RETURNING failed_attempts, locked_until`,
      [userId, maxAttempts, String(lockoutMs)]
    );
    const row = res.rows[0];
    return {
      count: row?.failed_attempts ?? 0,
      lockedUntil: row?.locked_until ?? null,
    };
  }

  async clearFailedAttempts(userId: string): Promise<void> {
    if (!this.isValidUuid(userId)) return;
    await this.db.query(
      `UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1`,
      [userId]
    );
  }

  async bumpTokenVersion(userId: string): Promise<void> {
    if (!this.isValidUuid(userId)) return;
    await this.db.query(
      `UPDATE users SET token_version = token_version + 1 WHERE id = $1`,
      [userId]
    );
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    if (!this.isValidUuid(userId)) return;
    await this.db.query(
      `UPDATE users SET password_hash = $2 WHERE id = $1`,
      [userId, passwordHash]
    );
  }

  // Only the OTP's SHA-256 hash is stored; the previous unused token is cancelled when a new one is created.

  async createPasswordResetToken(
    userId: string,
    otpHash: string,
    expiresAt: Date
  ): Promise<void> {
    if (!this.isValidUuid(userId)) return;
    await this.db.query(
      `UPDATE password_reset_tokens
       SET used_at = NOW()
       WHERE user_id = $1 AND used_at IS NULL`,
      [userId]
    );
    await this.db.query(
      `INSERT INTO password_reset_tokens (user_id, otp_hash, expires_at)
       VALUES ($1, $2, $3)`,
      [userId, otpHash, expiresAt.toISOString()]
    );
  }

  // Cooldown reads the newest token ever issued, used or not, so re-requests cannot spam new codes.
  async findLatestPasswordResetIssuedAt(userId: string): Promise<Date | null> {
    if (!this.isValidUuid(userId)) return null;
    const res = await this.db.query<{ created_at: Date | string }>(
      `SELECT created_at FROM password_reset_tokens
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId]
    );
    const value = res.rows[0]?.created_at;
    return value ? new Date(value) : null;
  }

  async findLatestPasswordResetToken(
    userId: string
  ): Promise<DbPasswordResetToken | null> {
    if (!this.isValidUuid(userId)) return null;
    const res = await this.db.query<DbPasswordResetToken>(
      `SELECT * FROM password_reset_tokens
       WHERE user_id = $1
         AND used_at IS NULL
         AND expires_at > NOW()
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId]
    );
    return res.rows[0] || null;
  }

  async incrementResetTokenAttempts(
    tokenId: string,
    maxAttempts: number
  ): Promise<void> {
    if (!this.isValidUuid(tokenId)) return;
    await this.db.query(
      `UPDATE password_reset_tokens
       SET attempts = attempts + 1,
           used_at = CASE
             WHEN attempts + 1 >= $2 THEN NOW()
             ELSE used_at END
       WHERE id = $1`,
      [tokenId, maxAttempts]
    );
  }

  // Atomic consume: used_at is set only on an unused + unexpired token, so it can never be used twice.
  async consumePasswordResetToken(tokenId: string): Promise<boolean> {
    if (!this.isValidUuid(tokenId)) return false;
    const res = await this.db.query(
      `UPDATE password_reset_tokens
       SET used_at = NOW()
       WHERE id = $1
         AND used_at IS NULL
         AND expires_at > NOW()`,
      [tokenId]
    );
    return (res.rowCount ?? 0) > 0;
  }
}
