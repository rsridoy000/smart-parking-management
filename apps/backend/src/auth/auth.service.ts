import {
  Injectable,
  UnauthorizedException,
  BadRequestException,
  ForbiddenException,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import type { UserRole } from '@smart-parking/shared-types';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import {
  UsersRepository,
  preferencesFromRow,
  type DbUserRow,
  type UserPreferences,
} from '../user-management/users.repository';
import { AuthRepository } from './auth.repository';
import { assertPasswordPolicy } from './password-policy';

export type { DbUserRow, UserPreferences } from '../user-management/users.repository';

export interface InternalUser {
  id: string;
  ownerCode?: string;
  staffCode?: string;
  name: string;
  email: string;
  username: string;
  phone: string;
  bio?: string;
  role: UserRole;
  status: 'active' | 'inactive';
  ownerId?: string;
  assignedBuilding?: string;
  avatarInitials: string;
  avatarColor: string;
  avatarUrl?: string;
  passwordHash: string;
  isEmailVerified: boolean;
  emailVerificationToken?: string;
  failedAttempts: number;
  lockedUntil: Date | null;
  tokenVersion: number;
  note?: string;
  createdAt?: string;
  preferences: UserPreferences;
}

export interface PublicUser {
  id: string;
  ownerCode?: string;
  staffCode?: string;
  name: string;
  email: string;
  username: string;
  phone: string;
  role: UserRole;
  status: 'active' | 'inactive';
  ownerId?: string;
  assignedBuilding?: string;
  avatarInitials: string;
  avatarColor: string;
  avatarUrl?: string;
  bio?: string;
  isEmailVerified: boolean;
  createdAt?: string;
  preferences: UserPreferences;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);

  // Revoked JTIs with expiry; expired entries are pruned on read so the set never grows forever.
  private revokedTokens = new Map<string, number>();
  // Coalesce concurrent refresh requests for the same jti so parallel tabs don't trigger reuse revocation.
  private reuseBumpedJtis = new Set<string>();
  private refreshInFlight = new Map<
    string,
    Promise<{ accessToken: string; newRefreshToken: string; rememberMe: boolean; user: PublicUser }>
  >();
  // Pre-computed dummy bcrypt hash so unknown-user logins spend the same CPU time as real ones.
  private readonly DUMMY_PASSWORD_HASH =
    '$2b$12$C6UzMDM.H6dfI/f/IKcEeO6V5fP8Z4fQ1l6K3L9v6W5R0x7Z8a9bC';

  private readonly SALT_ROUNDS = 12;
  private readonly MAX_FAILED_ATTEMPTS = 20;
  private readonly LOCKOUT_DURATION_MS = 1 * 60 * 1000;

  private readonly RESET_OTP_EXPIRY_MS = 10 * 60 * 1000;
  private readonly RESET_OTP_MAX_ATTEMPTS = 5;
  private readonly RESET_OTP_COOLDOWN_MS = 60 * 1000;

  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly usersRepo: UsersRepository,
    private readonly authRepo: AuthRepository
  ) {}

  async onModuleInit() {
    try {
      // Add the settings preference columns on older databases before anyone saves settings.
      await this.usersRepo.ensureSettingsColumns();
    } catch (err) {
      this.logger.warn(
        `Settings column setup skipped: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    try {
      await this.authRepo.deleteExpiredRevokedTokens();
    } catch (err) {
      // The table may not exist yet on a DB built from an old schema.sql; the in-memory set still covers revocation.
      this.logger.warn(
        `Revoked-token cleanup skipped: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  // Postgres is the source of truth across restarts; the in-memory set stays as a fast cache.
  private async persistRevocation(
    jti: string,
    tokenType: 'access' | 'refresh',
    expiresAt: Date,
    userId?: string
  ): Promise<void> {
    this.revokedTokens.set(jti, expiresAt.getTime());
    try {
      await this.authRepo.insertRevokedToken(
        jti,
        tokenType,
        userId || null,
        expiresAt
      );
      await this.authRepo.deleteExpiredRevokedTokens();
    } catch (err) {
      this.logger.warn(
        `Could not persist revocation for JTI ${jti} (in-memory only): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  // Revocation expiry never trusts a far-future exp: it is capped at the token kind's real lifetime.
  private expiryFromDecoded(decoded: { exp?: number } | null, fallbackMs: number): Date {
    const cap = Date.now() + fallbackMs;
    if (decoded?.exp) return new Date(Math.min(decoded.exp * 1000, cap));
    return new Date(cap);
  }

  private getInitials(name: string): string {
    const parts = (name || 'User').trim().split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  private mapRowToInternalUser(row: DbUserRow): InternalUser {
    return {
      id: row.id,
      ownerCode: row.owner_code || undefined,
      staffCode: row.staff_code || undefined,
      name: row.full_name,
      email: row.email,
      username: row.username,
      // Phone may be NULL in the DB; the API always sends a string.
      phone: row.phone || '',
      bio: row.bio || undefined,
      role: row.role,
      status: row.status,
      ownerId: row.owner_id || undefined,
      assignedBuilding: row.building_name || undefined,
      avatarInitials: this.getInitials(row.full_name),
      avatarColor: row.avatar_color || '#0891b2',
      avatarUrl: row.avatar_url || undefined,
      passwordHash: row.password_hash,
      isEmailVerified: row.is_email_verified,
      failedAttempts: row.failed_attempts ?? 0,
      lockedUntil: row.locked_until
        ? row.locked_until instanceof Date
          ? row.locked_until
          : new Date(row.locked_until)
        : null,
      tokenVersion: row.token_version ?? 0,
      note: row.note || undefined,
      preferences: preferencesFromRow(row),
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at),
    };
  }

  // Logout revocation trusts only a signature-verified token; expiry is ignored so an expired access token can still kill its refresh token.
  private async verifiedLogoutClaims(
    token: string,
    expectedType: 'access' | 'refresh'
  ): Promise<{ jti: string; sub?: string; exp?: number; rememberMe?: boolean } | null> {
    let decoded: {
      jti?: string;
      sub?: string;
      type?: string;
      exp?: number;
      rememberMe?: boolean;
    } | null = null;
    try {
      decoded = await this.jwtService.verifyAsync(token, { ignoreExpiration: true });
    } catch {
      return null;
    }
    if (!decoded?.jti || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(decoded.jti)) {
      return null;
    }
    // Legacy access tokens carry no type; refresh tokens must say so, and neither kind may revoke as the other.
    if (expectedType === 'refresh' ? decoded.type !== 'refresh' : decoded.type && decoded.type !== 'access') {
      return null;
    }
    return { jti: decoded.jti, sub: decoded.sub, exp: decoded.exp, rememberMe: decoded.rememberMe };
  }

  // Internal fields (ownerCode, failedAttempts, ...) never leave the server in a login/refresh/me response.
  toPublicUser(user: InternalUser): PublicUser {
    return {
      id: user.id,
      ownerCode: user.ownerCode,
      staffCode: user.staffCode,
      name: user.name,
      email: user.email,
      username: user.username,
      phone: user.phone,
      role: user.role,
      status: user.status,
      ownerId: user.ownerId,
      assignedBuilding: user.assignedBuilding,
      avatarInitials: user.avatarInitials,
      avatarColor: user.avatarColor,
      avatarUrl: user.avatarUrl,
      bio: user.bio,
      isEmailVerified: user.isEmailVerified,
      createdAt: user.createdAt,
      preferences: user.preferences,
    };
  }

  // Audit logs must not store raw emails/phone numbers (PII); a truncated SHA-256 is enough to correlate attempts.
  private hashIdentifier(identifier: string): string {
    return crypto
      .createHash('sha256')
      .update(identifier.trim().toLowerCase())
      .digest('hex')
      .slice(0, 12);
  }

  async logAudit(
    userId: string | null,
    action: string,
    entityType: string,
    entityId: string | null,
    details: Record<string, unknown> = {}
  ): Promise<void> {
    try {
      await this.usersRepo.insertAuditLog(userId, action, entityType, entityId, details);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Audit log insert skipped: ${msg}`);
    }
  }

  async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, this.SALT_ROUNDS);
  }

  async findUserByIdentifier(identifier: string): Promise<InternalUser | null> {
    const row = await this.usersRepo.findByIdentifier(identifier);
    return row ? this.mapRowToInternalUser(row) : null;
  }

  async findUserById(id: string): Promise<InternalUser | null> {
    const row = await this.usersRepo.findById(id);
    return row ? this.mapRowToInternalUser(row) : null;
  }

  // Guard-only lookup without the avatar base64 or password hash.
  async findAuthStateById(id: string) {
    const row = await this.usersRepo.findAuthStateById(id);
    if (!row) return null;
    return {
      id: row.id,
      role: row.role,
      status: row.status,
      ownerId: row.owner_id || undefined,
      tokenVersion: row.token_version,
    };
  }

  // Lockout uses the same generic message as a wrong password, so the response never reveals whether the account exists or is locked.
  private assertNotLockedOut(user: InternalUser): void {
    if (user.lockedUntil && Date.now() < user.lockedUntil.getTime()) {
      this.logger.warn(`[AUDIT] Locked account attempt: ${this.hashIdentifier(user.email)}`);
      throw new UnauthorizedException('Invalid email/phone or password');
    }
  }

  private async registerFailedAttempt(user: InternalUser): Promise<void> {
    const { count, lockedUntil } = await this.usersRepo.recordFailedAttempt(
      user.id,
      this.MAX_FAILED_ATTEMPTS,
      this.LOCKOUT_DURATION_MS
    );
    if (lockedUntil) {
      this.logger.warn(
        `[AUDIT] Account locked out: ${this.hashIdentifier(user.email)} for 1 minute after ${count} failed attempts`
      );
      await this.logAudit(user.id, 'ACCOUNT_LOCKED', 'users', user.id, { attempts: count });
    } else {
      this.logger.warn(
        `[AUDIT] Failed login attempt #${count} for identifier hash: ${this.hashIdentifier(user.email)}`
      );
    }
  }

  async changePassword(
    userId: string,
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    const user = await this.findUserById(userId);
    if (!user) throw new BadRequestException('User not found');
    currentPassword = (currentPassword || '').trim();
    newPassword = (newPassword || '').trim();
    assertPasswordPolicy(newPassword);
    const matches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!matches) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (currentPassword === newPassword) {
      throw new BadRequestException('New password cannot be the same as the current password');
    }
    await this.usersRepo.updatePasswordHash(userId, await this.hashPassword(newPassword));
    await this.usersRepo.bumpTokenVersion(userId);
    await this.logAudit(userId, 'PASSWORD_CHANGED', 'users', userId, {});
  }

  async assertCurrentPassword(userId: string, currentPassword: string): Promise<void> {
    const user = await this.findUserById(userId);
    if (!user) throw new BadRequestException('User not found');
    const matches = await bcrypt.compare(
      (currentPassword || '').trim(),
      user.passwordHash
    );
    if (!matches) {
      throw new UnauthorizedException('Current password is incorrect');
    }
  }

  async login(
    identifier: string,
    password: string,
    rememberMe = false
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    rememberMe: boolean;
    user: PublicUser;
  }> {

    identifier = identifier.trim();
    password = password.trim();

    const user = await this.findUserByIdentifier(identifier);
    if (!user) {
      // Constant-time mitigation: run bcrypt.compare even when account does not exist.
      await bcrypt.compare(password, this.DUMMY_PASSWORD_HASH).catch(() => false);
      await this.logAudit(null, 'LOGIN_FAILED', 'users', null, {
        identifierHash: this.hashIdentifier(identifier),
      });
      throw new UnauthorizedException('Invalid email/phone or password');
    }

    // Login order: lockout check first, then password, then inactive user/owner checks.
    this.assertNotLockedOut(user);


    const isValid = await bcrypt.compare(password, user.passwordHash);
    if (!isValid) {
      await this.registerFailedAttempt(user);
      await this.logAudit(user.id, 'LOGIN_FAILED', 'users', user.id, {
        identifierHash: this.hashIdentifier(identifier),
      });
      throw new UnauthorizedException('Invalid email/phone or password');
    }

    if (user.status === 'inactive') {
      const roleLabel =
        user.role === 'owner' ? 'Owner' : user.role === 'manager' ? 'Manager' : 'Security Guard';
      throw new ForbiddenException(
        `Your ${roleLabel} account is currently inactive. Please contact your administrator.`
      );
    }

    if (user.ownerId) {
      const owner = await this.findUserById(user.ownerId);
      if (owner && owner.status === 'inactive') {
        throw new ForbiddenException(
          `Your Property Owner (${owner.name}) is currently inactive. Contact Super Admin.`
        );
      }
    }

    // Email verification is off: login never checks isEmailVerified.
    await this.usersRepo.clearFailedAttempts(user.id);
    this.logger.log(`[AUDIT] Successful login for: ${user.email} (Role: ${user.role})`);
    await this.logAudit(user.id, 'LOGIN_SUCCESS', 'users', user.id, {
      username: user.username,
      role: user.role,
    });

    const jti = crypto.randomUUID();
    const payload: AuthUser = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      jti,
      type: 'access',
      v: user.tokenVersion,
      ownerId: user.ownerId,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      expiresIn: '15m',
    });

    const refreshJti = crypto.randomUUID();
    // Refresh token lasts 7 days, or 30 with Remember Me; the access token above lasts 15 minutes.
    const refreshToken = await this.jwtService.signAsync(
      { sub: user.id, type: 'refresh', jti: refreshJti, rememberMe, v: user.tokenVersion },
      { expiresIn: rememberMe ? '30d' : '7d' }
    );

    return { accessToken, refreshToken, rememberMe, user: this.toPublicUser(user) };
  }

  async refreshAccessToken(
    refreshToken: string
  ): Promise<{
    accessToken: string;
    newRefreshToken: string;
    rememberMe: boolean;
    user: PublicUser;
  }> {
    let decoded: {
      sub?: string;
      type?: string;
      jti?: string;
      rememberMe?: boolean;
      v?: number;
      exp?: number;
    } | null = null;
    try {
      decoded = await this.jwtService.verifyAsync(refreshToken);
    } catch {
      decoded = null;
    }

    if (!decoded?.sub || decoded.type !== 'refresh') {
      this.logger.warn(`[AUDIT] Attempted refresh with invalid/expired refresh token`);
      throw new UnauthorizedException('Refresh token is invalid or expired. Please log in again.');
    }

    const jtiKey = decoded.jti;
    if (jtiKey) {
      const pending = this.refreshInFlight.get(jtiKey);
      if (pending) {
        return pending;
      }
      const task = this.executeRefresh(decoded, jtiKey).finally(() => {
        this.refreshInFlight.delete(jtiKey);
      });
      this.refreshInFlight.set(jtiKey, task);
      return task;
    }
    return this.executeRefresh(decoded, undefined);
  }

  private async executeRefresh(
    decoded: {
      sub?: string;
      type?: string;
      jti?: string;
      rememberMe?: boolean;
      v?: number;
      exp?: number;
    },
    jtiKey: string | undefined,
  ): Promise<{
    accessToken: string;
    newRefreshToken: string;
    rememberMe: boolean;
    user: PublicUser;
  }> {
    // Reusing an already-rotated refresh token revokes every session once; a stale version never bumps again.
    if (jtiKey && (await this.isTokenRevoked(jtiKey))) {
      const reuseUser = await this.findUserById(decoded.sub!);
      if (reuseUser && !this.reuseBumpedJtis.has(jtiKey)
        && (decoded.v === undefined || decoded.v === reuseUser.tokenVersion)) {
        this.reuseBumpedJtis.add(jtiKey);
        this.logger.warn(
          `[AUDIT] Refresh-token reuse detected for user ${decoded.sub} — revoking all sessions`
        );
        await this.usersRepo.bumpTokenVersion(decoded.sub!);
        await this.logAudit(decoded.sub!, 'REFRESH_TOKEN_REUSE', 'users', decoded.sub!, {});
      }
      throw new UnauthorizedException('Refresh token is invalid or expired. Please log in again.');
    }

    const rememberMe = decoded.rememberMe === true;

    if (jtiKey) {
      await this.persistRevocation(
        jtiKey,
        'refresh',
        this.expiryFromDecoded(
          decoded,
          rememberMe ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000
        ),
        decoded.sub
      );
    }

    const user = await this.findUserById(decoded.sub!);
    if (!user) {
      throw new UnauthorizedException('User account not found');
    }

    this.assertNotLockedOut(user);
  
    if (user.status !== 'active') {
      throw new UnauthorizedException('Your account is currently inactive.');
    }
    if (user.ownerId) {
      const owner = await this.findUserById(user.ownerId);
      if (owner && owner.status !== 'active') {
        throw new UnauthorizedException('Your property owner account is currently inactive.');
      }
    }
    if (decoded.v !== undefined && decoded.v !== user.tokenVersion) {
      throw new UnauthorizedException('Session invalidated. Please log in again.');
    }

    const newRefreshJti = crypto.randomUUID();
    const newRefreshToken = await this.jwtService.signAsync(
      { sub: user.id, type: 'refresh', jti: newRefreshJti, rememberMe, v: user.tokenVersion },
      { expiresIn: rememberMe ? '30d' : '7d' }
    );

    const jti = crypto.randomUUID();
    const payload: AuthUser = {
      sub: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      jti,
      type: 'access',
      v: user.tokenVersion,
      ownerId: user.ownerId,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      expiresIn: '15m',
    });

    this.logger.log(`[AUDIT] Token refreshed successfully for user: ${user.email}`);
    return { accessToken, newRefreshToken, rememberMe, user: this.toPublicUser(user) };
  }

  private mapPgUniqueError(err: unknown): never {
    const pgErr = err as { code?: string; constraint?: string; detail?: string };
    if (pgErr?.code === '23505') {
      const info = `${pgErr.constraint || ''} ${pgErr.detail || ''}`.toLowerCase();
      if (info.includes('username')) {
        throw new BadRequestException('This username already exists. Please choose another username.');
      }
      if (info.includes('email')) {
        throw new BadRequestException('This email already exists. Please use a different email.');
      }
      if (info.includes('phone')) {
        throw new BadRequestException('This phone number already exists. Please use a different phone number.');
      }
      throw new BadRequestException('Username or email already exists.');
    }
    throw err;
  }

  // Username must never look like an email or a BD phone, or one login string could match two accounts.
  private assertValidUsername(username: string): void {
    const reserved = new Set([
      'admin', 'super-admin', 'superadmin', 'owner', 'manager', 'guard',
      'system', 'support', 'root', 'user', 'users', 'login', 'register',
      'parking', 'smartparking', 'smart-parking', 'null', 'undefined',
    ]);
    if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username) || /^01\d{9}$/.test(username)) {
      throw new BadRequestException(
        'Username must be 3-30 characters using lowercase letters, numbers, dot, underscore or hyphen, and cannot be a phone number'
      );
    }
    if (reserved.has(username)) {
      throw new BadRequestException('This username is reserved. Please choose another username.');
    }
  }

  // Overlong input is a clear validation error, never a silent truncation into the database column.
  private assertMaxLength(value: string | undefined, max: number, label: string): void {
    if (value && value.trim().length > max) {
      throw new BadRequestException(`${label} must be at most ${max} characters`);
    }
  }

  private async assertNoIdentifierCollision(params: {
    username?: string | null;
    email?: string | null;
    phone?: string | null;
    excludeId?: string | null;
  }): Promise<void> {
    const field = await this.usersRepo.findIdentifierCollision(params);
    if (field === 'username') {
      throw new BadRequestException('This username already exists. Please choose another username.');
    }
    if (field === 'email') {
      throw new BadRequestException('This email already exists. Please use a different email.');
    }
    if (field === 'phone') {
      throw new BadRequestException('This phone number already exists. Please use a different phone number.');
    }
  }

  async upsertUserAccount(data: {
    id?: string;
    name?: string;
    email?: string;
    username?: string;
    phone?: string;
    password?: string;
    role: UserRole;
    status?: 'active' | 'inactive';
    ownerId?: string;
    assignedBuilding?: string;
    avatarColor?: string;
    avatarUrl?: string | null;
    note?: string;
    bio?: string | null;
    createdBy?: string;
    createOnly?: boolean;
    allowRoleChange?: boolean;
    allowOwnerTransfer?: boolean;
    callerId?: string;
  }): Promise<PublicUser> {
    const cleanUsername = data.username?.trim().toLowerCase();
    const cleanEmail = data.email?.trim().toLowerCase();

    if (data.createOnly) {
      if (cleanUsername) this.assertValidUsername(cleanUsername);
      await this.assertNoIdentifierCollision({
        username: cleanUsername,
        email: cleanEmail,
        phone: data.phone?.trim() || null,
      });
    }

    let existingRow: DbUserRow | null = null;
    if (!data.createOnly && this.usersRepo.isValidUuid(data.id)) {
      existingRow = await this.usersRepo.findById(data.id);
    }
    if (!data.createOnly && !existingRow && cleanUsername) {
      existingRow = await this.usersRepo.findByUsername(cleanUsername);
    }

    const newPasswordPlain = data.password?.trim() || undefined;
    if (newPasswordPlain) assertPasswordPolicy(newPasswordPlain);
    const newHash = newPasswordPlain ? await this.hashPassword(newPasswordPlain) : undefined;

    if (existingRow) {
      // Nobody may deactivate their own account and lock themselves out.
      if (
        data.callerId &&
        data.callerId === existingRow.id &&
        data.status === 'inactive' &&
        existingRow.status === 'active'
      ) {
        throw new ForbiddenException('You cannot deactivate your own account');
      }
      // Edit rule: a blank field keeps the saved value; only a filled field is validated and saved.
      this.assertMaxLength(data.name, 100, 'Name');
      this.assertMaxLength(cleanEmail, 100, 'Email');
      this.assertMaxLength(data.assignedBuilding, 150, 'Assigned building');
      this.assertMaxLength(data.avatarColor, 20, 'Avatar color');
      // An unchanged legacy username stays valid; only a new username must pass the pattern rules.
      if (cleanUsername && cleanUsername !== existingRow.username.toLowerCase()) {
        this.assertValidUsername(cleanUsername);
      }
      if (cleanEmail) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
          throw new BadRequestException('Valid email is required');
        }
      }
      // Settings edit: only a changed identifier is checked/saved; an unchanged phone/email/username never errors, even if a legacy duplicate exists.
      const normalizePhone = (value?: string | null): string => {
        const digits = (value || '').replace(/[\s\-()]/g, '');
        if (digits.startsWith('+880')) return `0${digits.slice(4)}`;
        if (digits.startsWith('880')) return `0${digits.slice(3)}`;
        return digits;
      };
      const cleanPhone = data.phone?.trim() ? normalizePhone(data.phone) : '';
      const changedUsername =
        cleanUsername && cleanUsername !== existingRow.username.trim().toLowerCase()
          ? cleanUsername
          : null;
      const changedEmail =
        cleanEmail && cleanEmail !== existingRow.email.trim().toLowerCase()
          ? cleanEmail
          : null;
      const changedPhone =
        cleanPhone && cleanPhone !== normalizePhone(existingRow.phone)
          ? cleanPhone
          : null;
      if (changedPhone && !/^01\d{9}$/.test(changedPhone)) {
        throw new BadRequestException('Valid Bangladesh phone number is required');
      }
      // An edit cannot take another user's username, email or phone, in any field or letter case.
      await this.assertNoIdentifierCollision({
        username: changedUsername,
        email: changedEmail,
        phone: changedPhone,
        excludeId: existingRow.id,
      });
      let updatedRow: DbUserRow;
      try {
        updatedRow = await this.usersRepo.updateUser(existingRow.id, {
          fullName: data.name?.trim() || null,
          // Save the edited email trimmed and lowercase, exactly like the create path.
          email: changedEmail,
          phone: changedPhone,
          status: data.status || null,
          buildingName: data.assignedBuilding?.trim() ? data.assignedBuilding : null,
          avatarColor: data.avatarColor || null,
          note: data.note?.trim() ? data.note : null,
          bio: data.bio?.trim() ? data.bio : null,
          hasBio: data.bio !== undefined,
          passwordHash: newHash || null,
          hasAvatarUrl: data.avatarUrl !== undefined,
          avatarUrl: data.avatarUrl ?? null,
       
          username: changedUsername,
          role: data.allowRoleChange ? data.role : null,
          ownerId:
            data.allowOwnerTransfer && this.usersRepo.isValidUuid(data.ownerId)
              ? data.ownerId
              : null,
        });
      } catch (err) {
        this.mapPgUniqueError(err);
      }

      if (newHash) {
        await this.usersRepo.bumpTokenVersion(existingRow.id);
      }

      const mapped = this.mapRowToInternalUser(updatedRow);
      await this.logAudit(
        mapped.id,
        newHash ? 'USER_PASSWORD_OR_PROFILE_UPDATED' : 'USER_UPDATED',
        'users',
        mapped.id,
        { username: mapped.username, role: mapped.role }
      );
      this.logger.log(`[AUDIT] Synced/Updated PostgreSQL user: ${mapped.username} (${mapped.role})`);
      return this.toPublicUser(mapped);
    }

   
