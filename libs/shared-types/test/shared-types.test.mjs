// Basic tests for the shared permission registry and password policy (node:test, no extra deps).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_PERMISSION_CODES,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
  PERMISSION_DEFINITIONS,
  getPasswordPolicyError,
  getPermissionsForRole,
} from '../dist/index.js';

describe('permission registry', () => {
  test('guard has exactly the 16 expected permission codes', () => {
    assert.deepEqual(getPermissionsForRole('guard'), [
      'dashboard.view',
      'parking.slots.view',
      'parking.zones.view',
      'entry-exit.view',
      'entry-exit.process',
      'registrations.view',
      'registrations.create',
      'subscriptions.view',
      'subscriptions.renew',
      'packages.view',
      'refunds.view',
      'refunds.request',
      'profile.view',
      'profile.sync',
      'profile.change-password',
      'member.invoice.create',
    ]);
  });

  test('manager can view and manage packages, guard stays view-only', () => {
    const manager = getPermissionsForRole('manager');
    assert.ok(manager.includes('packages.view'));
    assert.ok(manager.includes('packages.manage'));
    const guard = getPermissionsForRole('guard');
    assert.ok(guard.includes('packages.view'));
    assert.ok(!guard.includes('packages.manage'));
  });

  test('guard cannot view payment history', () => {
    assert.ok(!getPermissionsForRole('guard').includes('payments.view'));
    assert.ok(getPermissionsForRole('manager').includes('payments.view'));
  });

  test('getPermissionsForRole: super-admin holds every code, owner cannot create owners', () => {
    assert.deepEqual(getPermissionsForRole('super-admin'), ALL_PERMISSION_CODES);
    const owner = getPermissionsForRole('owner');
    assert.ok(owner.includes('packages.manage'));
    assert.ok(owner.includes('refunds.decide'));
    assert.ok(!owner.includes('users.create'));
    assert.ok(!owner.includes('users.manage'));
  });

  test('getPermissionsForRole returns only real codes, without duplicates', () => {
    for (const role of ['super-admin', 'owner', 'manager', 'guard']) {
      const codes = getPermissionsForRole(role);
      assert.equal(new Set(codes).size, codes.length, `${role} has duplicate codes`);
      for (const code of codes) assert.ok(ALL_PERMISSION_CODES.includes(code));
    }
    // An unknown role fails closed with an empty list instead of throwing.
    assert.deepEqual(getPermissionsForRole('nobody'), []);
  });

  test('every registry entry has a component, description and at least one role', () => {
    assert.equal(ALL_PERMISSION_CODES.length, Object.keys(PERMISSION_DEFINITIONS).length);
    for (const [code, definition] of Object.entries(PERMISSION_DEFINITIONS)) {
      assert.ok(definition.component, `${code} is missing a component`);
      assert.ok(definition.description, `${code} is missing a description`);
      assert.ok(definition.roles.length > 0, `${code} is granted to no role`);
    }
  });
});

describe('password policy', () => {
  test('accepts a password with upper, lower, number and symbol', () => {
    assert.equal(getPasswordPolicyError('Abcdef1!'), null);
    // Exactly the minimum length is fine when every character class is present.
    assert.equal(getPasswordPolicyError('Abcde12!'), null);
  });

  test('rejects empty and too-short passwords', () => {
    assert.equal(PASSWORD_MIN_LENGTH, 8);
    assert.match(getPasswordPolicyError(''), /at least 8 characters/);
    assert.match(getPasswordPolicyError('Ab1!'), /at least 8 characters/);
  });

  test('rejects a password missing any character class', () => {
    assert.equal(getPasswordPolicyError('abcdef1!'), PASSWORD_POLICY_MESSAGE); // no uppercase
    assert.equal(getPasswordPolicyError('ABCDEF1!'), PASSWORD_POLICY_MESSAGE); // no lowercase
    assert.equal(getPasswordPolicyError('Abcdefg!'), PASSWORD_POLICY_MESSAGE); // no number
    assert.equal(getPasswordPolicyError('Abcdef12'), PASSWORD_POLICY_MESSAGE); // no symbol
  });
});
