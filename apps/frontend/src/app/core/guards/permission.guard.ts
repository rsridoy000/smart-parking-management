import { inject } from '@angular/core';
import { CanActivateFn, Router, ActivatedRouteSnapshot } from '@angular/router';
import { type PermissionCode } from '@smart-parking/shared-types';
import { AuthService } from '../auth/auth.service';
import { RoleService } from '../services/role.service';
import { UserRole } from '../../shared/models/user.model';
import { map, catchError, of } from 'rxjs';

// Unified route guard: verifies session via /api/auth/me, checks the shared
// permission code, and (when specified on role-split URLs) restricts to allowed roles.
export const permissionGuard: CanActivateFn = (route: ActivatedRouteSnapshot) => {
  const authService = inject(AuthService);
  const roleService = inject(RoleService);
  const router = inject(Router);

  const requiredCode = route.data?.['permission'] as PermissionCode | undefined;
  const allowedRoles = route.data?.['roles'] as UserRole[] | undefined;

  // Denied users land on the dashboard, which every role can view.
  const deny = (): import('@angular/router').UrlTree =>
    router.createUrlTree(['/dashboard']);

  return authService.checkSession().pipe(
    map((isAuth) => {
      if (isAuth && authService.currentUser()) {
        const verifiedUser = authService.currentUser()!;
        roleService.setCurrentUserFromAuth(verifiedUser);

        // Fail closed: a route without a known permission code stays closed to everyone.
        if (!requiredCode || !roleService.hasPermission(requiredCode)) {
          return deny();
        }

        // Enforce role-prefix isolation for role-split management routes
        if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(verifiedUser.role)) {
          return deny();
        }

        return true;
      }

      return router.createUrlTree(['/login']);
    }),
    catchError(() => of(router.createUrlTree(['/login'])))
  );
};
