
import type { UserRole } from './index';

export interface PermissionDefinition {
  component: string;
  roles: readonly UserRole[];
  description: string;
}


export const PERMISSION_DEFINITIONS = {
  'dashboard.view': {
    component: 'Dashboard',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View dashboard overview and summary information',
  },
  'parking.slots.view': {
    component: 'Parking Area',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View parking slots and their current availability',
  },
  'parking.zones.view': {
    component: 'Parking Area',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View parking zones and occupancy information',
  },
  'parking.slots.manage': {
    component: 'Parking Area',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Allocate, release, and manage parking slots',
  },
  // Zone and floor structure is super-admin / owner only, unlike slot allocation which managers can also do.
  'parking.zones.manage': {
    component: 'Parking Area',
    roles: ['super-admin', 'owner'],
    description: 'Create, update, and delete parking zones and floors',
  },
  'entry-exit.view': {
    component: 'Entry-Exit',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View vehicle entry and exit records',
  },
  'entry-exit.process': {
    component: 'Entry-Exit',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Process vehicle entry and exit operations, including subscription exit',
  },
  'registrations.view': {
    component: 'Registration List',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View vehicle registration records and registration details',
  },
  'registrations.create': {
    component: 'Vehicle Registration',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Create new daily or monthly vehicle registrations',
  },
  // Every role renews an expired pass; subscriptions Exit stays manage-only, so guard sees Renew only there.
  'subscriptions.view': {
    component: 'Subscriptions',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View the subscriptions list and expired subscriptions history',
  },
  'subscriptions.renew': {
    component: 'Subscriptions',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Renew an expired member subscription',
  },
  'subscriptions.manage': {
    component: 'Subscriptions',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Exit or remove a member from the subscriptions list',
  },
  'packages.view': {
    component: 'Packages',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View available parking packages and package details',
  },
  // Any owner or manager may edit any package, global ones included; guards stay view-only.
  'packages.manage': {
    component: 'Packages',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Create, update, and delete parking packages',
  },
  'payments.view': {
    component: 'Payment History',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'View payment transactions and payment history',
  },
  'refunds.view': {
    component: 'Reports & Refunds',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View refund requests and their current status',
  },
  'refunds.request': {
    component: 'Reports & Refunds',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Submit refund requests for eligible payment transactions',
  },
  'refunds.decide': {
    component: 'Reports & Refunds',
    roles: ['super-admin', 'owner'],
    description: 'Approve or reject submitted refund requests',
  },
  // Payout is its own code so frontend button and backend route can never drift; guards never pay out.
  'refunds.payout': {
    component: 'Reports & Refunds',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Pay out an approved refund request',
  },
  'users.view': {
    component: 'User Management',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'View owner and staff account information',
  },
  'users.create': {
    component: 'Owner Management',
    roles: ['super-admin'],
    description: 'Create new owner accounts',
  },
  'users.update': {
    component: 'Owner Management',
    roles: ['super-admin', 'owner'],
    description: 'Update owner account and profile information',
  },
  'users.manage': {
    component: 'Owner Management',
    roles: ['super-admin'],
    description: 'Activate, deactivate, and delete owner accounts',
  },
  'staff.create': {
    component: 'Manager / Guard Management',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Create manager and guard accounts under an owner',
  },
  'staff.update': {
    component: 'Manager / Guard Management',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Update manager and guard account information',
  },
  'staff.toggle-status': {
    component: 'Manager / Guard Management',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Activate or deactivate manager and guard accounts',
  },
  'staff.delete': {
    component: 'Manager / Guard Management',
    roles: ['super-admin', 'owner', 'manager'],
    description: 'Delete manager and guard accounts',
  },
  'profile.view': {
    component: 'My Profile',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'View personal profile information and assigned permissions',
  },
  'profile.sync': {
    component: 'Settings',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Update personal profile information such as name, email, phone, and bio',
  },
  'profile.change-password': {
    component: 'Settings',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Change the authenticated user account password',
  },
  'member.invoice.create': {
    component: 'Member Invoice',
    roles: ['super-admin', 'owner', 'manager', 'guard'],
    description: 'Generate an invoice after successful vehicle registration and payment',
  },
} as const satisfies Record<string, PermissionDefinition>;

// A permission code is exactly one registry key, so the type and the registry can never drift apart.
export type PermissionCode = keyof typeof PERMISSION_DEFINITIONS;

export const ALL_PERMISSION_CODES = Object.keys(
  PERMISSION_DEFINITIONS,
) as PermissionCode[];

// The role's permission codes, derived from the same registry so frontend, backend and tests agree.
export function getPermissionsForRole(role: UserRole): PermissionCode[] {
  return ALL_PERMISSION_CODES.filter((code) =>
    (PERMISSION_DEFINITIONS[code].roles as readonly UserRole[]).includes(role),
  );
}