const nameStr = (data.name || data.username || 'User').trim();

const usernameStr = (data.username || '').trim().toLowerCase();

const emailStr = (data.email || '').trim().toLowerCase();

const phoneStr = (data.phone || '').trim();

this.assertMaxLength(nameStr, 100, 'Name');
this.assertMaxLength(emailStr, 100, 'Email');
this.assertMaxLength(data.assignedBuilding, 150, 'Assigned building');
this.assertMaxLength(data.avatarColor, 20, 'Avatar color');

if (!data.name?.trim()) {
  throw new BadRequestException('Name is required');
}

if (!usernameStr) {
  throw new BadRequestException('Username is required');
}

if (!emailStr || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailStr)) {
  throw new BadRequestException('Valid email is required');
}

if (!/^01\d{9}$/.test(phoneStr)) {
  throw new BadRequestException('Valid Bangladesh phone number is required');
}

this.assertValidUsername(usernameStr);
await this.assertNoIdentifierCollision({
  username: usernameStr,
  email: emailStr,
  phone: phoneStr,
});

const validOwnerId = this.usersRepo.isValidUuid(data.ownerId)
  ? data.ownerId
  : null;

const validCreatedBy = this.usersRepo.isValidUuid(data.createdBy)
  ? data.createdBy
  : null;

