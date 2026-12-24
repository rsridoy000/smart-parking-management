// Basic backend tests (node:test, no extra deps): password policy, permission guard, email normalization.
// The compiled dist is tested, so `npm test` builds first and a stale dist can never pass silently.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { BadRequestException, ForbiddenException } = require('@nestjs/common');
const { assertPasswordPolicy, getPasswordPolicyError } = require('../dist/auth/password-policy.js');
const { PermissionsGuard } = require('../dist/common/permissions.js');
const { UsersRepository, preferencesFromRow } = require('../dist/user-management/users.repository.js');
const { SyncProfileDto } = require('../dist/user-management/user-management.dto.js');
const { plainToInstance } = require('class-transformer');

describe('password policy (backend assertPasswordPolicy)', () => {
  test('a strong password passes without throwing', () => {
    assert.doesNotThrow(() => assertPasswordPolicy('Abcdef1!'));
    assert.equal(getPasswordPolicyError('Abcdef1!'), null);
  });

  test('a weak password is rejected with BadRequestException', () => {
    for (const weak of ['', 'Ab1!', 'abcdefgh', 'ABCDEFGH', 'Abcdefgh', 'Abcdef12', 'abcdef1!']) {
      assert.throws(() => assertPasswordPolicy(weak), BadRequestException, `weak password accepted: "${weak}"`);
    }
  });

  test('the rejection message explains the policy', () => {
    assert.throws(() => assertPasswordPolicy('short'), /at least 8 characters/);
    assert.throws(() => assertPasswordPolicy('abcdefgh'), /uppercase letter, a lowercase letter, a number and a symbol/);
  });
});

// A fake reflector returns the route metadata the guard would read from decorators.
function makeGuard({ isPublic = false, codes, anyCodes } = {}) {
  const reflector = {
    getAllAndOverride: (key) =>
      key === 'isPublic' ? isPublic : key === 'permissionsAny' ? anyCodes : codes,
  };
  // No users repository: denial audit logging is skipped, exactly like a unit harness.
  return new PermissionsGuard(reflector);
}

// A fake execution context carrying only what the guard reads: the request and its user.
function makeContext(user) {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => ({ user, method: 'GET', path: '/api/test' }),
    }),
  };
}

const asRole = (role) => ({ sub: 'user-1', role });

describe('permission guard (PermissionsGuard)', () => {
  test('guard has no payments.view, so payment history is forbidden', () => {
    const guard = makeGuard({ codes: ['payments.view'] });
    assert.throws(() => guard.canActivate(makeContext(asRole('guard'))), ForbiddenException);
    assert.equal(guard.canActivate(makeContext(asRole('manager'))), true);
  });

  test('owner and manager have packages.manage, guard is view-only', () => {
    const manage = makeGuard({ codes: ['packages.manage'] });
    assert.equal(manage.canActivate(makeContext(asRole('manager'))), true);
    assert.equal(manage.canActivate(makeContext(asRole('owner'))), true);
    assert.throws(() => manage.canActivate(makeContext(asRole('guard'))), ForbiddenException);
    const view = makeGuard({ codes: ['packages.view'] });
    assert.equal(view.canActivate(makeContext(asRole('manager'))), true);
    assert.equal(view.canActivate(makeContext(asRole('guard'))), true);
  });

  test('every role renews and gate-exits; subscriptions manage stays super, owner, manager', () => {
    const exit = makeGuard({ codes: ['entry-exit.process'] });
    const renew = makeGuard({ codes: ['subscriptions.renew'] });
    for (const role of ['super-admin', 'owner', 'manager', 'guard']) {
      assert.equal(exit.canActivate(makeContext(asRole(role))), true);
      assert.equal(renew.canActivate(makeContext(asRole(role))), true);
    }
    const manage = makeGuard({ codes: ['subscriptions.manage'] });
    for (const role of ['super-admin', 'owner', 'manager']) {
      assert.equal(manage.canActivate(makeContext(asRole(role))), true);
    }
    assert.throws(() => manage.canActivate(makeContext(asRole('guard'))), ForbiddenException);
  });

  test('any-of codes open the guard subscriptions list but stay closed without either code', () => {
    const list = makeGuard({ anyCodes: ['registrations.view', 'subscriptions.view'] });
    assert.equal(list.canActivate(makeContext(asRole('guard'))), true);
    assert.equal(list.canActivate(makeContext(asRole('manager'))), true);
    const neither = makeGuard({ anyCodes: ['payments.view', 'users.view'] });
    assert.throws(() => neither.canActivate(makeContext(asRole('guard'))), ForbiddenException);
  });

  test('only super-admin can create owners', () => {
    const guard = makeGuard({ codes: ['users.create'] });
    assert.equal(guard.canActivate(makeContext(asRole('super-admin'))), true);
    assert.throws(() => guard.canActivate(makeContext(asRole('owner'))), ForbiddenException);
  });

  test('a route without a permission code stays closed to everyone (default-deny)', () => {
    for (const codes of [undefined, []]) {
      const guard = makeGuard({ codes });
      assert.throws(() => guard.canActivate(makeContext(asRole('super-admin'))), ForbiddenException);
    }
  });

  test('a public route skips the guard, and a missing user is denied', () => {
    const open = makeGuard({ isPublic: true, codes: undefined });
    assert.equal(open.canActivate(makeContext(undefined)), true);
    const closed = makeGuard({ codes: ['dashboard.view'] });
    assert.throws(() => closed.canActivate(makeContext(undefined)), ForbiddenException);
  });

  test('an unknown permission code fails closed instead of crashing', () => {
    const guard = makeGuard({ codes: ['no.such.code'] });
    assert.throws(() => guard.canActivate(makeContext(asRole('super-admin'))), ForbiddenException);
  });
});

// A fake database records every query so tests can assert the exact parameters sent to Postgres.
function makeRepo(rows = []) {
  const calls = [];
  const db = {
    query: async (sql, params) => {
      calls.push({ sql, params });
      return { rows };
    },
  };
  return { repo: new UsersRepository(db), calls };
}

describe('email/username lowercase and duplicate check (UsersRepository)', () => {
  test('duplicate check trims and lowercases username and email before querying', async () => {
    const { repo, calls } = makeRepo([{ username: 'ridoy', email: 'foo@example.com' }]);
    const dup = await repo.findDuplicateUsernameOrEmail('  RIDOY ', '  Foo@Example.COM ');
    assert.deepEqual(calls[0].params, ['ridoy', 'foo@example.com', null]);
    assert.deepEqual(dup, { username: 'ridoy', email: 'foo@example.com' });
  });

  test('duplicate check returns null when no row matches', async () => {
    const { repo } = makeRepo([]);
    assert.equal(await repo.findDuplicateUsernameOrEmail('newuser', 'new@example.com'), null);
  });

  test('an edit excludes its own row, and a non-uuid exclude id is ignored', async () => {
    const ownId = '123e4567-e89b-42d3-a456-426614174000';
    const { repo, calls } = makeRepo([]);
    await repo.findDuplicateUsernameOrEmail('ridoy', 'foo@example.com', ownId);
    assert.equal(calls[0].params[2], ownId);
    await repo.findDuplicateUsernameOrEmail('ridoy', 'foo@example.com', 'not-a-uuid');
    assert.equal(calls[1].params[2], null);
  });

  test('empty username/email become null so they never match a real row', async () => {
    const { repo, calls } = makeRepo([]);
    await repo.findDuplicateUsernameOrEmail('', undefined);
    assert.deepEqual(calls[0].params, [null, null, null]);
  });

  test('insert stores username and email trimmed and lowercase', async () => {
    const { repo, calls } = makeRepo([{ id: 'x' }]);
    await repo.insertUser({
      ownerId: null,
      role: 'guard',
      username: '  GuardOne ',
      email: ' Guard@Example.COM ',
      fullName: 'Guard One',
      phone: '01712345678',
      passwordHash: 'hash',
      buildingName: null,
      avatarColor: '#0891b2',
      isEmailVerified: true,
      status: 'active',
    });
    assert.equal(calls[0].params[2], 'guardone');
    assert.equal(calls[0].params[3], 'guard@example.com');
  });

  test('update stores an edited email and username trimmed and lowercase', async () => {
    const { repo, calls } = makeRepo([{ id: 'x' }]);
    await repo.updateUser('123e4567-e89b-42d3-a456-426614174000', {
      fullName: null,
      email: '  NewMail@Example.COM ',
      phone: null,
      status: null,
      buildingName: null,
      avatarColor: null,
      note: null,
      bio: null,
      passwordHash: null,
      hasAvatarUrl: false,
      avatarUrl: null,
      username: '  NewName ',
    });
    assert.equal(calls[0].params[2], 'newmail@example.com');
    assert.equal(calls[0].params[12], 'newname');
  });

  test('login identifier lookup is case-insensitive', async () => {
    const { repo, calls } = makeRepo([]);
    await repo.findByIdentifier('  Foo@Example.COM ');
    assert.equal(calls[0].params[0], 'foo@example.com');
  });

  test('isValidUuid accepts real uuids and rejects anything else', () => {
    const { repo } = makeRepo();
    assert.equal(repo.isValidUuid('123e4567-e89b-42d3-a456-426614174000'), true);
    assert.equal(repo.isValidUuid('not-a-uuid'), false);
    assert.equal(repo.isValidUuid(''), false);
    assert.equal(repo.isValidUuid(null), false);
    assert.equal(repo.isValidUuid(undefined), false);
  });
});

describe('settings preferences (database-backed)', () => {
  test('missing columns on an old row fall back to the page defaults', () => {
    assert.deepEqual(preferencesFromRow({}), {
      notificationSMS: true,
      notificationEmail: true,
      soundAlerts: true,
      autoPrintReceipt: false,
    });
  });

  test('saved false values stay false instead of falling back to defaults', () => {
    assert.deepEqual(
      preferencesFromRow({
        notification_sms: false,
        notification_email: false,
        sound_alerts: false,
        auto_print_receipt: true,
      }),
      {
        notificationSMS: false,
        notificationEmail: false,
        soundAlerts: false,
        autoPrintReceipt: true,
      }
    );
  });

  test('settings phone accepts +880 and spaced forms, storing plain 01...', () => {
    const dto = plainToInstance(SyncProfileDto, {
      role: 'guard',
      phone: '+880 1712-345678',
    });
    assert.equal(dto.phone, '01712345678');
    const blank = plainToInstance(SyncProfileDto, { role: 'guard', phone: '  ' });
    assert.equal(blank.phone, undefined);
  });
});

// Fake gate repository: tests the check-in/check-out rules without a real database.
const { EntryExitService } = require('../dist/entry-exit/entry-exit.service.js');
const { ConflictException } = require('@nestjs/common');

