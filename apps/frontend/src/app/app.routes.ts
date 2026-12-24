import { Routes } from '@angular/router';
import { authGuard } from './core/guards/auth.guard';
import { permissionGuard } from './core/guards/permission.guard';
import { MainLayoutComponent } from './core/layouts/main-layout/main-layout.component';

export const routes: Routes = [
  {
    path: '',
    redirectTo: 'login',
    pathMatch: 'full',
  },

  {
    path: 'login',
    loadComponent: () =>
      import('./features/auth/login/login.component').then(
        (m) => m.LoginComponent
      ),
  },

  {
    path: '',
    canActivate: [authGuard],
    component: MainLayoutComponent,
    children: [
      {
        path: 'dashboard',
        loadComponent: () =>
          import('./features/dashboard/super-admin-dashboard.component').then(
            (m) => m.SuperAdminDashboardComponent
          ),
      },

      {
        path: 'registration',
        canActivate: [permissionGuard],
        data: { permission: 'registrations.create' },
        loadComponent: () =>
          import('./features/registration/vehicle-registration.component').then(
            (m) => m.VehicleRegistrationComponent
          ),
      },
      {
        path: 'registration/package',
        canActivate: [permissionGuard],
        data: { permission: 'registrations.create' },
        loadComponent: () =>
          import('./features/registration/vehicle-registration.component').then(
            (m) => m.VehicleRegistrationComponent
          ),
      },
      {
        path: 'registration/summary',
        canActivate: [permissionGuard],
        data: { permission: 'registrations.create' },
        loadComponent: () =>
          import('./features/registration/vehicle-registration.component').then(
            (m) => m.VehicleRegistrationComponent
          ),
      },
      {
        path: 'registration/payment',
        canActivate: [permissionGuard],
        data: { permission: 'registrations.create' },
        loadComponent: () =>
          import('./features/registration/vehicle-registration.component').then(
            (m) => m.VehicleRegistrationComponent
          ),
      },
      {
        path: 'member/invoice',
        canActivate: [permissionGuard],
        data: { permission: 'registrations.create' },
        loadComponent: () =>
          import('./features/registration/vehicle-registration.component').then(
            (m) => m.VehicleRegistrationComponent
          ),
      },

      {
        path: 'subscriptions',
        canActivate: [permissionGuard],
        // Guard opens the page to renew expired passes; subscriptions Exit needs subscriptions.manage inside the page.
        data: { permission: 'subscriptions.view' },
        loadComponent: () =>
          import('./features/subscriptions/subscriptions-list.component').then(
            (m) => m.SubscriptionsListComponent
          ),
      },

      {
        path: 'super-admin/owner-management',
        canActivate: [permissionGuard],
        data: { permission: 'users.view', roles: ['super-admin'] },
        loadComponent: () =>
          import('./features/super-admin/owners-management/owners-management.component').then(
            (m) => m.OwnersManagementComponent
          ),
      },
      {
        path: 'super-admin/manager-management',
        canActivate: [permissionGuard],
        data: { permission: 'users.view', roles: ['super-admin'] },
        loadComponent: () =>
          import('./features/super-admin/manager-management/manager-management.component').then(
            (m) => m.ManagerManagementComponent
          ),
      },
      // Each role opens its own section: an owner opens /owner/manager-management, never /super-admin/manager-management.
      {
        path: 'owner/manager-management',
        canActivate: [permissionGuard],
        data: { permission: 'users.view', roles: ['owner'] },
        loadComponent: () =>
          import('./features/super-admin/manager-management/manager-management.component').then(
            (m) => m.ManagerManagementComponent
          ),
      },
      {
        path: 'super-admin/guard-management',
        canActivate: [permissionGuard],
        data: { permission: 'users.view', roles: ['super-admin'] },
        loadComponent: () =>
          import('./features/super-admin/security-management/security-management.component').then(
            (m) => m.SecurityManagementComponent
          ),
      },
      {
        path: 'owner/guard-management',
        canActivate: [permissionGuard],
        data: { permission: 'users.view', roles: ['owner'] },
        loadComponent: () =>
          import('./features/super-admin/security-management/security-management.component').then(
            (m) => m.SecurityManagementComponent
          ),
      },
      {
        path: 'manager/guard-management',
        canActivate: [permissionGuard],
        data: { permission: 'users.view', roles: ['manager'] },
        loadComponent: () =>
          import('./features/super-admin/security-management/security-management.component').then(
            (m) => m.SecurityManagementComponent
          ),
      },
      { path: 'super-admin/owners', redirectTo: 'super-admin/owner-management', pathMatch: 'full' },
      { path: 'super-admin/managers', redirectTo: 'super-admin/manager-management', pathMatch: 'full' },
      { path: 'owner/managers', redirectTo: 'owner/manager-management', pathMatch: 'full' },
      { path: 'super-admin/security', redirectTo: 'super-admin/guard-management', pathMatch: 'full' },
      { path: 'owner/security', redirectTo: 'owner/guard-management', pathMatch: 'full' },
      { path: 'manager/security', redirectTo: 'manager/guard-management', pathMatch: 'full' },
      {
        path: 'package',
        canActivate: [permissionGuard],
        data: { permission: 'packages.view' },
        loadComponent: () =>
          import('./features/packages/packages.component').then(
            (m) => m.PackagesComponent
          ),
      },
      {
        path: 'packages',
        redirectTo: 'package',
        pathMatch: 'full',
      },

      // Single entry-exit page for every role, served by one shared component.
      {
        path: 'entry-exit',
        canActivate: [permissionGuard],
        data: { permission: 'entry-exit.view' },
        loadComponent: () =>
          import('./features/entry-exit/entry-exit.component').then(
            (m) => m.EntryExitComponent
          ),
      },
      {
        path: 'parking-area',
        canActivate: [permissionGuard],
        data: { permission: 'parking.zones.view' },
        loadComponent: () =>
          import('./features/parking-area/parking-area.component').then(
            (m) => m.ParkingAreaComponent
          ),
      },
      {
        path: 'payments',
        canActivate: [permissionGuard],
        data: { permission: 'payments.view' },
        loadComponent: () =>
          import('./features/payment-history/payment-history.component').then(
            (m) => m.PaymentHistoryComponent
          ),
      },
      {
        path: 'records',
        canActivate: [permissionGuard],
        data: { permission: 'entry-exit.view' },
        loadComponent: () =>
          import('./features/records/records.component').then(
            (m) => m.RecordsComponent
          ),
      },
      {
        path: 'reports',
        canActivate: [permissionGuard],
        // Guard sees Reports & Refunds and may request a refund; approve stays super-admin + owner only.
        data: { permission: 'refunds.view' },
        loadComponent: () =>
          import('./features/reports-analytics/reports-analytics.component').then(
            (m) => m.ReportsAnalyticsComponent
          ),
      },
      {
        path: 'settings',
        canActivate: [permissionGuard],
        data: { permission: 'profile.view' },
        loadComponent: () =>
          import('./features/settings/settings.component').then(
            (m) => m.SettingsComponent
          ),
      },
    ],
  },

  {
    path: 'pass',
    loadComponent: () =>
      import('./features/pass-view/pass-view.component').then(
        (m) => m.PassViewComponent
      ),
  },

  {
    // Unknown URLs land on the dashboard; the auth guard sends logged-out users to login.
    path: '**',
    redirectTo: 'dashboard',
  },
];
