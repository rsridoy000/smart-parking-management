import { Component } from '@angular/core';
import { StaffManagementComponent } from '../staff-management/staff-management.component';
import { StaffManagementConfig } from '../staff-management/staff-management.config';

// Manager page: shared staff-management UI with manager labels and cyan theme.
@Component({
  selector: 'app-manager-management',
  standalone: true,
  imports: [StaffManagementComponent],
  template: '<app-staff-management class="staff-theme-manager" [config]="config" />',
})
export class ManagerManagementComponent {
  readonly config: StaffManagementConfig = {
    role: 'manager',
    singularLabel: 'Manager',
    icon: 'manage_accounts',
    headingRole: 'owner',
    headingTitle: 'My Property Managers',
    defaultTitle: 'Manager Management',
    headingSubtitle: 'Add and oversee operational managers for {building}',
    defaultSubtitle: 'Super Admin workspace to monitor managers across all parking locations.',
    addButtonLabel: 'Add New Manager',
    kpiTotalLabel: 'Total Managers',
    kpiTotalClass: 'text-cyan',
    kpiActiveLabel: 'Active Accounts',
    kpiInactiveLabel: 'Inactive / Paused',
    searchPlaceholder: 'Search manager by name, Gmail, username, phone, or location...',
    profileColumnLabel: 'Manager Profile',
    staffCodePrefix: 'M-',
    emptyTitle: 'No managers found',
    emptyText: 'Add a new operational manager using the button below.',
    emptyAddLabel: 'Add Manager',
    modalAddTitle: 'Add New Operational Manager',
    modalEditTitle: 'Edit Manager Details',
    bannerTitle: 'Manager Access Credentials',
    bannerText: 'Managers use their username/Gmail and password to log in and oversee parking operations.',
    namePlaceholder: 'e.g. Rafiqul Islam',
    gmailPlaceholder: 'e.g. rafiqul.manager@gmail.com',
    usernamePlaceholder: 'e.g. rafiq_mgr',
    passwordPlaceholder: 'Enter login password',
    phonePlaceholder: 'e.g. 01811223344',
    activeStatusLabel: 'Active (Access Granted)',
    submitAddLabel: 'Save & Register Manager',
    submitEditLabel: 'Update Manager',
    statusToggledMessage: 'Manager status toggled.',
    initialsFallback: 'MG',
    disableAutocomplete: false,
  };
}