function makeGateService({ parked = null, registration = null, parkedRows = null, todayRows = null, hasPrior = false, gateSlotError = null } = {}) {
  const calls = { inserted: 0, closed: 0 };
  const repo = {
    resolveOwnerId: async () => 'owner-1',
    getClient: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
    findRegistrationForGate: async () => registration,
    findParkedLog: async () => parked,
    hasPriorLog: async () => hasPrior,
    validateGateSlot: async (_client, _registration, rawSlot) => {
      if (gateSlotError) throw gateSlotError;
      return rawSlot?.trim() || null;
    },
    // The created floor name comes from the DB allocation/zone, never a hardcoded Ground Floor.
    resolveGateLocation: async () => ({ floorName: 'Floor 5', zoneName: 'Zone B' }),
    insertEntryLog: async (_client, input) => {
      calls.inserted += 1;
      calls.insertInput = input;
      return {
        id: 'log-1', registration_id: input.registrationId, owner_id: input.ownerId,
        token: input.token, vehicle_number: input.vehicleNumber, vehicle_type: input.vehicleType,
        package_type: input.packageType, floor_name: input.floorName, zone_name: input.zoneName, slot_code: input.slotCode,
        entry_time: new Date(), exit_time: null, status: 'Parked',
        customer_name: null, mobile_number: null, amount: 0,
      };
    },
    closeParkedLog: async () => {
      calls.closed += 1;
      return { ...parked, status: 'Exited', exit_time: new Date() };
    },
    insertAuditLog: async () => {},
    releaseSlotAllocations: async (_client, ownerId, registrationId, token, vehicleNumber) => {
      calls.released = { ownerId, registrationId, token, vehicleNumber };
    },
    exitDailyRegistration: async () => {},
    listLogs: async (_ownerId, _limit, _offset, filter) => {
      calls.listFilter = filter;
      return parked ? [parked] : [];
    },
    listParkedLogs: async () => parkedRows ?? (parked ? [parked] : []),
    listTodayLogs: async () => todayRows ?? (parked ? [parked] : []),
    getSummary: async () => ({
      today_in: '3', today_out: '1', currently_parked: '2',
      today_records: '4', today_daily: '1', today_monthly: '2',
    }),
    countLogs: async () => (parked ? 1 : 0),
    filteredCollection: async () => 500,
    getTodayCollection: async () => 500,
  };
  return { service: new EntryExitService(repo), calls };
}

const gateRegistration = {
  id: 'reg-1', owner_id: 'owner-1', token: 'TN-123456', customer_name: 'Test Driver',
  mobile_number: '01712345678', vehicle_number: 'DHA-12-3456', vehicle_type: 'Car',
  package_type: 'Monthly', assigned_slot: 'B-01', status: 'Active', package_price: 3000,
  start_date: new Date(Date.now() - 86400000),
  end_date: new Date(Date.now() + 86400000),
};
const parkedLog = {
  id: 'log-1', registration_id: 'reg-1', owner_id: 'owner-1', token: 'TN-123456',
  vehicle_number: 'DHA-12-3456', vehicle_type: 'Car', package_type: 'Monthly',
  floor_name: null, zone_name: null, slot_code: 'B-01', entry_time: new Date(),
  exit_time: null, status: 'Parked', customer_name: 'Test Driver',
  mobile_number: '01712345678', amount: 0,
};
const guardCaller = { sub: 'guard-1', role: 'guard', ownerId: 'owner-1' };

describe('entry-exit gate rules (EntryExitService)', () => {
  test('check-in of an already parked token errors and never auto-exits', async () => {
    const { service, calls } = makeGateService({ parked: parkedLog, registration: gateRegistration });
    await assert.rejects(
      service.process({ action: 'check-in', token: 'TN-123456' }, guardCaller),
      ConflictException,
    );
    assert.equal(calls.inserted, 0);
    assert.equal(calls.closed, 0);
  });

  test('check-out without check-in errors', async () => {
    const { service, calls } = makeGateService({ parked: null, registration: gateRegistration });
    await assert.rejects(
      service.process({ action: 'check-out', token: 'TN-123456' }, guardCaller),
      ConflictException,
    );
    assert.equal(calls.closed, 0);
  });

  test('token check-in after check-out opens a parked record', async () => {
    const { service, calls } = makeGateService({ parked: null, registration: gateRegistration });
    const res = await service.process({ action: 'check-in', token: 'TN-123456' }, guardCaller);
    assert.equal(res.record.status, 'Parked');
    assert.equal(res.record.token, 'TN-123456');
    assert.equal(res.record.floorName, 'Floor 5');
    assert.equal(calls.insertInput.floorName, 'Floor 5');
    assert.equal(calls.inserted, 1);
  });

  test('check-in with a taken or fake slot is rejected before any entry is inserted', async () => {
    const { service, calls } = makeGateService({
      parked: null,
      registration: gateRegistration,
      gateSlotError: new ConflictException('Slot Z-99 is already taken by another vehicle.'),
    });
    await assert.rejects(
      service.process({ action: 'check-in', token: 'TN-123456', slotId: 'Z-99' }, guardCaller),
      ConflictException,
    );
    assert.equal(calls.inserted, 0);
  });

  test('token check-out closes the parked record', async () => {
    const { service, calls } = makeGateService({ parked: parkedLog, registration: gateRegistration });
    const res = await service.process({ action: 'check-out', token: 'TN-123456' }, guardCaller);
    assert.equal(res.record.status, 'Exited');
    assert.equal(calls.closed, 1);
    // Checkout slot release stays inside the parked row owner's scope.
    assert.deepEqual(calls.released, {
      ownerId: 'owner-1', registrationId: 'reg-1',
      token: 'TN-123456', vehicleNumber: 'DHA-12-3456',
    });
  });

  test('list summary carries today in/out and currently parked from the database', async () => {
    const { service } = makeGateService({ parked: parkedLog });
    const res = await service.list({ sub: 'manager-1', role: 'manager', ownerId: 'owner-1' });
    assert.deepEqual(res.summary, {
      todayIn: 3, todayOut: 1, currentlyParked: 2,
      todayRecords: 4, todayDaily: 1, todayMonthly: 2, todayCollection: 500,
    });
    assert.equal(res.filteredCollection, 500);
    assert.equal(res.activeVehicles.length, 1);
    assert.equal(res.todayVehicles.length, 1);
    assert.equal(res.logs.length, 1);
    assert.equal(res.total, 1);
    assert.equal(res.limit, 1000);
    assert.equal(res.offset, 0);
    // Guard money stays 0, matching the dashboard guard view.
    const guardRes = await service.list(guardCaller);
    assert.equal(guardRes.summary.todayCollection, 0);
  });

  test('list passes only clean records filters to the database query', async () => {
    const { service, calls } = makeGateService({ parked: parkedLog });
    await service.list(guardCaller, '50', '0', {
      search: ' TN-123 ', vehicleType: 'Car', packageType: 'Monthly',
      status: 'Parked', startDate: '2026-12-15', endDate: 'bad-date',
    });
    assert.deepEqual(calls.listFilter, {
      search: 'TN-123', vehicleType: 'Car', packageType: 'Monthly',
      status: 'Parked', startDate: '2026-12-15', endDate: undefined,
    });
    // A reversed Dhaka range swaps; an impossible calendar day is dropped, never sent to Postgres.
    await service.list(guardCaller, '50', '0', { startDate: '2026-12-17', endDate: '2026-12-15' });
    assert.equal(calls.listFilter.startDate, '2026-12-15');
    assert.equal(calls.listFilter.endDate, '2026-12-17');
    await service.list(guardCaller, '50', '0', { startDate: '2026-02-31', endDate: '2026-12-17' });
    assert.equal(calls.listFilter.startDate, undefined);
    assert.equal(calls.listFilter.endDate, '2026-12-17');
  });

  test('list keeps a parked vehicle from an earlier day even outside the log page', async () => {
    const oldParked = {
      ...parkedLog, id: 'log-old', token: 'TN-000001',
      entry_time: new Date(Date.now() - 86400000),
    };
    const { service } = makeGateService({
      parked: parkedLog,
      parkedRows: [parkedLog, oldParked],
      todayRows: [parkedLog],
    });
    const res = await service.list(guardCaller);
    assert.equal(res.logs.length, 1);
    assert.deepEqual(res.activeVehicles.map((v) => v.id), ['log-1', 'log-old']);
    assert.deepEqual(res.todayVehicles.map((v) => v.id), ['log-1']);
    assert.equal(res.summary.currentlyParked, 2);
  });
});

describe('refund request errors (RefundsService / RefundsRepository)', () => {
  const { RefundsService } = require('../dist/refunds/refunds.service.js');
  const { RefundsRepository } = require('../dist/refunds/refunds.repository.js');
  const { BadRequestException: BRE, ServiceUnavailableException: SUE } = require('@nestjs/common');
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const paymentId = '22222222-2222-4222-8222-222222222222';
  const owner = { sub: ownerId, role: 'owner' };
  const payment = { id: paymentId, registration_id: '33333333-3333-4333-8333-333333333333', owner_id: ownerId, amount: 1000 };
  const usersRepo = { insertAuditLog: async () => {} };
  const makeService = (repo) => new RefundsService(repo, usersRepo);

  test('a missing FK record is a clear 400, never a 500', async () => {
    const service = makeService({
      findPaymentById: async () => payment,
      insertWithCapLock: async () => { throw Object.assign(new Error('fk'), { code: '23503' }); },
    });
    await assert.rejects(
      service.create({ paymentId, reason: 'customer left', amount: 100, refundMethod: 'Cash' }, owner),
      (err) => err instanceof BRE && /no longer exists/.test(err.message),
    );
  });

  test('an old database missing refund columns is a clear 503, never a 500', async () => {
    const service = makeService({
      findPaymentById: async () => { throw Object.assign(new Error('column'), { code: '42703' }); },
    });
    await assert.rejects(
      service.create({ paymentId, reason: 'customer left', amount: 100 }, owner),
      (err) => err instanceof SUE && /not updated yet/.test(err.message),
    );
  });

  test('oversized, zero and 3-decimal amounts are rejected before any database write', async () => {
    let writes = 0;
    const service = makeService({
      findPaymentById: async () => payment,
      insertWithCapLock: async () => { writes++; },
    });
    for (const amount of [0, -5, 100000000, 10.001]) {
      await assert.rejects(
        service.create({ paymentId, reason: 'customer left', amount }, owner),
        BRE,
      );
    }
    assert.equal(writes, 0);
  });

  test('repository self-heals the refund table/columns before reading, for old PC databases', async () => {
    const queries = [];
    const repo = new RefundsRepository({
      query: async (sql) => { queries.push(sql); return { rows: [] }; },
    });
    await repo.findAllForOwner(ownerId);
    const ddl = queries.join('\n');
    assert.match(ddl, /CREATE TABLE IF NOT EXISTS refund_requests/);
    assert.match(ddl, /ADD COLUMN IF NOT EXISTS refund_method/);
    assert.match(ddl, /ADD COLUMN IF NOT EXISTS payout_number/);
    assert.match(queries[queries.length - 1], /FROM refund_requests/);
  });

  test('a valid request saves and returns the database row', async () => {
    const row = {
      id: '44444444-4444-4444-8444-444444444444', payment_id: paymentId,
      registration_id: payment.registration_id, owner_id: ownerId,
      refund_amount: '100.00', reason: 'customer left', status: 'Pending',
      refund_method: 'Cash', payout_number: null, admin_notes: null,
      requested_by: ownerId, approved_by: null, reviewed_at: null,
      disbursed_by: null, disbursed_at: null, disbursal_trx_id: null,
      disbursal_notes: null, created_at: new Date(),
    };
    const service = makeService({
      findPaymentById: async () => payment,
      insertWithCapLock: async () => ({ refund: row }),
      findDetailById: async () => row,
    });
    const res = await service.create(
      { paymentId, reason: '  customer left  ', amount: 100, refundMethod: 'Cash' }, owner,
    );
    assert.equal(res.refund.status, 'Pending');
    assert.equal(res.refund.refundAmount, 100);
  });

  test('an 011 payout number submits; a short payout number is a clear English 400', async () => {
    const row = {
      id: '44444444-4444-4444-8444-444444444444', payment_id: paymentId,
      registration_id: payment.registration_id, owner_id: ownerId,
      refund_amount: '100.00', reason: 'customer left', status: 'Pending',
      refund_method: 'bKash', payout_number: '01112345678', admin_notes: null,
      requested_by: ownerId, approved_by: null, reviewed_at: null,
      disbursed_by: null, disbursed_at: null, disbursal_trx_id: null,
      disbursal_notes: null, created_at: new Date(),
    };
    let inserted = null;
    const service = makeService({
      findPaymentById: async () => payment,
      insertWithCapLock: async (input) => { inserted = input; return { refund: row }; },
      findDetailById: async () => row,
    });
    const res = await service.create(
      { paymentId, reason: 'customer left', amount: 100, refundMethod: 'bKash', payoutNumber: '01112345678' }, owner,
    );
    assert.equal(res.refund.status, 'Pending');
    assert.equal(inserted.payoutNumber, '01112345678');
    await assert.rejects(
      service.create({ paymentId, reason: 'customer left', amount: 100, refundMethod: 'bKash', payoutNumber: '017123' }, owner),
      (err) => err instanceof BRE && /11-digit mobile number starting with 01/.test(err.message),
    );
    await assert.rejects(
      service.create({ paymentId, reason: 'customer left', amount: 100, refundMethod: 'Nagad' }, owner),
      (err) => err instanceof BRE && /Payout number is required for Nagad/.test(err.message),
    );
  });
});

