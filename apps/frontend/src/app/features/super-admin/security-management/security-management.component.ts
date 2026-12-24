import { Component } from '@angular/core';
import { StaffManagementComponent } from '../staff-management/staff-management.component';
import { StaffManagementConfig } from '../staff-management/staff-management.config';

// Guard page: shared staff-management UI with guard labels and amber theme.
@Component({
  selector: 'app-security-management',
  standalone: true,
  imports: [StaffManagementComponent],
  template: '<app-staff-management class="staff-theme-guard" [config]="config" />',
})
export class SecurityManagementComponent {
  readonly config: StaffManagementConfig = {
    role: 'guard',
    singularLabel: 'Guard',
    icon: 'security',
    headingRole: 'manager',
    headingTitle: 'Gate Security & Guards',
    defaultTitle: 'Security & Guards Management',
    headingSubtitle: 'Manage security guards for entry gates and shift allocations.',
    defaultSubtitle: 'Super Admin and Property Owner overview of security personnel.',
    addButtonLabel: 'Add Security Guard',
    kpiTotalLabel: 'Total Guards',
    kpiTotalClass: 'text-amber',
    kpiActiveLabel: 'Active On Duty',
    kpiInactiveLabel: 'Inactive / Suspended',
    searchPlaceholder: 'Search guard by name, Gmail, username, phone, or gate...',
    profileColumnLabel: 'Guard Profile',
    staffCodePrefix: 'G-',
    emptyTitle: 'No guards found',
    emptyText: 'Register a new security guard using the button below.',
    emptyAddLabel: 'Add Guard',
    modalAddTitle: 'Add New Security Guard',
    modalEditTitle: 'Edit Security Guard',
    bannerTitle: 'Guard Credentials Setup',
    bannerText: 'Guards use their username/Gmail and password to log in for gate entry and exit verification.',
    namePlaceholder: 'e.g. Jamal Hossain',
    gmailPlaceholder: 'e.g. jamal.guard@gmail.com',
    usernamePlaceholder: 'e.g. jamal_guard',
    passwordPlaceholder: 'Enter guard password',
    phonePlaceholder: 'e.g. 01512345678',
    activeStatusLabel: 'Active (On Duty)',
    submitAddLabel: 'Save & Register Guard',
    submitEditLabel: 'Update Guard',
    statusToggledMessage: 'Security guard status toggled.',
    initialsFallback: 'GD',
    disableAutocomplete: true,
  };
}
