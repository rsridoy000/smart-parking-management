import { PermissionCode } from '@smart-parking/shared-types';
import { UserRole } from './user.model';

export interface NavItem {
  label: string;
  icon: string;
  route: string;
  // One permission code from the shared registry hides or shows the item.
  // Roles stay only for the role-split management pages, which have a separate route per role.
  permission?: PermissionCode;
  roles?: UserRole[];
  badge?: string;
}

export const NAV_ITEMS: NavItem[] = [
  {
    label: 'Dashboard',
    icon: 'dashboard',
    route: '/dashboard',
    permission: 'dashboard.view',
  },
  {
    label: 'Owner Management',
    icon: 'business',
    route: '/super-admin/owner-management',
    roles: ['super-admin'],
  },
  {
    label: 'Manager Management',
    icon: 'manage_accounts',
    route: '/super-admin/manager-management',
    roles: ['super-admin'],
  },
  {
    label: 'Manager Management',
    icon: 'manage_accounts',
    route: '/owner/manager-management',
    roles: ['owner'],
  },
  {
    label: 'Guard Management',
    icon: 'security',
    route: '/super-admin/guard-management',
    roles: ['super-admin'],
  },
  {
    label: 'Guard Management',
    icon: 'security',
    route: '/owner/guard-management',
    roles: ['owner'],
  },
  {
    label: 'Guard Management',
    icon: 'security',
    route: '/manager/guard-management',
    roles: ['manager'],
  },
  {
    label: 'Members',
    icon: 'app_registration',
    route: '/registration',
    permission: 'registrations.create',
  },
  {
    label: 'Subscription',
    icon: 'card_membership',
    route: '/subscriptions',
    permission: 'subscriptions.view',
  },
  {
    label: 'Packages',
    icon: 'inventory_2',
    route: '/package',
    permission: 'packages.view',
  },
  {
    label: 'Entry / Exit',
    icon: 'swap_horiz',
    route: '/entry-exit',
    permission: 'entry-exit.view',
  },
  {
    label: 'Parking Area',
    icon: 'local_parking',
    route: '/parking-area',
    permission: 'parking.zones.view',
  },
  {
    label: 'Payment History',
    icon: 'payment',
    route: '/payments',
    permission: 'payments.view',
  },
  {
    label: 'Records',
    icon: 'bar_chart',
    route: '/records',
    permission: 'entry-exit.view',
  },
  {
    label: 'Reports & Refunds',
    icon: 'assignment_return',
    route: '/reports',
    permission: 'refunds.view',
  },
  {
    label: 'Settings',
    icon: 'settings',
    route: '/settings',
    permission: 'profile.view',
  },
];