describe('global exception filter (no bare Internal Server Error)', () => {
  const { mapExceptionToResponse } = require('../dist/common/filters/all-exceptions.filter.js');
  const pg = (code, extra = {}) => Object.assign(new Error('db fail'), { code }, extra);

  test('known PostgreSQL failures map to clear 400/409/503, never 500', () => {
    assert.equal(mapExceptionToResponse(pg('22P02')).statusCode, 400);
    assert.equal(mapExceptionToResponse(pg('22003')).statusCode, 400);
    assert.equal(mapExceptionToResponse(pg('22001')).statusCode, 400);
    assert.equal(mapExceptionToResponse(pg('23503')).statusCode, 400);
    assert.equal(mapExceptionToResponse(pg('23502')).statusCode, 400);
    assert.equal(mapExceptionToResponse(pg('42703')).statusCode, 503);
    assert.equal(mapExceptionToResponse(pg('42P01')).statusCode, 503);
    assert.equal(mapExceptionToResponse(pg('ECONNREFUSED')).statusCode, 503);
    const dup = mapExceptionToResponse(pg('23505', { constraint: 'users_email_key' }));
    assert.equal(dup.statusCode, 409);
    assert.match(dup.message, /Gmail is already used/);
  });

  test('HttpException passes through and unknown errors stay a clear 500', () => {
    const http = mapExceptionToResponse(new BadRequestException('Check the amount'));
    assert.equal(http.statusCode, 400);
    assert.equal(http.message, 'Check the amount');
    const unknown = mapExceptionToResponse(new Error('boom'));
    assert.equal(unknown.statusCode, 500);
    assert.match(unknown.message, /Something went wrong/);
  });
});

describe('guard money strip (dashboard + entry-exit, no payments.view)', () => {
  test('entry-exit list zeroes amount and both collections for guard, manager keeps them', async () => {
    const paidLog = { ...parkedLog, amount: 3500 };
    const { service } = makeGateService({ parked: paidLog });
    const guardRes = await service.list(guardCaller);
    assert.equal(guardRes.logs[0].amount, 0);
    assert.equal(guardRes.activeVehicles[0].amount, 0);
    assert.equal(guardRes.todayVehicles[0].amount, 0);
    assert.equal(guardRes.filteredCollection, 0);
    assert.equal(guardRes.summary.todayCollection, 0);
    const managerRes = await service.list({ sub: 'manager-1', role: 'manager', ownerId: 'owner-1' });
    assert.equal(managerRes.logs[0].amount, 3500);
    assert.equal(managerRes.filteredCollection, 500);
    assert.equal(managerRes.summary.todayCollection, 500);
  });

  test('dashboard Live Activity hides amount and method for guard', async () => {
    const { DashboardService } = require('../dist/dashboard/dashboard.service.js');
    const activity = [{
      id: 'a1', kind: 'subscription', token: 'TN-123456', customer_name: 'Test Driver',
      vehicle_number: 'DHA-12-3456', package_type: 'Monthly', duration_days: 30,
      amount: 3500, payment_method: 'bKash', slot_code: null, event_time: new Date(),
    }];
    const repo = {
      resolveOwnerId: async () => 'owner-1',
      getUserCounts: async () => ({}),
      getRegistrationCounts: async () => ({}),
      getEntryExitCounts: async () => ({}),
      getParkingZoneStats: async () => ({ total_slots: '60', maintenance_slots: '0' }),
      getSlotAllocationStats: async () => ({ occupied_alloc: '1', maintenance_alloc: '0' }),
      getTodayRecords: async () => [],
      getRecentActivities: async () => activity,
    };
    const payments = {
      findAll: async () => ({
        payments: [], total: 0, limit: 5, offset: 0,
        summary: { totalCollection: 3500, todayCollection: 3500 },
      }),
    };
    // Tail-reserved units come from the parking summary, never from a RESERVED allocation row.
    const parking = {
      findSummary: async () => ({ overallStats: { packageUnits: 13 } }),
    };
    const service = new DashboardService(repo, payments, parking);
    const guardRes = await service.getDashboard(guardCaller);
    assert.doesNotMatch(guardRes.recentActivities[0].message, /3500|bKash|৳/);
    assert.equal(guardRes.collections.todayAmount, 0);
    assert.deepEqual(guardRes.recentPayments, []);
    assert.equal(guardRes.parkingStatus.reserved, 13);
    assert.equal(guardRes.parkingStatus.available, 46);
    const managerRes = await service.getDashboard({ sub: 'manager-1', role: 'manager', ownerId: 'owner-1' });
    assert.match(managerRes.recentActivities[0].message, /bKash/);
    assert.equal(managerRes.collections.todayAmount, 3500);
    assert.equal(managerRes.parkingStatus.reserved, 13);
    assert.equal(managerRes.parkingStatus.available, 46);
  });
});

describe('package delete assigned-owner scope (PackagesService)', () => {
  const { PackagesService } = require('../dist/packages/packages.service.js');
  const row = {
    id: 'pkg-1', owner_id: 'owner-1', package_name: 'Car', vehicle_type: 'Car',
    daily_price: '100', monthly_price: '3500', discount_percent: '0',
    is_active: false, description: null, created_at: new Date(), updated_at: new Date(),
  };
  function makeService() {
    const calls = [];
    const repo = {
      deactivate: async (id, ownerId) => {
        calls.push({ id, ownerId });
        return ownerId === null || ownerId === row.owner_id ? row : null;
      },
    };
    return { service: new PackagesService(repo), calls };
  }

  test('assigned owner and their manager delete, cross-owner and cross-manager cannot', async () => {
    const { service, calls } = makeService();
    await service.remove('pkg-1', { sub: 'owner-1', role: 'owner' });
    await service.remove('pkg-1', { sub: 'manager-1', role: 'manager', ownerId: 'owner-1' });
    await assert.rejects(service.remove('pkg-1', { sub: 'owner-2', role: 'owner' }), /not found or access denied/);
    await assert.rejects(
      service.remove('pkg-1', { sub: 'manager-2', role: 'manager', ownerId: 'owner-2' }),
      /not found or access denied/,
    );
    assert.deepEqual(calls.map((c) => c.ownerId), ['owner-1', 'owner-1', 'owner-2', 'owner-2']);
  });

  test('super-admin deletes any package, guard and ownerless manager are blocked', async () => {
    const { service, calls } = makeService();
    await service.remove('pkg-1', { sub: 'admin-1', role: 'super-admin' });
    assert.equal(calls[0].ownerId, null);
    await assert.rejects(service.remove('pkg-1', guardCaller), ForbiddenException);
    await assert.rejects(
      service.remove('pkg-1', { sub: 'manager-x', role: 'manager' }),
      ForbiddenException,
    );
  });
});

describe('list pagination (payments, registrations, refunds)', () => {
  const { parsePageQuery } = require('../dist/common/pagination.js');

  test('parsePageQuery defaults, clamps and ignores junk', () => {
    assert.deepEqual(parsePageQuery(), { limit: 100, offset: 0 });
    assert.deepEqual(parsePageQuery('50', '100'), { limit: 50, offset: 100 });
    assert.deepEqual(parsePageQuery('99999', '-5'), { limit: 500, offset: 0 });
    assert.deepEqual(parsePageQuery('abc', 'xyz'), { limit: 100, offset: 0 });
    assert.deepEqual(parsePageQuery('0', '0'), { limit: 100, offset: 0 });
  });

  test('payments page carries total and whole-scope summary, not page sums', async () => {
    const { PaymentsService } = require('../dist/payments/payments.service.js');
    const calls = [];
    const repo = {
      findPageForUser: async (_caller, limit, offset) => {
        calls.push({ limit, offset });
        return [{
          id: 'pay-1', registration_id: 'reg-1', owner_id: 'owner-1', token: 'TN-123456',
          customer_name: 'Test Driver', vehicle_number: 'DHA-12-3456', package_type: 'Monthly',
          amount: '100', payment_method: 'Cash', transaction_id: null,
          payment_status: 'Paid', collected_by: null, paid_at: new Date(),
          vehicle_type: 'Car', mobile_number: '01712345678',
        }];
      },
      countForUser: async () => 250,
      paymentMethodTotals: async () => [
        { payment_method: 'Cash', total_paid: '10000', today_paid: '700' },
        { payment_method: 'bKash', total_paid: '5000', today_paid: '300' },
      ],
      completedRefundTotals: async () => [
        { payment_method: 'Cash', total_refunded: '500', today_refunded: '100' },
      ],
    };
    const service = new PaymentsService(repo);
    const res = await service.findAll(
      { sub: 'owner-1', role: 'owner' },
      { limit: 50, offset: 100 },
    );
    assert.deepEqual(calls, [{ limit: 50, offset: 100 }]);
    assert.equal(res.total, 250);
    assert.equal(res.limit, 50);
    assert.equal(res.offset, 100);
    assert.equal(res.payments.length, 1);
    assert.equal(res.summary.totalCollection, 14500);
    assert.equal(res.summary.todayCollection, 1000);
    assert.equal(res.summary.totalRefundTotal, 500);
    assert.equal(res.summary.todayGrossCollection, 1000);
    assert.equal(res.summary.todayRefundTotal, 100);
  });

  test('registrations and refunds services pass the page through with totals', async () => {
    const { MemberService } = require('../dist/member/member.service.js');
    const memberCalls = [];
    const memberService = new MemberService({
      findAllRegistrations: async (_caller, limit, offset) => {
        memberCalls.push({ limit, offset });
        return [];
      },
      countRegistrations: async () => 123,
    });
    const regs = await memberService.findAllRegistrations(
      { sub: 'owner-1', role: 'owner' },
      { limit: 25, offset: 50 },
    );
    assert.deepEqual(memberCalls, [{ limit: 25, offset: 50 }]);
    assert.equal(regs.total, 123);

    const { RefundsService } = require('../dist/refunds/refunds.service.js');
    const refundCalls = [];
    const refundsService = new RefundsService(
      {
        findAllForOwner: async (scope, limit, offset) => {
          refundCalls.push({ scope, limit, offset });
          return [];
        },
        countForOwner: async () => 77,
      },
      { insertAuditLog: async () => {} },
    );
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const refunds = await refundsService.findAll(
      { sub: ownerId, role: 'owner' },
      { limit: 10, offset: 20 },
    );
    assert.deepEqual(refundCalls, [{ scope: ownerId, limit: 10, offset: 20 }]);
    assert.equal(refunds.total, 77);
  });
});