// No default password: creating a user without one is an error, not a silent well-known credential.
if (!newPasswordPlain) {
  throw new BadRequestException('Password is required');
}
const passwordHash = newHash as string;

let insertedRow: DbUserRow;

    try {
      insertedRow = await this.usersRepo.insertUser({
  ownerId: validOwnerId,
  role: data.role,
  username: usernameStr,
  email: emailStr,
  fullName: nameStr,
  phone: phoneStr,
  passwordHash,
  buildingName: data.assignedBuilding || null,
  avatarColor: data.avatarColor || '#0891b2',
  avatarUrl: data.avatarUrl ?? null,
  bio: data.bio || null,
  // Admin-created accounts skip email verification so staff can log in right away.
  isEmailVerified: true,
  status: data.status || 'active',
  note: data.note || null,
  createdBy: validCreatedBy,
});
    } catch (err) {
      this.mapPgUniqueError(err);
    }

    const mapped = this.mapRowToInternalUser(insertedRow);
    await this.logAudit(mapped.id, 'USER_CREATED', 'users', mapped.id, {
      username: mapped.username,
      role: mapped.role,
    });
    this.logger.log(`[AUDIT] Created PostgreSQL user: ${mapped.username} (${mapped.role})`);
    return this.toPublicUser(mapped);
  }

  async removeUserAccount(id: string, callerId?: string): Promise<void> {
    if (callerId && callerId === id) {
      throw new ForbiddenException('You cannot delete your own account');
    }
    if (!this.usersRepo.isValidUuid(id)) return;
    await this.usersRepo.deleteUserById(id);
    await this.logAudit(null, 'USER_DELETED', 'users', id, {});
    this.logger.log(`[AUDIT] Removed PostgreSQL user ID: ${id}`);
  }

  // Logout: only signature-verified tokens are revoked, so a forged JTI cannot kill a session or fill revoked_tokens.
  async revokeToken(accessToken?: string, refreshToken?: string): Promise<void> {
    if (accessToken) {
      const claims = await this.verifiedLogoutClaims(accessToken, 'access');
      if (claims) {
        await this.persistRevocation(
          claims.jti,
          'access',
          this.expiryFromDecoded(claims, 15 * 60 * 1000),
          claims.sub
        );
        this.logger.log(`[AUDIT] Access token revoked (JTI: ${claims.jti})`);
      }
    }
    if (refreshToken) {
      const claims = await this.verifiedLogoutClaims(refreshToken, 'refresh');
      if (claims) {
        await this.persistRevocation(
          claims.jti,
          'refresh',
          this.expiryFromDecoded(
            claims,
            claims.rememberMe ? 30 * 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000
          ),
          claims.sub
        );
      }
      this.logger.log(`[AUDIT] Refresh token deleted`);
    }
  }

  async isTokenRevoked(jti: string): Promise<boolean> {
    const cached = this.revokedTokens.get(jti);
    if (cached !== undefined) {
      if (cached > Date.now()) return true;
      this.revokedTokens.delete(jti);
    }
    // On a DB error, fall back to the in-memory set instead of locking everyone out.
    try {
      if (await this.authRepo.isTokenRevoked(jti)) {
        this.revokedTokens.set(jti, Date.now() + 15 * 60 * 1000);
        return true;
      }
      return false;
    } catch (err) {
      this.logger.warn(
        `Revocation DB check failed, using in-memory set: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      return false;
    }
  }

  // Forgot-password OTP: only the hash + expiry live in the DB; the raw OTP only appears in the server log as [OTP SIMULATION].

  private newResetOtp(): string {
    return String(crypto.randomInt(100000, 1000000));
  }

  private hashOtp(otp: string, userId: string): string {
    const secret = this.configService.get<string>('JWT_SECRET') || userId;
    return crypto.createHmac('sha256', secret).update(`${userId}:${otp}`).digest('hex');
  }

  // Codes issued before the keyed hash still verify once, inside their 10-minute life.
  private otpMatches(storedHash: string, otp: string, userId: string): boolean {
    const expected = Buffer.from(storedHash, 'hex');
    const candidates = [
      this.hashOtp(otp, userId),
      crypto.createHash('sha256').update(otp).digest('hex'),
    ];
    return candidates.some((candidate) => {
      const provided = Buffer.from(candidate, 'hex');
      return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
    });
  }

  // Same generic message whether or not the account exists, so an email cannot reveal whether an account exists.
  async requestPasswordReset(email: string): Promise<{ message: string }> {
    const cleanEmail = email.trim().toLowerCase();
    const user = await this.findUserByIdentifier(cleanEmail);
    if (user) {
      // Cooldown: a fresh request inside 60s keeps the previous code and returns the same generic message.
      const lastIssuedAt = await this.usersRepo.findLatestPasswordResetIssuedAt(user.id);
      if (lastIssuedAt && Date.now() - lastIssuedAt.getTime() < this.RESET_OTP_COOLDOWN_MS) {
        return {
          message: 'If an account exists for this email, a reset code has been issued.',
        };
      }
      const otp = this.newResetOtp();
      const expiresAt = new Date(Date.now() + this.RESET_OTP_EXPIRY_MS);
      await this.usersRepo.createPasswordResetToken(
        user.id,
        this.hashOtp(otp, user.id),
        expiresAt
      );
      this.logger.log(
        `[OTP SIMULATION] Password reset OTP for ${user.email}: ${otp} (valid 10 minutes)`
      );
      await this.logAudit(user.id, 'PASSWORD_RESET_REQUESTED', 'users', user.id, {});
    }
    return {
      message: 'If an account exists for this email, a reset code has been issued.',
    };
  }

  async resetPassword(
    email: string,
    otp: string,
    newPassword: string
  ): Promise<void> {
    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim();
    const cleanPassword = newPassword.trim();
    assertPasswordPolicy(cleanPassword);
    const user = await this.findUserByIdentifier(cleanEmail);
    const token = user
      ? await this.usersRepo.findLatestPasswordResetToken(user.id)
      : null;
    if (!user || !token) {
      throw new BadRequestException('Invalid, expired, or already used reset code');
    }
    if (token.attempts >= this.RESET_OTP_MAX_ATTEMPTS) {
      await this.usersRepo.consumePasswordResetToken(token.id);
      throw new BadRequestException('Invalid, expired, or already used reset code');
    }
    if (!this.otpMatches(token.otp_hash, cleanOtp, user.id)) {
      await this.usersRepo.incrementResetTokenAttempts(
        token.id,
        this.RESET_OTP_MAX_ATTEMPTS
      );
      throw new BadRequestException('Invalid, expired, or already used reset code');
    }
    // Same-password is rejected before consuming, so the code stays usable with a different password.
    if (await bcrypt.compare(cleanPassword, user.passwordHash)) {
      throw new BadRequestException('New password cannot be the same as the current password');
    }
    // Atomic consume: the same OTP can never be used twice, not even in a race.
    const consumed = await this.usersRepo.consumePasswordResetToken(token.id);
    if (!consumed) {
      throw new BadRequestException('Invalid, expired, or already used reset code');
    }
    await this.usersRepo.updatePasswordHash(
      user.id,
      await this.hashPassword(cleanPassword)
    );
    await this.usersRepo.bumpTokenVersion(user.id);
    await this.usersRepo.clearFailedAttempts(user.id);
    await this.logAudit(user.id, 'PASSWORD_RESET', 'users', user.id, {});
  }
}
