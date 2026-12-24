
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PERMISSION_DEFINITIONS,
  getPermissionsForRole,
  type PermissionCode,
  type UserRole,
} from '@smart-parking/shared-types';
import type { AuthenticatedRequest } from './guards/jwt-auth.guard';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { UsersRepository } from '../user-management/users.repository';

const PERMISSIONS_KEY = 'permissions';
export const Permissions = (...codes: PermissionCode[]) =>
  SetMetadata(PERMISSIONS_KEY, codes);

const PERMISSIONS_ANY_KEY = 'permissionsAny';
// Any-of variant: holding at least one listed code opens the route (e.g. guard subscriptions list).
export const PermissionsAny = (...codes: PermissionCode[]) =>
  SetMetadata(PERMISSIONS_ANY_KEY, codes);

// Re-exported from shared-types so existing backend imports keep working unchanged.
export { getPermissionsForRole };

function roleHasPermission(role: UserRole, code: PermissionCode): boolean {
  // Fail closed: an unknown code denies access instead of crashing with a 500.
  const definition = PERMISSION_DEFINITIONS[code];
  if (!definition) return false;
  return (definition.roles as readonly UserRole[]).includes(role);
}

// Default-deny: a handler without @Permissions stays closed to everyone.
@Injectable()
export class PermissionsGuard implements CanActivate {
  private readonly logger = new Logger(PermissionsGuard.name);

  // The audit repo is optional so unit harnesses can build the guard without a database.
  constructor(
    private readonly reflector: Reflector,
    @Optional() private readonly usersRepo?: UsersRepository,
  ) {}

  // A denied request is written to audit_logs (best effort) so the team can see who tried what.
  private async logDenial(
    req: AuthenticatedRequest,
    reason: string,
    required: PermissionCode[],
    missing: PermissionCode[],
  ): Promise<void> {
    if (!this.usersRepo) return;
    try {
      const method = req.method || 'UNKNOWN';
      const path = req.path || req.url || '/';
      await this.usersRepo.insertAuditLog(
        req.user?.sub ?? null,
        'PERMISSION_DENIED',
        'route',
        `${method} ${path}`.slice(0, 100),
        {
          reason,
          method,
          path,
          role: req.user?.role ?? null,
          required,
          missing,
          ip: req.ip ?? null,
        },
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`403 audit log insert skipped: ${msg}`);
    }
  }

  canActivate(context: ExecutionContext): boolean {
    // Public routes carry no permission code, so they skip this guard too.
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const requiredCodes =
      this.reflector.getAllAndOverride<PermissionCode[]>(PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const anyCodes =
      this.reflector.getAllAndOverride<PermissionCode[]>(PERMISSIONS_ANY_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (requiredCodes.length === 0 && anyCodes.length === 0) {
      // Default-deny: a route without a permission code stays closed, and the attempt is audited.
      void this.logDenial(req, 'no-permission-assigned', [], []);
      throw new ForbiddenException(
        'Insufficient permissions: no permission code assigned to this route',
      );
    }

    if (!req.user) {
      // No authenticated user reached this guard: deny and audit the attempt.
      const allCodes = [...requiredCodes, ...anyCodes];
      void this.logDenial(req, 'no-user', allCodes, allCodes);
      throw new ForbiddenException('Insufficient permissions');
    }

    const missing = requiredCodes.filter(
      (code) => !roleHasPermission(req.user!.role, code),
    );
    // Any-of codes pass when the role holds at least one of them; otherwise all count as missing.
    const anyMissing =
      anyCodes.length > 0 &&
      !anyCodes.some((code) => roleHasPermission(req.user!.role, code))
        ? anyCodes
        : [];
    const allMissing = [...missing, ...anyMissing];
    if (allMissing.length > 0) {
      // The user's role lacks one or more required permissions: deny and audit which ones.
      void this.logDenial(
        req,
        'missing-permission',
        [...requiredCodes, ...anyCodes],
        allMissing,
      );
      throw new ForbiddenException(
        `Insufficient permissions: missing ${allMissing.join(', ')}`,
      );
    }

    return true;
  }
}