describe('task 147 fixes', () => {
  test('owner/super-admin approve and pay out own refund; manager/guard cannot approve', async () => {
    const { RefundsService } = require('../dist/refunds/refunds.service.js');
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const refundId = '22222222-2222-4222-8222-222222222222';
    const row = {
      id: refundId, owner_id: ownerId, requested_by: ownerId,
      approved_by: ownerId, status: 'Pending', refund_method: 'bKash', refund_amount: 100,
    };
    const service = new RefundsService(
      {
        findById: async () => row,
        decidePending: async () => { row.status = 'Approved'; return { ...row }; },
        findDetailById: async () => ({ ...row }),
        findByDisbursalTrxId: async () => null,
        payoutWithSideEffects: async () => { row.status = 'Completed'; return { ...row }; },
      },
      { insertAuditLog: async () => {} },
    );
    const approved = await service.approve(refundId, { sub: ownerId, role: 'owner' });
    assert.equal(approved.refund.status, 'Approved');
    const paid = await service.payout(refundId, { sub: ownerId, role: 'owner' }, 'TRX123');
    assert.equal(paid.refund.status, 'Completed');
    await assert.rejects(
      service.approve(refundId, { sub: '44444444-4444-4444-8444-444444444444', role: 'manager', ownerId }),
      ForbiddenException,
    );
    await assert.rejects(
      service.approve(refundId, { sub: '55555555-5555-4555-8555-555555555555', role: 'guard', ownerId }),
      ForbiddenException,
    );
  });

  test('payout exits subscription only on full current-period refund', async () => {
    const { RefundsRepository } = require('../dist/refunds/refunds.repository.js');
    const refund = {
      id: '22222222-2222-4222-8222-222222222222', payment_id: 'pay-1',
      registration_id: 'reg-1', owner_id: 'owner-1', status: 'Approved', refund_amount: 100,
    };
    const run = async (totals) => {
      const queries = [];
      const client = {
        release: () => {},
        query: async (text, params) => {
          queries.push({ text, params });
          if (/FROM payments p/.test(text)) return { rows: [totals] };
          if (/FROM refund_requests/.test(text)) return { rows: [refund] };
          if (/UPDATE refund_requests/.test(text)) return { rows: [{ ...refund, status: 'Completed' }] };
          if (/UPDATE registrations/.test(text)) {
            return { rows: [{ owner_id: 'owner-1', token: 'TN-ABC123' }] };
          }
          return { rows: [] };
        },
      };
      const repo = new RefundsRepository({ query: async () => ({ rows: [] }), getClient: async () => client });
      const done = await repo.payoutWithSideEffects(refund.id, 'owner-1', null, null);
      assert.equal(done.status, 'Completed');
      return queries.map((q) => q.text).join('\n');
    };
    // Partial goodwill refund: pass, slot and parked log all stay.
    const partial = await run({ paid: '3000', refunded: '100', has_later_payment: false });
    assert.doesNotMatch(partial, /UPDATE registrations SET status = 'Exited'/);
    assert.doesNotMatch(partial, /UPDATE slot_allocations/);
    assert.doesNotMatch(partial, /payment_status = 'Refunded'/);
    // Full refund of an old payment after renewal: current pass stays.
    const oldFull = await run({ paid: '3000', refunded: '3000', has_later_payment: true });
    assert.match(oldFull, /payment_status = 'Refunded'/);
    assert.doesNotMatch(oldFull, /UPDATE registrations SET status = 'Exited'/);
    // Full refund of the current period: pass exits, slot releases, log closes.
    const full = await run({ paid: '3000', refunded: '3000', has_later_payment: false });
    assert.match(full, /UPDATE registrations SET status = 'Exited', assigned_slot = NULL/);
    assert.match(full, /UPDATE slot_allocations SET status = 'RELEASED'/);
    assert.match(full, /UPDATE entry_exit_logs SET status = 'Exited'/);
    assert.doesNotMatch(full, /UPPER\(vehicle_number\)/);
  });

  test('refund KPI summary counts whole scope, completed payouts only for amount', async () => {
    const { RefundsService } = require('../dist/refunds/refunds.service.js');
    const { RefundsRepository } = require('../dist/refunds/refunds.repository.js');
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const summary = {
      totalRefundAmount: 1250.5, totalCount: 9, todayCount: 2,
      pendingCount: 3, approvedCount: 1, completedCount: 4, rejectedCount: 1,
    };
    const scopes = [];
    const service = new RefundsService(
      { summaryForOwner: async (scope) => { scopes.push(scope); return summary; } },
      { insertAuditLog: async () => {} },
    );
    assert.deepEqual(await service.summary({ sub: ownerId, role: 'owner' }), summary);
    assert.deepEqual(
      await service.summary({ sub: '33333333-3333-4333-8333-333333333333', role: 'manager', ownerId }),
      summary,
    );
    assert.deepEqual(
      await service.summary({ sub: '99999999-9999-4999-8999-999999999999', role: 'super-admin' }),
      summary,
    );
    assert.deepEqual(scopes, [ownerId, ownerId, null]);

    const queries = [];
    const repo = new RefundsRepository({
      query: async (text, params) => {
        queries.push({ text, params });
        return { rows: [{
          total_refund_amount: '1250.50', total_count: '9', today_count: '2',
          pending_count: '3', approved_count: '1', completed_count: '4', rejected_count: '1',
        }] };
      },
    });
    assert.deepEqual(await repo.summaryForOwner(ownerId), summary);
    const sumQuery = queries[queries.length - 1];
    assert.match(sumQuery.text, /SUM\(refund_amount\) FILTER \(WHERE status = 'Completed'\)/);
    assert.match(sumQuery.text, /COUNT\(\*\) FILTER \(WHERE status = 'Pending'\)/);
    assert.match(sumQuery.text, /created_at AT TIME ZONE 'Asia\/Dhaka'/);
    assert.deepEqual(sumQuery.params, [ownerId]);
  });

  test('collection queries follow Ridoy rule: today/range gross, all-dates total nets refunds', async () => {
    const { PaymentsRepository } = require('../dist/payments/payments.repository.js');
    const { EntryExitRepository } = require('../dist/entry-exit/entry-exit.repository.js');
    const queries = [];
    const db = {
      query: async (text, params) => {
        queries.push({ text, params });
        return { rows: [{ total: '870' }] };
      },
    };
    const ownerId = '11111111-1111-4111-8111-111111111111';
    await new PaymentsRepository(db).paymentMethodTotals({ sub: ownerId, role: 'owner' });
    await new PaymentsRepository(db).completedRefundTotals({ sub: ownerId, role: 'owner' });
    await new EntryExitRepository(db).getTodayCollection(ownerId);
    await new EntryExitRepository(db).filteredCollection(ownerId, {
      startDate: '2026-12-17', endDate: '2026-12-17',
    });
    await new EntryExitRepository(db).filteredCollection(ownerId, {});
    const sql = queries.map((q) => q.text).join('\n');
    // Received gross keeps fully refunded payments, so a refund can never shrink Today.
    assert.match(sql, /payment_status IN \('Paid', 'Refunded'\)/);
    assert.doesNotMatch(sql, /payment_status = 'Paid'/);
    // Refund totals still feed the refund box and the all-time Total deduction.
    assert.match(queries[1].text, /disbursed_at AT TIME ZONE 'Asia\/Dhaka'/);
    // Today Collection query and today's Records range never touch refunds at all.
    assert.doesNotMatch(queries[2].text, /refund_requests|disbursed_at/);
    assert.doesNotMatch(queries[3].text, /refund_requests|disbursed_at/);
    // Only the all-dates Records Total Collection subtracts completed refunds.
    assert.match(queries[4].text, /refund_requests/);
    assert.match(queries[4].text, /rr\.status = 'Completed'/);
  });

  test('+880 phone login normalizes to the stored 01 form', async () => {
    const calls = [];
    const repo = new UsersRepository({
      query: async (text, params) => {
        calls.push(params);
        return { rows: [] };
      },
    });
    await repo.findByIdentifier('+8801712345678');
    assert.equal(calls[0][1], '01712345678');
  });
});

describe('task 149 fixes', () => {
  test('future start pass cannot check in', async () => {
    const future = { ...gateRegistration, start_date: new Date(Date.now() + 86400000) };
    const { service, calls } = makeGateService({ parked: null, registration: future });
    await assert.rejects(
      service.process({ action: 'check-in', token: 'TN-123456' }, guardCaller),
      /not started yet/,
    );
    assert.equal(calls.inserted, 0);
  });

  test('monthly price records once: first entry full, repeat check-in zero', async () => {
    const first = makeGateService({ parked: null, registration: gateRegistration, hasPrior: false });
    await first.service.process({ action: 'check-in', token: 'TN-123456' }, guardCaller);
    assert.equal(first.calls.insertInput.recordAmount, 3000);
    const repeat = makeGateService({ parked: null, registration: gateRegistration, hasPrior: true });
    await repeat.service.process({ action: 'check-in', token: 'TN-123456' }, guardCaller);
    assert.equal(repeat.calls.insertInput.recordAmount, 0);
  });

  test('guard exit receipt is package amount only, no extra charge after 3 hours', async () => {
    const dailyParked = {
      ...parkedLog, package_type: 'Daily', amount: 200,
      entry_time: new Date(Date.now() - 3 * 3600000),
    };
    const { service } = makeGateService({ parked: dailyParked, registration: gateRegistration });
    const res = await service.process({ action: 'check-out', token: 'TN-123456' }, guardCaller);
    assert.equal(res.receiptAmount, 200);
    assert.equal(res.record.amount, 0);
  });

  test('approver and owner requester may pay out; manager requester cannot', async () => {
    const { RefundsService } = require('../dist/refunds/refunds.service.js');
    const ownerId = '11111111-1111-4111-8111-111111111111';
    const approverId = '33333333-3333-4333-8333-333333333333';
    const refundId = '22222222-2222-4222-8222-222222222222';
    const row = {
      id: refundId, owner_id: ownerId, requested_by: ownerId, approved_by: approverId,
      status: 'Approved', refund_method: 'Cash', refund_amount: 100,
    };
    const service = new RefundsService(
      {
        findById: async () => row,
        findByDisbursalTrxId: async () => null,
        payoutWithSideEffects: async () => ({ ...row, status: 'Completed' }),
        findDetailById: async () => ({ ...row, status: 'Completed' }),
      },
      { insertAuditLog: async () => {} },
    );
    const done = await service.payout(refundId, { sub: approverId, role: 'super-admin' });
    assert.equal(done.refund.status, 'Completed');
    const ownDone = await service.payout(refundId, { sub: ownerId, role: 'owner' });
    assert.equal(ownDone.refund.status, 'Completed');
    const managerId = '44444444-4444-4444-8444-444444444444';
    const managerService = new RefundsService(
      {
        findById: async () => ({ ...row, requested_by: managerId }),
        findByDisbursalTrxId: async () => null,
        payoutWithSideEffects: async () => ({ ...row, status: 'Completed' }),
        findDetailById: async () => ({ ...row, status: 'Completed' }),
      },
      { insertAuditLog: async () => {} },
    );
    await assert.rejects(
      managerService.payout(refundId, { sub: managerId, role: 'manager', ownerId }),
      ForbiddenException,
    );
  });

  test('orphan staff (owner deleted or missing) is blocked by the auth guard', async () => {
    const { JwtAuthGuard } = require('../dist/common/guards/jwt-auth.guard.js');
    const { UnauthorizedException } = require('@nestjs/common');
    const makeJwtGuard = (user, owner) => new JwtAuthGuard(
      { verifyAsync: async () => ({ sub: 'guard-1', role: 'guard' }) },
      {
        isTokenRevoked: async () => false,
        findAuthStateById: async (id) => (id === 'guard-1' ? user : owner),
      },
      { getAllAndOverride: () => false },
    );
    const ctx = {
      getHandler: () => ({}), getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => ({ cookies: { sp_token: 'x' } }) }),
    };
    const orphan = makeJwtGuard({ status: 'active', role: 'guard', ownerId: 'gone-owner' }, null);
    await assert.rejects(orphan.canActivate(ctx), UnauthorizedException);
    const ownerless = makeJwtGuard({ status: 'active', role: 'guard', ownerId: null }, null);
    await assert.rejects(ownerless.canActivate(ctx), UnauthorizedException);
    const healthy = makeJwtGuard(
      { status: 'active', role: 'guard', ownerId: 'owner-1' },
      { status: 'active', role: 'owner', ownerId: null },
    );
    assert.equal(await healthy.canActivate(ctx), true);
  });
});

