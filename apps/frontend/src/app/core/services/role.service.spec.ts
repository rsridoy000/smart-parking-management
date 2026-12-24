import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../auth/auth.service';
import { User } from '../../shared/models/user.model';
import { RoleService } from './role.service';

describe('RoleService', () => {
  const authStub = {
    currentUser: signal<User | null>(null),
    isAuthenticated: signal(false),
  };

  beforeEach(() => {
    authStub.currentUser.set(null);
    authStub.isAuthenticated.set(false);
    TestBed.configureTestingModule({
      providers: [{ provide: AuthService, useValue: authStub }],
    });
  });

  it('starts with no role and grants nothing before login', () => {
    const service = TestBed.inject(RoleService);
    TestBed.flushEffects();
    expect(service.currentRole()).toBeNull();
    expect(service.hasPermission('dashboard.view')).toBeFalse();
    expect(service.hasAccess(['super-admin'])).toBeFalse();
  });

  it('guard has no payments.view, manager does', () => {
    const service = TestBed.inject(RoleService);
    service.setCurrentUserFromAuth({
      id: 'g1', name: 'Guard One', email: 'g@example.com',
      role: 'guard', avatarInitials: 'GO',
    });
    expect(service.currentRole()).toBe('guard');
    expect(service.hasPermission('payments.view')).toBeFalse();
    service.setCurrentUserFromAuth({
      id: 'm1', name: 'Manager One', email: 'm@example.com',
      role: 'manager', avatarInitials: 'MO',
    });
    expect(service.hasPermission('payments.view')).toBeTrue();
  });

  it('clears the role again when the session ends', () => {
    const service = TestBed.inject(RoleService);
    authStub.currentUser.set({
      id: 'o1', name: 'Owner One', email: 'o@example.com',
      role: 'owner', avatarInitials: 'OO',
    });
    authStub.isAuthenticated.set(true);
    TestBed.flushEffects();
    expect(service.currentRole()).toBe('owner');
    authStub.currentUser.set(null);
    authStub.isAuthenticated.set(false);
    TestBed.flushEffects();
    expect(service.currentRole()).toBeNull();
    expect(service.currentUser()).toBeNull();
  });
});
