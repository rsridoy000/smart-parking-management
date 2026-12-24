import { Injectable, effect, inject, signal } from '@angular/core';
import { Observable, tap } from 'rxjs';
import {
  PERMISSION_DEFINITIONS,
  type PermissionCode,
} from '@smart-parking/shared-types';
import { User, UserRole } from '../../shared/models/user.model';
import { AuthService } from '../auth/auth.service';
import { emitSessionClear } from './session-state.util';

// Display state only: there is no local login any more; the server session is the source of truth.
@Injectable({
  providedIn: 'root',
})
export class RoleService {
  private authService = inject(AuthService);

  // No user yet means no role: never display or grant super-admin before login resolves.
  currentRole = signal<UserRole | null>(null);
  currentUser = signal<User | null>(null);
  isLoggedIn = signal<boolean>(false);

  constructor() {
    effect(
      () => {
        const authUser = this.authService.currentUser();
        if (this.authService.isAuthenticated() && authUser) {
          this.setCurrentUserFromAuth(authUser);
        } else if (!this.authService.isAuthenticated()) {
          this.currentUser.set(null);
          this.currentRole.set(null);
          this.isLoggedIn.set(false);
        }
      },
      { allowSignalWrites: true }
    );
  }

  logout(): Observable<boolean> {
    return this.authService.logout().pipe(
      tap((ok) => {
        if (ok) {
          emitSessionClear();
          this.currentUser.set(null);
          this.currentRole.set(null);
          this.isLoggedIn.set(false);
        }
      })
    );
  }

  setCurrentUserFromAuth(user: User): void {
    this.currentUser.set(user);
    this.currentRole.set(user.role);
    this.isLoggedIn.set(true);
  }

  updateCurrentUser(updated: Partial<User>): void {
    const current = this.currentUser();
    if (!current) return;
    let avatarInitials = current.avatarInitials;
    if (updated.name && updated.name.trim()) {
      avatarInitials = this.getInitials(updated.name);
    }

    const merged: User = {
      ...current,
      ...updated,
      avatarInitials: updated.avatarInitials || avatarInitials,
    };

    this.currentUser.set(merged);
    this.currentRole.set(merged.role);
  }

  getInitials(name: string): string {
    if (!name) return 'SP';
    const parts = name.trim().split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  hasAccess(allowedRoles: UserRole[]): boolean {
    const role = this.currentRole();
    return role !== null && allowedRoles.includes(role);
  }

  // Code-based check against the shared permission registry: one map drives frontend and backend alike.
  hasPermission(code: PermissionCode): boolean {
    // Fail closed: an unknown code hides the action instead of showing it.
    const definition = PERMISSION_DEFINITIONS[code];
    const role = this.currentRole();
    if (!definition || role === null) return false;
    return (definition.roles as readonly UserRole[]).includes(role);
  }
}