describe('task 154 fixes', () => {
  test('super-admin parking write uses the only owner, several owners still need a pick', async () => {
    const { ParkingRepository } = require('../dist/parking/parking.repository.js');
    const soleRepo = new ParkingRepository({
      query: async (sql, params) => {
        assert.match(sql, /role = 'owner'/);
        if (!params) return { rows: [{ id: 'owner-9' }] };
        return { rows: params[0] === 'owner-9' ? [{ id: 'owner-9' }] : [] };
      },
    });
    const admin = { sub: 'admin-1', role: 'super-admin' };
    assert.equal(await soleRepo.resolveWriteOwnerId(admin), 'owner-9');
    assert.equal(await soleRepo.resolveWriteOwnerId(admin, 'owner-9'), 'owner-9');
    await assert.rejects(soleRepo.resolveWriteOwnerId(admin, 'owner-x'), /existing owner/);
    const multiRepo = new ParkingRepository({
      query: async () => ({ rows: [{ id: 'owner-1' }, { id: 'owner-2' }] }),
    });
    assert.equal(await multiRepo.resolveWriteOwnerId(admin), null);
    await assert.rejects(
      soleRepo.resolveWriteOwnerId({ sub: 'owner-1', role: 'owner' }, 'owner-2'),
      /does not match your own owner/,
    );
  });

  test('slot ranges reject reversed, out-of-zone and overlapping ranges', async () => {
    const { ParkingRepository } = require('../dist/parking/parking.repository.js');
    const repo = new ParkingRepository({ query: async () => ({ rows: [] }) });
    const check = (ranges, total) => repo['assertSlotRanges'](ranges, total);
    assert.doesNotThrow(() => check([{ fromSlot: 1, toSlot: 5, vehicleType: 'Car' }], 10));
    assert.throws(() => check([{ fromSlot: 6, toSlot: 5, vehicleType: 'Car' }], 10), /invalid/);
    assert.throws(() => check([{ fromSlot: 1, toSlot: 11, vehicleType: 'Car' }], 10), /invalid/);
    assert.throws(
      () => check([
        { fromSlot: 1, toSlot: 5, vehicleType: 'Car' },
        { fromSlot: 5, toSlot: 8, vehicleType: 'Bike' },
      ], 10),
      /overlaps/,
    );
  });

  test('refunds.payout excludes guard, manager keeps it', () => {
    const guard = makeGuard({ codes: ['refunds.payout'] });
    assert.throws(() => guard.canActivate(makeContext(asRole('guard'))), ForbiddenException);
    assert.equal(guard.canActivate(makeContext(asRole('manager'))), true);
  });

  test('refund never changes today collection, total nets it and refund box shows it', async () => {
    const { PaymentsService } = require('../dist/payments/payments.service.js');
    const service = new PaymentsService({
      findPageForUser: async () => [],
      countForUser: async () => 0,
      paymentMethodTotals: async () => [
        { payment_method: 'Cash', total_paid: '5000', today_paid: '200' },
      ],
      completedRefundTotals: async () => [
        { payment_method: 'Cash', total_refunded: '1000', today_refunded: '1000' },
      ],
    });
    const res = await service.findAll({ sub: 'owner-1', role: 'owner' });
    assert.equal(res.summary.todayGrossCollection, 200);
    assert.equal(res.summary.todayRefundTotal, 1000);
    assert.equal(res.summary.todayCollection, 200);
    assert.equal(res.summary.totalCollection, 4000);
    assert.equal(res.summary.totalRefundTotal, 1000);
  });
});

describe('task 183 parking backend shift', () => {
  const { ParkingService } = require('../dist/parking/parking.service.js');
  const floorRow = (id, name = id) => ({
    id, owner_id: 'owner-1', name, floor_order: 0, is_default: false,
  });
  const zoneRow = (id, floorId, code, allowed = ['Car']) => ({
    id, floor_id: floorId, floor_name: 'Ground', owner_id: 'owner-1',
    name: `Zone ${code}`, code, total_slots: 10, occupied_slots: 0,
    allowed_vehicle_types: allowed, slot_ranges: [], is_maintenance: false, is_custom: true,
  });
  const allocRow = (zoneId) => ({
    id: 'alloc-1', owner_id: 'owner-1', zone_id: zoneId, registration_id: null,
    slot_code: 'B-01', vehicle_number: 'DHA-1', vehicle_type: 'Car', start_unit: 1,
    unit_span: 1, sub_slot: 'FULL', status: 'OCCUPIED', allocated_at: new Date(),
    released_at: null, token: 'TN-1', driver_name: null, customer_name: null,
    is_monthly: false, vehicle_icon: null, floor_name: null, zone_name: null, zone_code: null,
  });
  const makeService = ({ floors, zones, allocs = [], monthly = new Map() }) => {
    const deleted = [];
    const repo = {
      resolveOwnerId: async () => 'owner-1',
      listFloors: async () => floors,
      listZones: async () => zones,
      listActiveAllocations: async () => allocs,
      listMonthlySubscriptionCounts: async () => monthly,
      listSettings: async () => [],
      withParkLock: async (_ownerId, work) => work(),
      deleteFloor: async (_ownerId, id) => deleted.push(`floor:${id}`),
      deleteZone: async (_ownerId, id) => deleted.push(`zone:${id}`),
    };
    return { service: new ParkingService(repo), deleted };
  };
  const owner = { sub: 'owner-1', role: 'owner' };

  test('the last empty floor can be deleted', async () => {
    const { service, deleted } = makeService({
      floors: [floorRow('floor-1')],
      zones: [zoneRow('zone-1', 'floor-1', 'B')],
    });
    assert.deepEqual(await service.deleteFloor('floor-1', owner), { deleted: true });
    assert.deepEqual(deleted, ['floor:floor-1']);
  });

  test('reserved data blocks floor delete until another floor can hold it', async () => {
    const monthly = new Map([['car', 1]]);
    const blocked = makeService({
      floors: [floorRow('floor-1')],
      zones: [zoneRow('zone-1', 'floor-1', 'B')],
      monthly,
    });
    await assert.rejects(
      blocked.service.deleteFloor('floor-1', owner),
      /Create another floor first; otherwise it cannot be deleted/,
    );
    assert.deepEqual(blocked.deleted, []);
    const allowed = makeService({
      floors: [floorRow('floor-1'), floorRow('floor-2')],
      zones: [zoneRow('zone-1', 'floor-1', 'B'), zoneRow('zone-2', 'floor-2', 'D')],
      monthly,
    });
    assert.deepEqual(await allowed.service.deleteFloor('floor-1', owner), { deleted: true });
  });

  test('parked vehicle blocks zone delete with a clear message', async () => {
    const { service, deleted } = makeService({
      floors: [floorRow('floor-1')],
      zones: [zoneRow('zone-1', 'floor-1', 'B')],
      allocs: [allocRow('zone-1')],
    });
    await assert.rejects(service.deleteZone('zone-1', owner), /has parked vehicles/);
    assert.deepEqual(deleted, []);
  });

  test('next zone code reuses the smallest unused letter and ranges split equally', () => {
    const { service } = makeService({ floors: [], zones: [] });
    assert.deepEqual(service['nextZoneCodes'](['A', 'C'], 3), ['B', 'D', 'E']);
    assert.deepEqual(service['buildEqualSlotRanges'](10, ['Car', 'Bike']), [
      { fromSlot: 1, toSlot: 5, vehicleType: 'Car' },
      { fromSlot: 6, toSlot: 10, vehicleType: 'Bike' },
    ]);
  });

  test('park preview decides span and bike-only slots in the backend', async () => {
    const bikeZone = { ...zoneRow('zone-1', 'floor-1', 'A', ['Car', 'Bike']),
      slot_ranges: [{ fromSlot: 1, toSlot: 10, vehicleType: 'Bike' }] };
    const { service } = makeService({ floors: [floorRow('floor-1')], zones: [bikeZone] });
    const blocked = await service.parkPreview(
      { zoneId: 'zone-1', vehicleType: 'Car', targetStartUnit: 1 }, owner,
    );
    assert.equal(blocked.isAvailable, false);
    assert.match(blocked.errorMessage, /2-Wheelers/);
    const carZone = { ...zoneRow('zone-2', 'floor-1', 'D'), total_slots: 30 };
    const second = makeService({ floors: [floorRow('floor-1')], zones: [carZone] });
    const preview = await second.service.parkPreview(
      { zoneId: 'zone-2', vehicleType: 'Car', targetStartUnit: 1 }, owner,
    );
    assert.deepEqual(preview.slotCodes, ['D-01', 'D-02']);
    assert.equal(preview.requiredSlots, 2);
    assert.equal(preview.isAvailable, true);
  });
});

