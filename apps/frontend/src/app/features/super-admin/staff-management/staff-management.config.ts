// Everything that differs between the manager page and the guard page lives in this config.
export interface StaffManagementConfig {
  // Staff role being managed; also picks managers vs guards from each owner.
  role: 'manager' | 'guard';
  // Singular display name, e.g. "Manager" or "Guard".
  singularLabel: string;
  icon: string;
  // Role that sees the special page heading instead of the default heading.
  headingRole: 'owner' | 'manager';
  headingTitle: string;
  defaultTitle: string;
  // Special subtitle; "{building}" is replaced with the user's assigned building.
  headingSubtitle: string;
  defaultSubtitle: string;
  addButtonLabel: string;
  kpiTotalLabel: string;
  kpiTotalClass: string;
  kpiActiveLabel: string;
  kpiInactiveLabel: string;
  searchPlaceholder: string;
  profileColumnLabel: string;
  // Fallback staff-code prefix when a member has no staffCode, e.g. "M-" or "G-".
  staffCodePrefix: string;
  emptyTitle: string;
  emptyText: string;
  emptyAddLabel: string;
  modalAddTitle: string;
  modalEditTitle: string;
  bannerTitle: string;
  bannerText: string;
  namePlaceholder: string;
  gmailPlaceholder: string;
  usernamePlaceholder: string;
  passwordPlaceholder: string;
  phonePlaceholder: string;
  activeStatusLabel: string;
  submitAddLabel: string;
  submitEditLabel: string;
  statusToggledMessage: string;
  // Avatar fallback initials when a member has no name.
  initialsFallback: string;
  // Guard form turns browser autocomplete off; manager form leaves it untouched.
  disableAutocomplete: boolean;
}
