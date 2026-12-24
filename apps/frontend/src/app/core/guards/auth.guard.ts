import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from '../auth/auth.service';
import { RoleService } from '../services/role.service';
import { map, catchError, of } from 'rxjs';

// Every navigation re-verifies against the backend (GET /api/auth/me); there is no localStorage fallback.
export const authGuard: CanActivateFn = () => {
  const authService = inject(AuthService);
  const roleService = inject(RoleService);
  const router = inject(Router);

  return authService.checkSession().pipe(
    map((isAuth) => {
      if (isAuth && authService.currentUser()) {
        roleService.setCurrentUserFromAuth(authService.currentUser()!);
        return true;
      }

      return router.createUrlTree(['/login']);
    }),
    catchError(() => {
      return of(router.createUrlTree(['/login']));
    })
  );
};