describe('task 187 parking High fixes', () => {
  const { ParkingRepository } = require('../dist/parking/parking.repository.js');
  const { ParkingService } = require('../dist/parking/parking.service.js');

  // Fake DB: zone B has 10 units; overlap rows are injected per case.
  const makeRepo = (overlapRows = []) => new ParkingRepository({
    query: async (sql) => {
      if (/FROM zones/.test(sql)) return { rows: [{ id: 'zone-1', code: 'B', total_slots: 10 }] };
      if (/UPPER\(vehicle_number\) = UPPER\(\$2\)/.test(sql)) return { rows: [] };
      if (/FROM slot_allocations/.test(sql)) {
        return { rows: overlapRows.map((r) => ({ vehicle_type: 'Bike', ...r })) };
      }
      if (/INSERT INTO slot_allocations/.test(sql)) {
        return { rows: [{ id: 'alloc-9', zone_id: 'zone-1', start_unit: 1, unit_span: 1 }] };
      }
      return { rows: [] };
    },
  });
  const alloc = (over = {}) => ({
    zoneId: 'zone-1', startUnit: 1, unitSpan: 1,
    vehicleNumber: 'DHA-9', vehicleType: 'Car', ...over,
  });

  test('allocation outside the zone is rejected before insert', async () => {
    await assert.rejects(makeRepo().createZoneAllocation('owner-1', alloc({ startUnit: 9999, unitSpan: 2000000000 })), /outside this zone/);
    await assert.rejects(makeRepo().createZoneAllocation('owner-1', alloc({ startUnit: 10, unitSpan: 2 })), /outside this zone/);
    await assert.rejects(makeRepo().createZoneAllocation('owner-1', alloc({ startUnit: 0 })), /outside this zone/);
  });

  test('overlapping allocation conflicts, shared bike sub-slot still parks', async () => {
    const full = [{ start_unit: 1, unit_span: 2, sub_slot: 'FULL' }];
    await assert.rejects(makeRepo(full).createZoneAllocation('owner-1', alloc({ startUnit: 2 })), /already occupied/);
    const bikeA = [{ start_unit: 1, unit_span: 1, sub_slot: 'A' }];
    await assert.rejects(
      makeRepo(bikeA).createZoneAllocation('owner-1', alloc({ subSlot: 'A', vehicleType: 'Bike' })),
      /already occupied/,
    );
    const ok = await makeRepo(bikeA).createZoneAllocation('owner-1', alloc({ subSlot: 'B', vehicleType: 'Bike' }));
    assert.equal(ok.id, 'alloc-9');
  });

  test('QR public origin is owner-scoped with a global fallback', async () => {
    const store = new Map([['qr_public_origin', { value: 'https://global.example.com', updatedAt: 'g' }]]);
    const repo = {
      resolveOwnerId: async (user) => (user.role === 'super-admin' ? null : user.sub),
      getAppSetting: async (key) => store.get(key) ?? null,
      setAppSetting: async (key, value) => store.set(key, { value, updatedAt: 'now' }),
    };
    const service = new ParkingService(repo);
    const ownerA = { sub: 'owner-a', role: 'owner' };
    const ownerB = { sub: 'owner-b', role: 'owner' };
    await service.setPublicOrigin({ origin: 'https://a.example.com' }, ownerA);
    assert.equal((await service.getPublicOrigin(ownerA)).origin, 'https://a.example.com');
    // Owner B never sees or overwrites A's origin; B still falls back to the global tunnel origin.
    assert.equal((await service.getPublicOrigin(ownerB)).origin, 'https://global.example.com');
    await service.setPublicOrigin({ origin: 'https://b.example.com' }, ownerB);
    assert.equal((await service.getPublicOrigin(ownerA)).origin, 'https://a.example.com');
    assert.equal(store.get('qr_public_origin').value, 'https://global.example.com');
  });
});

describe('task 192 zone vehicle selected auto-zone', () => {
  const { ParkingService } = require('../dist/parking/parking.service.js');
  const zoneRow = (id, code, allowed, ranges = []) => ({
    id, floor_id: 'floor-1', floor_name: 'Ground', owner_id: 'owner-1',
    name: `Zone ${code}`, code, total_slots: 10, occupied_slots: 0,
    allowed_vehicle_types: allowed, slot_ranges: ranges, is_maintenance: false, is_custom: true,
  });
  const makeService = (zones) => {
    const created = [];
    const repo = {
      resolveOwnerId: async () => 'owner-1',
      resolveWriteOwnerId: async () => 'owner-1',
      listFloors: async () => [],
      listZones: async () => zones,
      listActiveAllocations: async () => [],
      listMonthlySubscriptionCounts: async () => new Map(),
      listSettings: async () => [],
      withParkLock: async (_ownerId, work) => work(),
      createZoneAllocation: async (_ownerId, dto) => {
        created.push(dto);
        return {
          id: `alloc-${created.length}`, owner_id: 'owner-1', registration_id: null,
          zone_id: dto.zoneId, start_unit: dto.startUnit, unit_span: dto.unitSpan ?? 1,
          sub_slot: dto.subSlot ?? 'FULL', vehicle_number: dto.vehicleNumber,
          vehicle_type: dto.vehicleType, vehicle_icon: dto.vehicleIcon ?? null,
          token: dto.token ?? null, driver_name: dto.driverName ?? null,
          customer_name: dto.customerName ?? null, allocated_at: new Date(),
          is_monthly: !!dto.isMonthly,
        };
      },
    };
    return { service: new ParkingService(repo), created };
  };
  const owner = { sub: 'owner-1', role: 'owner' };

  test('preview suggests the selected zone instead of a dead-end enable error', async () => {
    const { service } = makeService([
      zoneRow('zone-c', 'C', ['Car', 'Bike']),
      zoneRow('zone-d', 'D', ['Truck', 'Van']),
    ]);
    const preview = await service.parkPreview(
      { zoneId: 'zone-c', vehicleType: 'Truck', targetStartUnit: 3 }, owner,
    );
    assert.equal(preview.isAvailable, false);
    assert.equal(preview.suggestedZone.id, 'zone-d');
    assert.match(preview.errorMessage, /Zone D was selected automatically/);
    assert.doesNotMatch(preview.errorMessage, /Enable it|not enabled/);
  });

  test('park with a clicked slot auto-parks in the selected zone only', async () => {
    const { service, created } = makeService([
      zoneRow('zone-c', 'C', ['Car', 'Bike']),
      zoneRow('zone-d', 'D', ['Truck']),
    ]);
    const res = await service.parkVehicle({
      zoneId: 'zone-c', vehicleNumber: 'DHA-192', vehicleType: 'Truck',
      token: 'TN-192192', targetStartUnit: 3,
    }, owner);
    assert.equal(res.success, true);
    assert.equal(res.allocation.zoneId, 'zone-d');
    assert.equal(created.length, 1);
    assert.equal(created[0].zoneId, 'zone-d');
    assert.match(res.message, /was selected automatically/);
  });

  test('slot ranges never add a type the owner did not select', async () => {
    const { service } = makeService([
      zoneRow('zone-c', 'C', ['Car'], [{ fromSlot: 1, toSlot: 10, vehicleType: 'Truck' }]),
    ]);
    const preview = await service.parkPreview(
      { zoneId: 'zone-c', vehicleType: 'Truck', targetStartUnit: 1 }, owner,
    );
    assert.equal(preview.suggestedZone, null);
    assert.match(preview.errorMessage, /is not selected in any zone/);
    const res = await service.parkVehicle({
      zoneId: 'zone-c', vehicleNumber: 'DHA-193', vehicleType: 'Truck', token: 'TN-193193',
    }, owner);
    assert.equal(res.success, false);
    assert.match(res.message, /is not selected in any zone/);
    assert.doesNotMatch(res.message, /Please enable/);
  });

  test('available types are exactly the selected list, Van included', async () => {
    const { service } = makeService([zoneRow('zone-d', 'D', ['Van', 'truck', 'Van'])]);
    const { zones } = await service.findAllZones(owner);
    assert.deepEqual(zones[0].availableVehicleTypes.map((t) => t.type), ['Van', 'Truck']);
  });
});

// Medium fix (2026-12-17): direct-loopback QR origin save and shared slot validation.
const { isDirectLoopbackRequest } = require('../dist/common/local-request.js');
const { ParkingController } = require('../dist/parking/parking.controller.js');
const { validateAssignedSlot } = require('../dist/common/slot-validation.js');

