import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { UserRole } from '@smart-parking/shared-types';
import { AuthService } from '../../auth/auth.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

export const AUTH_COOKIE_NAME = 'sp_token';
export const REFRESH_COOKIE_NAME = 'sp_refresh_token';

export interface AuthUser {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  jti?: string;
  // Token kind: access tokens carry 'access'; a refresh token must never work as an access token.
  type?: string;
  ownerId?: string;
  // Session version (users.token_version): bumped on password change / refresh-token reuse, so old tokens stop working.
  v?: number;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwtService: JwtService,
    private readonly authService: AuthService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Public routes (login, health check) skip authentication entirely.
    if (
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    ) {
      return true;
    }
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    // Cookie-only auth: the frontend never sends Bearer tokens, and accepting them would widen the attack surface.
    const token = req.cookies?.[AUTH_COOKIE_NAME];

    if (!token) {
      throw new UnauthorizedException('Authentication required. Please log in.');
    }

    try {
      const payload = await this.jwtService.verifyAsync<AuthUser>(token);

      // A refresh token in the access cookie is token-type confusion: reject anything not issued as access (legacy access tokens have no type and expire within 15 minutes).
      if (payload.type && payload.type !== 'access') {
        throw new UnauthorizedException('Invalid or expired session. Please log in again.');
      }

      if (payload.jti && (await this.authService.isTokenRevoked(payload.jti))) {
        throw new UnauthorizedException('Session has been revoked or logged out');
      }

      // The token alone is not proof the account is still valid: a deactivated/deleted user must stop working within one access-token lifetime.
      const user = await this.authService.findAuthStateById(payload.sub);
      if (!user) {
        throw new UnauthorizedException('Invalid or expired session. Please log in again.');
      }
      if (user.status !== 'active') {
        throw new UnauthorizedException('Your account is currently inactive.');
      }
      // Staff without a living owner are orphaned (owner deleted) and must not pass.
      if ((user.role === 'manager' || user.role === 'guard') && !user.ownerId) {
        throw new UnauthorizedException('Your property owner account no longer exists. Please contact the administrator.');
      }
      if (user.ownerId) {
        const owner = await this.authService.findAuthStateById(user.ownerId);
        if (!owner) {
          throw new UnauthorizedException('Your property owner account no longer exists. Please contact the administrator.');
        }
        if (owner.status !== 'active') {
          throw new UnauthorizedException('Your property owner account is currently inactive.');
        }
      }
      if (
        payload.v !== undefined &&
        user.tokenVersion !== undefined &&
        payload.v !== user.tokenVersion
      ) {
        throw new UnauthorizedException(
          'Session invalidated (password or security changed). Please log in again.'
        );
      }
      // Fresh role and owner from the DB, not the login-time claims in the token.
      payload.role = user.role;
      payload.ownerId = user.ownerId;

      req.user = payload;
      return true;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('Invalid or expired session. Please log in again.');
    }
  }
}