describe('public-origin local save (direct loopback only)', () => {
  const direct = { ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' }, headers: {} };

  test('tunnel script direct loopback request is allowed', () => {
    assert.equal(isDirectLoopbackRequest(direct), true);
    assert.equal(isDirectLoopbackRequest({ ip: '::1', socket: { remoteAddress: '::1' }, headers: {} }), true);
  });

  test('LAN request through the frontend proxy is not direct loopback', () => {
    // After proxy xfwd the LAN client IP is appended, even though the proxy itself is loopback.
    assert.equal(isDirectLoopbackRequest({
      ip: '192.168.1.20', socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-for': '192.168.1.20', 'x-forwarded-host': '192.168.1.10:4200' },
    }), false);
    // A spoofed forwarded header still marks the request as proxied.
    assert.equal(isDirectLoopbackRequest({
      ...direct, headers: { 'x-forwarded-for': '127.0.0.1' },
    }), false);
    assert.equal(isDirectLoopbackRequest({
      ip: '203.0.113.9', socket: { remoteAddress: '127.0.0.1' },
      headers: { 'cf-connecting-ip': '203.0.113.9' },
    }), false);
    assert.equal(isDirectLoopbackRequest({
      ip: '192.168.1.20', socket: { remoteAddress: '192.168.1.20' }, headers: {},
    }), false);
  });

  test('controller rejects a proxied overwrite and accepts the direct tunnel save', async () => {
    const saved = [];
    const controller = new ParkingController({
      setPublicOrigin: async (dto) => { saved.push(dto.origin); return { origin: dto.origin }; },
    });
    await assert.rejects(
      controller.setPublicOriginLocal(
        { origin: 'https://evil.example' },
        { ip: '192.168.1.20', socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': '192.168.1.20' } },
      ),
      ForbiddenException,
    );
    assert.deepEqual(saved, []);
    const res = await controller.setPublicOriginLocal({ origin: 'https://abc.trycloudflare.com' }, direct);
    assert.equal(res.origin, 'https://abc.trycloudflare.com');
    assert.deepEqual(saved, ['https://abc.trycloudflare.com']);
  });
});

describe('shared slot validation (create, renew, gate check-in)', () => {
  // Fake executor answers each validator query by table, so no real database is touched.
  function makeSlotExecutor({ zones = [{ id: 'zone-a', code: 'A', total_slots: 10 }], zoneCount = null, passes = [], allocations = [], parked = [], ownAllocation = null, monthlyCounts = [] } = {}) {
    return {
      query: async (sql) => {
        if (/FROM slot_allocations\s+WHERE id =/.test(sql)) return { rows: ownAllocation ? [ownAllocation] : [] };
        if (/FROM zones/.test(sql) && /UPPER\(code\)/.test(sql)) {
          return { rows: zones.map((z) => ({
            name: `Zone ${z.code}`, allowed_vehicle_types: ['Car', 'Bike', 'Cycle'],
            slot_ranges: [{ fromSlot: 1, toSlot: 60, vehicleType: 'Car' }], is_maintenance: false, ...z,
          })) };
        }
        if (/COUNT\(\*\)::text AS total FROM zones/.test(sql)) return { rows: [{ total: String(zoneCount ?? zones.length) }] };
        if (/FROM zones/.test(sql)) return { rows: zones.map((z) => ({
          name: `Zone ${z.code}`, allowed_vehicle_types: ['Car', 'Bike', 'Cycle'],
          slot_ranges: [{ fromSlot: 1, toSlot: 60, vehicleType: 'Car' }], is_maintenance: false, ...z,
        })) };
        if (/FROM registrations/.test(sql) && /package_type = 'Monthly'/.test(sql)) {
          return { rows: monthlyCounts };
        }
        if (/FROM registrations/.test(sql)) return { rows: passes };
        if (/FROM slot_allocations/.test(sql)) return { rows: allocations };
        if (/FROM entry_exit_logs/.test(sql)) return { rows: parked };
        return { rows: [] };
      },
    };
  }
  const base = { ownerId: 'owner-1', vehicleNumber: 'DHA-1', vehicleType: 'Car', allowLabelWhenNoZones: true };

  test('a real free slot is normalized and accepted', async () => {
    assert.equal(await validateAssignedSlot(makeSlotExecutor(), { ...base, rawSlot: 'a-1' }), 'A-01');
    assert.equal(await validateAssignedSlot(makeSlotExecutor(), { ...base, rawSlot: '  ' }), null);
  });

  test('fake, out-of-zone and malformed slots are rejected', async () => {
    await assert.rejects(validateAssignedSlot(makeSlotExecutor(), { ...base, rawSlot: 'A-99' }), BadRequestException);
    await assert.rejects(validateAssignedSlot(makeSlotExecutor({ zones: [], zoneCount: 2 }), { ...base, rawSlot: 'Z-99' }), BadRequestException);
    await assert.rejects(validateAssignedSlot(makeSlotExecutor(), { ...base, rawSlot: 'A-FULL' }), BadRequestException);
    await assert.rejects(validateAssignedSlot(makeSlotExecutor(), { ...base, rawSlot: 'Dynamic' }), BadRequestException);
  });

  test('no-zone owner keeps the slot label, but a duplicate label still conflicts', async () => {
    const noZones = { zones: [], zoneCount: 0 };
    assert.equal(await validateAssignedSlot(makeSlotExecutor(noZones), { ...base, rawSlot: 'b-3' }), 'B-03');
    await assert.rejects(
      validateAssignedSlot(makeSlotExecutor({ ...noZones, passes: [{ vehicle_type: 'Car' }] }), { ...base, rawSlot: 'B-03' }),
      ConflictException,
    );
  });

  test('a slot held by another pass, allocation or parked vehicle conflicts', async () => {
    await assert.rejects(
      validateAssignedSlot(makeSlotExecutor({ passes: [{ vehicle_type: 'Car' }] }), { ...base, rawSlot: 'A-01' }),
      ConflictException,
    );
    await assert.rejects(
      validateAssignedSlot(makeSlotExecutor({ allocations: [{ vehicle_type: 'Car', sub_slot: 'FULL', start_unit: 1 }] }), { ...base, rawSlot: 'A-01' }),
      ConflictException,
    );
    await assert.rejects(
      validateAssignedSlot(makeSlotExecutor({ parked: [{ vehicle_type: 'Car' }] }), { ...base, rawSlot: 'A-01' }),
      ConflictException,
    );
  });

  test('parked bike sub-slot B may share with one other bike, never with a car', async () => {
    const ownAllocation = {
      slot_code: 'A-01', vehicle_number: 'DHA-2', sub_slot: 'B', status: 'OCCUPIED', registration_id: null,
    };
    const bike = { ...base, vehicleNumber: 'DHA-2', vehicleType: 'Bike', rawSlot: 'A-01', allocationId: '11111111-1111-4111-8111-111111111111' };
    assert.equal(await validateAssignedSlot(makeSlotExecutor({
      ownAllocation,
      passes: [{ vehicle_type: 'Bike' }],
      allocations: [{ vehicle_type: 'Bike', sub_slot: 'A', start_unit: 1 }],
      parked: [{ vehicle_type: 'Bike' }],
    }), bike), 'A-01');
    await assert.rejects(validateAssignedSlot(makeSlotExecutor({
      ownAllocation,
      passes: [{ vehicle_type: 'Car' }],
    }), bike), ConflictException);
    // The assigned slot must match the parked allocation slot.
    await assert.rejects(validateAssignedSlot(makeSlotExecutor({ ownAllocation }), { ...bike, rawSlot: 'A-02' }), ConflictException);
  });
});

// New-check backend Medium 14 fix (2026-12-17) + refund collection correction.
describe('new-check backend Medium fixes', () => {
  test('M1 browser Origin/Referer on loopback is not the tunnel script', () => {
    const direct = { ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' }, headers: {} };
    assert.equal(isDirectLoopbackRequest(direct), true);
    assert.equal(isDirectLoopbackRequest({ ...direct, headers: { origin: 'https://evil.example' } }), false);
    assert.equal(isDirectLoopbackRequest({ ...direct, headers: { referer: 'https://evil.example/' } }), false);
    assert.equal(isDirectLoopbackRequest({ ...direct, headers: { 'sec-fetch-site': 'cross-site' } }), false);
  });

  test('M7/M8/M10 slot validator blocks maintenance, bike range, reserved daily, ambiguous code', async () => {
    const zone = (over = {}) => ({
      id: 'zone-d', code: 'D', total_slots: 10, name: 'Zone D',
      allowed_vehicle_types: ['Car', 'Bike'], slot_ranges: [], is_maintenance: false, ...over,
    });
    const execFor = (zones, monthlyCounts = []) => ({
      query: async (sql) => {
        if (/FROM zones/.test(sql) && /UPPER\(code\)/.test(sql)) return { rows: zones };
        if (/FROM zones/.test(sql)) return { rows: zones };
        if (/package_type = 'Monthly'/.test(sql)) return { rows: monthlyCounts };
        return { rows: [] };
      },
    });
    const base = { ownerId: 'owner-1', vehicleNumber: 'DHA-1', vehicleType: 'Car' };
    await assert.rejects(
      validateAssignedSlot(execFor([zone({ is_maintenance: true })]), { ...base, rawSlot: 'D-01' }),
      /maintenance/,
    );
    await assert.rejects(
      validateAssignedSlot(execFor([zone({
        slot_ranges: [{ fromSlot: 1, toSlot: 10, vehicleType: 'Bike' }],
      })]), { ...base, rawSlot: 'D-01' }),
      /2-Wheelers/,
    );
    await assert.rejects(
      validateAssignedSlot(execFor([zone(), zone({ id: 'zone-d2' })]), { ...base, rawSlot: 'D-01' }),
      /more than one floor/,
    );
    // One active monthly Car reserves the tail unit D-10 for monthly; Daily cannot take it, Monthly can.
    const monthly = [{ vtype: 'car', cnt: 1 }];
    await assert.rejects(
      validateAssignedSlot(execFor([zone()], monthly), { ...base, rawSlot: 'D-10', packageType: 'Daily' }),
      /reserved for Monthly/,
    );
    assert.equal(
      await validateAssignedSlot(execFor([zone()], monthly), { ...base, rawSlot: 'D-10', packageType: 'Monthly' }),
      'D-10',
    );
    assert.equal(
      await validateAssignedSlot(execFor([zone()], monthly), { ...base, rawSlot: 'D-01', packageType: 'Daily' }),
      'D-01',
    );
  });

  test('M6/M14 direct allocation parks with span and rules, car sub-slot never shares', async () => {
    const { ParkingService } = require('../dist/parking/parking.service.js');
    const { ParkingRepository } = require('../dist/parking/parking.repository.js');
    const zoneRow = {
      id: 'zone-d', floor_id: 'floor-1', floor_name: 'Ground', owner_id: 'owner-1',
      name: 'Zone D', code: 'D', total_slots: 10, occupied_slots: 0,
      allowed_vehicle_types: ['Car', 'Bus', 'Bike'], slot_ranges: [],
      is_maintenance: false, is_custom: true,
    };
    const created = [];
    const repo = {
      resolveOwnerId: async () => 'owner-1',
      resolveWriteOwnerId: async () => 'owner-1',
      listZones: async () => [zoneRow],
      listActiveAllocations: async () => [],
      listMonthlySubscriptionCounts: async () => new Map(),
      listSettings: async () => [],
      withParkLock: async (_o, work) => work(),
      createZoneAllocation: async (_o, dto) => {
        created.push(dto);
        return {
          id: 'alloc-1', owner_id: 'owner-1', registration_id: null, zone_id: dto.zoneId,
          start_unit: dto.startUnit, unit_span: dto.unitSpan, sub_slot: dto.subSlot ?? 'FULL',
          vehicle_number: dto.vehicleNumber, vehicle_type: dto.vehicleType,
          vehicle_icon: null, token: dto.token ?? null, driver_name: null,
          customer_name: null, allocated_at: new Date(), is_monthly: !!dto.isMonthly,
        };
      },
    };
    const service = new ParkingService(repo);
    const owner = { sub: 'owner-1', role: 'owner' };
    // Client asks span 60 + subSlot B for a Bus; server parks the real 6-unit span, no sub-slot.
    const alloc = await service.createAllocation({
      zoneId: 'zone-d', startUnit: 1, unitSpan: 60, subSlot: 'B',
      vehicleNumber: 'DHA-BUS', vehicleType: 'Bus',
    }, owner);
    assert.equal(alloc.unitSpan, 6);
    assert.equal(created[0].unitSpan, 6);
    assert.equal(created[0].subSlot, undefined);
    // Preview and park agree on the Car span in a custom zone.
    const preview = await service.parkPreview(
      { zoneId: 'zone-d', vehicleType: 'Car', targetStartUnit: 1 }, owner,
    );
    assert.equal(preview.requiredSlots, 2);
    const parked = await service.parkVehicle({
      zoneId: 'zone-d', vehicleNumber: 'DHA-CAR', vehicleType: 'Car', targetStartUnit: 3,
    }, owner);
    assert.equal(parked.success, true);
    assert.equal(parked.allocation.unitSpan, 2);
    // Repository overlap: car with subSlot B cannot share a bike unit.
    const repoDb = new ParkingRepository({
      query: async (sql) => {
        if (/FROM zones/.test(sql)) return { rows: [{ id: 'zone-d', code: 'D', total_slots: 10 }] };
        if (/UPPER\(vehicle_number\) = UPPER\(\$2\)/.test(sql)) return { rows: [] };
        if (/FROM slot_allocations/.test(sql)) {
          return { rows: [{ start_unit: 1, unit_span: 1, sub_slot: 'A', vehicle_type: 'Bike' }] };
        }
        return { rows: [] };
      },
    });
    await assert.rejects(
      repoDb.createZoneAllocation('owner-1', {
        zoneId: 'zone-d', startUnit: 1, unitSpan: 1, subSlot: 'B',
        vehicleNumber: 'DHA-2', vehicleType: 'Car',
      }),
      /already occupied/,
    );
  });

  test('M5 release by plate matching many allocations conflicts, super-admin needs owner', async () => {
    const { ParkingRepository } = require('../dist/parking/parking.repository.js');
    const { ParkingService } = require('../dist/parking/parking.service.js');
    const repo = new ParkingRepository({
      query: async () => ({
        rows: [
          { id: 'a1', owner_id: 'owner-1', token: 'TN-111111', vehicle_number: 'DHA-1' },
          { id: 'a2', owner_id: 'owner-2', token: 'TN-222222', vehicle_number: 'DHA-1' },
        ],
      }),
    });
    await assert.rejects(repo.releaseAllocationByKey(null, 'DHA-1'), /matches 2 parked allocations/);
    const service = new ParkingService({
      resolveOwnerId: async () => null,
      resolveWriteOwnerId: async () => null,
      releaseAllocationByKey: async () => 0,
    });
    await assert.rejects(
      service.releaseAllocationByKey({ key: 'DHA-1' }, { sub: 'admin', role: 'super-admin' }),
      /select an owner/,
    );
  });

  test('M9 second active package for one type is blocked, in-use delete needs replacement', async () => {
    const { PackagesRepository } = require('../dist/packages/packages.repository.js');
    const existing = {
      id: 'pkg-1', owner_id: null, package_name: 'Car Monthly', vehicle_type: 'Car',
      daily_price: '100', monthly_price: '3000', discount_percent: '0',
      is_active: true, description: null, created_at: new Date(), updated_at: new Date(),
    };
    const repo = new PackagesRepository({
      query: async (sql) => {
        if (/FROM packages/.test(sql) && /vehicle_type/.test(sql)) return { rows: [existing] };
        if (/FROM registrations/.test(sql)) return { rows: [{ n: '2' }] };
        if (/FROM packages/.test(sql)) return { rows: [existing] };
        return { rows: [] };
      },
    });
    await assert.rejects(
      repo.insert({ name: 'Car Special', vehicleType: 'Car', dailyPrice: 10, monthlyPrice: 500 }, null),
      /already exists/,
    );
    const deleteRepo = new PackagesRepository({
      query: async (sql) => {
        if (/FROM registrations/.test(sql)) return { rows: [{ n: '2' }] };
        if (/id <> \$1/.test(sql)) return { rows: [] };
        return { rows: [existing] };
      },
    });
    await assert.rejects(deleteRepo.deactivate('pkg-1', null), /active pass/);
  });

  test('M13 start date far past or far future is rejected before any write', async () => {
    const { MemberRepository } = require('../dist/member/member.repository.js');
    const repo = new MemberRepository({ query: async () => ({ rows: [] }) });
    const owner = { sub: 'owner-1', role: 'owner' };
    const dto = (startDate) => ({
      customerName: 'Test', mobileNumber: '01712345678', vehicleNumber: 'DHA-1',
      vehicleType: 'Car', packageType: 'Monthly', startDate,
    });
    await assert.rejects(repo.createRegistration(dto('2099-01-01'), owner), /31 days ahead/);
    const past = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
    await assert.rejects(repo.createRegistration(dto(past), owner), /more than 1 day in the past/);
  });

  test('registration, renew and invoice are blocked until a floor and zone exist', async () => {
    const { MemberRepository } = require('../dist/member/member.repository.js');
    const owner = { sub: '11111111-1111-4111-8111-111111111111', role: 'owner' };
    const registration = {
      id: '22222222-2222-4222-8222-222222222222', owner_id: owner.sub,
      vehicle_number: 'DHA-1', vehicle_type: 'Car', package_type: 'Monthly',
      status: 'Expired', end_date: new Date(Date.now() - 86400000),
    };
    // has_floor/has_zone flip per case; every other query is answered by table so no write can slip through.
    const makeRepo = (hasFloor, hasZone) => {
      const client = {
        query: async (sql) => {
          if (/has_floor/.test(sql)) return { rows: [{ has_floor: hasFloor, has_zone: hasZone }] };
          if (/FROM registrations/.test(sql) && /FOR UPDATE/.test(sql)) return { rows: [registration] };
          return { rows: [] };
        },
        release: () => {},
      };
      return new MemberRepository({
        query: async (sql) => {
          if (/has_floor/.test(sql)) return { rows: [{ has_floor: hasFloor, has_zone: hasZone }] };
          if (/FROM registrations/.test(sql)) return { rows: [registration] };
          return { rows: [] };
        },
        getClient: async () => client,
      });
    };
    const dto = {
      customerName: 'Test', mobileNumber: '01712345678', vehicleNumber: 'DHA-1',
      vehicleType: 'Car', packageType: 'Monthly',
    };
    for (const [hasFloor, hasZone] of [[false, false], [true, false], [false, true]]) {
      const repo = makeRepo(hasFloor, hasZone);
      await assert.rejects(repo.createRegistration(dto, owner), /Create a floor and zone first/);
      await assert.rejects(repo.renewRegistration(registration.id, {}, owner), /Create a floor and zone first/);
      await assert.rejects(
        repo.saveManualInvoice({ registrationId: registration.id }, owner),
        /Create a floor and zone first/,
      );
    }
  });

  test('M12 stale revoked refresh replay never bumps token version again', async () => {
    const { AuthService } = require('../dist/auth/auth.service.js');
    let bumps = 0;
    const service = new AuthService(
      { verifyAsync: async () => ({ sub: 'user-1', type: 'refresh', jti: 'jti-1', v: 1 }) },
      { get: () => undefined },
      { bumpTokenVersion: async () => { bumps++; } },
      { isTokenRevoked: async () => true },
    );
    service.findUserById = async () => ({ id: 'user-1', tokenVersion: 2 });
    await assert.rejects(service.refreshAccessToken('token'), /invalid or expired/);
    assert.equal(bumps, 0);
    service.findUserById = async () => ({ id: 'user-1', tokenVersion: 1 });
    service.logAudit = async () => {};
    await assert.rejects(service.refreshAccessToken('token'), /invalid or expired/);
    assert.equal(bumps, 1);
    await assert.rejects(service.refreshAccessToken('token'), /invalid or expired/);
    assert.equal(bumps, 1);
  });
});

// Task 207: 011 staff/settings phone and filter-proof entry/refund serials.
describe('task 207 frontend Medium fixes (backend support)', () => {
  const { validate } = require('class-validator');
  const { RefundsService } = require('../dist/refunds/refunds.service.js');

  test('settings/staff phone accepts 011 and 012 numbers, rejects short numbers', async () => {
    for (const phone of ['01112345678', '01212345678', '01712345678']) {
      const dto = plainToInstance(SyncProfileDto, { role: 'guard', phone });
      assert.deepEqual(await validate(dto), [], `phone ${phone} should pass`);
    }
    const short = plainToInstance(SyncProfileDto, { role: 'guard', phone: '0111234567' });
    assert.ok((await validate(short)).some((e) => e.property === 'phone'));
  });

  test('entry-exit list carries the server serial through to the record', async () => {
    const row = {
      id: 'log-1', registration_id: null, owner_id: 'owner-1', token: 'TN-1',
      vehicle_number: 'DHA-1', vehicle_type: 'Car', package_type: 'Monthly',
      floor_name: null, zone_name: null, slot_code: 'A-01',
      entry_time: new Date(), exit_time: null, status: 'Parked',
      customer_name: 'A', mobile_number: '01112345678', amount: 0, serial_no: '7',
    };
    const repo = {
      resolveOwnerId: async () => 'owner-1',
      listLogs: async () => [row],
      listParkedLogs: async () => [row],
      listTodayLogs: async () => [row],
      getSummary: async () => ({ today_in: '1', today_out: '0', currently_parked: '1' }),
      countLogs: async () => 1,
      filteredCollection: async () => 0,
      getTodayCollection: async () => 0,
    };
    const service = new EntryExitService(repo);
    const res = await service.list({ sub: 'u1', role: 'owner' }, '1000', '0', { search: 'TN-1' });
    assert.equal(res.logs[0].serialNo, 7);
    assert.equal(res.activeVehicles[0].serialNo, 7);
  });

  test('refund list carries the server serial through, filtered or not', async () => {
    const row = {
      id: '11111111-1111-4111-8111-111111111111', payment_id: 'p1', registration_id: 'r1',
      owner_id: '22222222-2222-4222-8222-222222222222', refund_amount: 100, reason: 'x',
      status: 'Pending', refund_method: 'Cash', payout_number: null, admin_notes: null,
      requested_by: 'u1', approved_by: null, reviewed_at: null, disbursed_by: null,
      disbursed_at: null, disbursal_trx_id: null, disbursal_notes: null,
      created_at: new Date(), serial_no: '10',
    };
    const repo = {
      findAllForOwner: async () => [row],
      countForOwner: async () => 2,
    };
    const service = new RefundsService(repo, {});
    const owner = { sub: '22222222-2222-4222-8222-222222222222', role: 'owner' };
    const res = await service.findAll(owner, { limit: 100, offset: 0 }, { status: 'Pending' });
    assert.equal(res.refunds[0].serialNo, 10);
    assert.equal(res.total, 2);
  });
});

// Task 209: super-admin scope is the sum of owner-role owners in every total/list query.
describe('task 209 super-admin scope unification', () => {
  const { PaymentsRepository } = require('../dist/payments/payments.repository.js');
  const { EntryExitRepository } = require('../dist/entry-exit/entry-exit.repository.js');
  const { DashboardRepository } = require('../dist/dashboard/dashboard.repository.js');
  const captureDb = (sqls) => ({
    query: async (sql) => {
      sqls.push(sql);
      return { rows: [{ total: '0', owners: '0', managers: '0', guards: '0' }] };
    },
  });
  const ownerScope = /IN \(SELECT id FROM users WHERE role = 'owner'\)/;

  test('payments list/totals/refund totals use owner-role scope for super-admin', async () => {
    const sqls = [];
    const repo = new PaymentsRepository(captureDb(sqls));
    const admin = { sub: 'admin-1', role: 'super-admin' };
    await repo.findPageForUser(admin, 10, 0, {});
    await repo.paymentMethodTotals(admin);
    await repo.completedRefundTotals(admin);
    assert.equal(sqls.length, 3);
    for (const sql of sqls) assert.match(sql, ownerScope);
  });

  test('entry-exit list/parked/today/collection use owner-role scope for super-admin', async () => {
    const sqls = [];
    const repo = new EntryExitRepository(captureDb(sqls));
    await repo.listLogs(null, 10, 0, {});
    await repo.listParkedLogs(null);
    await repo.listTodayLogs(null);
    await repo.getTodayCollection(null);
    assert.equal(sqls.length, 4);
    for (const sql of sqls) {
      assert.match(sql, ownerScope);
      assert.doesNotMatch(sql, /\$1::uuid IS NULL OR/);
    }
  });

  test('dashboard counts/records/activity use owner-role scope for super-admin', async () => {
    const sqls = [];
    const repo = new DashboardRepository(captureDb(sqls));
    await repo.getUserCounts(null);
    await repo.getRegistrationCounts(null);
    await repo.getParkingZoneStats(null);
    await repo.getSlotAllocationStats(null);
    await repo.getTodayRecords(null);
    await repo.getRecentActivities(null);
    assert.equal(sqls.length, 6);
    for (const sql of sqls) {
      assert.match(sql, ownerScope);
      assert.doesNotMatch(sql, /\$1::uuid IS NULL OR/);
    }
  });
});

describe('truck slot size', () => {
  const { requiredVehicleUnits } = require('../dist/common/parking-rules.js');

  test('truck takes exactly 1 slot, old saved unitSize 6 ignored', () => {
    assert.equal(requiredVehicleUnits('A', 'Truck'), 1);
    assert.equal(requiredVehicleUnits('D', 'truck', [
      { key: 'vehicleUnits', value: [{ type: 'Truck', unitSize: 6 }] },
    ]), 1);
    assert.equal(requiredVehicleUnits('A', 'Bus'), 6);
  });
});
