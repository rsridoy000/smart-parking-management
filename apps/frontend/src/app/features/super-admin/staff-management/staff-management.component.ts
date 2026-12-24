import { Component, OnInit, computed, inject, input, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { OwnerService, ParkingOwner, StaffMember } from '../../../core/services/owner.service';
import { RoleService } from '../../../core/services/role.service';
import { StaffManagementConfig } from './staff-management.config';

// Shared staff page: manager-management and security-management only pass a config in.
@Component({
  selector: 'app-staff-management',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './staff-management.component.html',
  styleUrl: './staff-management.component.scss',
})
export class StaffManagementComponent implements OnInit {
  // Labels, role and heading text for this staff type, supplied by the wrapper page.
  config = input.required<StaffManagementConfig>();

  private ownerService = inject(OwnerService);
  private roleService = inject(RoleService);
  private fb = inject(FormBuilder);

  ngOnInit(): void {
    this.ownerService.refreshFromBackend();
  }

  currentUser = this.roleService.currentUser;
  currentRole = this.roleService.currentRole;

  allOwners = this.ownerService.owners;

  searchQuery = signal<string>('');
  statusFilter = signal<string>('all');

  isModalOpen = signal<boolean>(false);
  isEditing = signal<boolean>(false);
  selectedMember = signal<StaffMember | null>(null);
  selectedOwnerId = signal<string>('');
  // View box is read-only with the owner on top; the edit icon opens the edit modal.
  isViewOpen = signal<boolean>(false);
  viewTarget = signal<{ member: StaffMember; owner: ParkingOwner } | null>(null);
  deleteTarget = signal<{ member: StaffMember; ownerId: string } | null>(null);
  isDeleteOpen = signal<boolean>(false);

  showPassword = signal<boolean>(false);
  copiedGmail = signal<string | null>(null);
  toastMessage = signal<string | null>(null);
  formError = signal<string | null>(null);

  staffForm: FormGroup = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(3)]],
    gmail: ['', [Validators.required, Validators.email]],
    username: ['', [Validators.required, Validators.minLength(3)]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(/^01\d{9}$/)]],
    status: ['active', [Validators.required]],
    ownerId: ['', [Validators.required]],
  });

  // Edit mode: every field optional, format checks only apply to filled fields; create keeps required.
  private applyValidators(editing: boolean): void {
    const req = editing ? [] : [Validators.required];
    const set = (name: string, validators: unknown[]) => {
      const ctrl = this.staffForm.get(name);
      ctrl?.setValidators(validators as never);
      ctrl?.updateValueAndValidity();
    };
    set('name', [...req, Validators.minLength(3)]);
    set('gmail', [...req, Validators.email]);
    set('username', [...req, Validators.minLength(3)]);
    set('password', [...req, Validators.minLength(8)]);
    set('phone', [...req, Validators.pattern(/^01\d{9}$/)]);
    set('status', [...req]);
    set('ownerId', [...req]);
  }

  // Page heading switches for one role only (owner on managers, manager on guards).
  pageTitle = computed(() =>
    this.currentRole() === this.config().headingRole ? this.config().headingTitle : this.config().defaultTitle
  );

  pageSubtitle = computed(() => {
    if (this.currentRole() !== this.config().headingRole) return this.config().defaultSubtitle;
    return this.config().headingSubtitle.replace(
      '{building}',
      this.currentUser()?.assignedBuilding || 'your property'
    );
  });

  // Owner record matched to the logged-in owner account, if there is one.
  private matchedOwnerAccount(): ParkingOwner | null {
    const user = this.currentUser();
    if (!user || user.role !== 'owner') return null;
    return this.allOwners().find((o) => o.id === user.id || o.username === user.username) || null;
  }

  // Owner record for a manager account, matched by building or ownerId.
  private matchedManagerOwner(): ParkingOwner | null {
    const user = this.currentUser();
    if (!user || user.role !== 'manager') return null;
    return (
      this.allOwners().find(
        (o) => o.assignedBuilding === user.assignedBuilding || o.id === user.ownerId
      ) || null
    );
  }

  // Owners whose staff this page lists: own owner for owner/manager, everyone for super-admin.
  private sourceOwners(): ParkingOwner[] {
    const owners = this.allOwners();
    const user = this.currentUser();
    if (user?.role === 'owner') {
      const match = this.matchedOwnerAccount();
      return match ? [match] : owners;
    }
    // Only the guard page scopes a manager to his own owner's guards.
    if (this.config().role === 'guard' && user?.role === 'manager') {
      const match = this.matchedManagerOwner();
      return match ? [match] : owners;
    }
    return owners;
  }

  // Unfiltered scoped staff with a stable serial; KPI/pill counts and serials never move with search/filter.
  allStaff = computed(() => {
    // Guard page shows nothing until a user is loaded; manager page lists everyone.
    if (this.config().role === 'guard' && !this.currentUser()) return [];

    const list: { member: StaffMember; owner: ParkingOwner; serial: number }[] = [];
    for (const owner of this.sourceOwners()) {
      const members = this.config().role === 'manager' ? owner.managers : owner.guards;
      for (const member of members) {
        list.push({ member, owner, serial: list.length + 1 });
      }
    }
    return list;
  });

  staffList = computed(() => {
    const query = this.searchQuery().toLowerCase().trim();
    const status = this.statusFilter();

    return this.allStaff().filter((item) => {
      const matchesStatus = status === 'all' || item.member.status === status;
      const matchesQuery =
        !query ||
        item.member.name.toLowerCase().includes(query) ||
        item.member.gmail.toLowerCase().includes(query) ||
        item.member.username.toLowerCase().includes(query) ||
        item.member.phone.includes(query) ||
        item.owner.assignedBuilding.toLowerCase().includes(query) ||
        item.owner.fullName.toLowerCase().includes(query);

      return matchesStatus && matchesQuery;
    });
  });

  totalStaff = computed(() => this.allStaff().length);
  activeStaff = computed(() => this.allStaff().filter((s) => s.member.status === 'active').length);
  inactiveStaff = computed(() => this.allStaff().filter((s) => s.member.status === 'inactive').length);

  onPhoneInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    let digits = input.value.replace(/\D/g, '');
    if (digits.length > 11) digits = digits.slice(0, 11);
    input.value = digits;
    this.staffForm.get('phone')?.setValue(digits, { emitEvent: false });
  }

  onUsernameInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const lower = input.value.toLowerCase().replace(/\s+/g, '');
    input.value = lower;
    this.staffForm.get('username')?.setValue(lower, { emitEvent: false });
  }

  openAddModal(): void {
    this.formError.set(null);
    this.isEditing.set(false);
    this.selectedMember.set(null);
    this.showPassword.set(false);
    this.applyValidators(false);

    // Default owner is the logged-in user's own owner, else the first owner.
    const defaultOwnerId =
      this.matchedOwnerAccount()?.id ||
      (this.config().role === 'guard' ? this.matchedManagerOwner()?.id : '') ||
      (this.allOwners()[0]?.id ?? '');
    this.staffForm.reset({
      name: '',
      gmail: '',
      username: '',
      password: '',
      phone: '',
      status: 'active',
      ownerId: defaultOwnerId,
    });
    this.isModalOpen.set(true);
  }

  openEditModal(item: { member: StaffMember; owner: ParkingOwner }): void {
    this.formError.set(null);
    this.isEditing.set(true);
    this.selectedMember.set(item.member);
    this.selectedOwnerId.set(item.owner.id);
    this.showPassword.set(false);
    this.applyValidators(true);

    this.staffForm.patchValue({
      name: item.member.name,
      gmail: item.member.gmail,
      username: item.member.username,
      password: '',
      phone: item.member.phone,
      status: item.member.status || 'active',
      ownerId: item.owner.id,
    });
    this.isModalOpen.set(true);
  }

  openViewModal(item: { member: StaffMember; owner: ParkingOwner }): void {
    this.viewTarget.set(item);
    this.isViewOpen.set(true);
  }

  closeViewModal(): void {
    this.isViewOpen.set(false);
    this.viewTarget.set(null);
  }

  openEditFromView(): void {
    const target = this.viewTarget();
    if (!target) return;
    this.closeViewModal();
    this.openEditModal(target);
  }

  closeModal(): void {
    this.isModalOpen.set(false);
    this.selectedMember.set(null);
  }

  // Fallback owner when the form has none; manager and guard pages resolve it slightly differently.
  private fallbackOwnerId(): string {
    const user = this.currentUser();
    if (this.config().role === 'manager') {
      return (
        this.matchedOwnerAccount()?.id ||
        (this.currentRole() === 'owner' ? user?.id : '') ||
        this.allOwners()[0]?.id ||
        ''
      );
    }
    return (user?.role === 'owner' ? user?.id : user?.ownerId) || this.allOwners()[0]?.id || '';
  }

  onSubmit(): void {
    const ownerCtrl = this.staffForm.get('ownerId');
    if (!ownerCtrl?.value) {
      // Edit with a blank owner field stays under the original owner, never a fallback owner.
      const fallbackOwnerId =
        this.isEditing() && this.selectedOwnerId() ? this.selectedOwnerId() : this.fallbackOwnerId();
      if (fallbackOwnerId) {
        ownerCtrl?.setValue(fallbackOwnerId);
      }
    }

    if (this.staffForm.invalid) {
      this.staffForm.markAllAsTouched();
      this.showToast(
        this.isEditing()
          ? 'Please fix the filled fields (valid Email, Username, Password min 8, 11-digit Phone).'
          : 'Please fill all required fields correctly (Name, Email, Username, Password, 11-digit Phone).'
      );
      return;
    }
    const val = this.staffForm.value;
    const cleanUsername = (val.username || '').trim().toLowerCase();
    this.formError.set(null);

    if (this.isEditing() && this.selectedMember()) {
      const member = this.selectedMember()!;
      const cleanPwd = (val.password || '').trim();
      // Only filled and changed fields are sent; blank or untouched fields keep their saved value.
      const changes: Record<string, string> = {};
      const addIfChanged = (key: string, next: string, prev: string) => {
        const clean = (next || '').trim();
        if (clean && clean !== (prev || '').trim()) changes[key] = clean;
      };
      addIfChanged('name', val.name, member.name);
      addIfChanged('gmail', (val.gmail || '').trim().toLowerCase(), member.gmail);
      addIfChanged('username', cleanUsername, member.username);
      addIfChanged('phone', val.phone, member.phone);
      addIfChanged('status', val.status, member.status || 'active');
      if (cleanPwd) changes['password'] = cleanPwd;
      // URL keeps the current owner; a changed dropdown travels as the transfer target.
      if (val.ownerId && val.ownerId !== this.selectedOwnerId()) {
        changes['ownerId'] = val.ownerId;
      }
      this.ownerService
        .updateStaff(this.selectedOwnerId(), member.id, changes)
        .subscribe((res) => {
          if (res.ok) {
            this.showToast(`${this.config().singularLabel} "${changes['name'] || member.name}" updated successfully.`);
            this.closeModal();
          } else {
            this.formError.set(res.message || `Failed to update ${this.config().singularLabel.toLowerCase()}.`);
          }
        });
    } else {
      this.ownerService
        .addStaff(val.ownerId, {
          name: val.name,
          gmail: val.gmail,
          username: cleanUsername,
          password: val.password,
          phone: val.phone,
          role: this.config().role,
          status: val.status,
        })
        .subscribe((res) => {
          if (res.ok) {
            this.showToast(`${this.config().singularLabel} "${val.name}" registered successfully.`);
            this.closeModal();
          } else {
            this.formError.set(res.message || 'Duplicate username or email!');
          }
        });
    }
  }

  toggleStaffStatus(ownerId: string, memberId: string): void {
    this.ownerService.toggleStaffStatus(ownerId, memberId).subscribe((res) => {
      if (res.ok) {
        this.showToast(this.config().statusToggledMessage);
      } else {
        this.showToast(res.message || 'Failed to change status.');
      }
    });
  }

  openDeleteModal(member: StaffMember, ownerId: string): void {
    this.deleteTarget.set({ member, ownerId });
    this.isDeleteOpen.set(true);
  }

  confirmDelete(): void {
    const target = this.deleteTarget();
    if (target) {
      this.ownerService.deleteStaff(target.ownerId, target.member.id).subscribe((res) => {
        if (res.ok) {
          this.showToast(`${this.config().singularLabel} "${target.member.name}" removed.`);
        } else {
          this.showToast(res.message || `Failed to remove ${this.config().singularLabel.toLowerCase()} "${target.member.name}".`);
        }
      });
    }
    this.isDeleteOpen.set(false);
    this.deleteTarget.set(null);
  }

  cancelDelete(): void {
    this.isDeleteOpen.set(false);
    this.deleteTarget.set(null);
  }

  copyGmail(gmail: string, event?: Event): void {
    if (event) event.stopPropagation();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(gmail);
    }
    this.copiedGmail.set(gmail);
    this.showToast(`Gmail "${gmail}" copied!`);
    setTimeout(() => this.copiedGmail.set(null), 2500);
  }

  copyText(text: string, label: string): void {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
    }
    this.showToast(`${label} copied to clipboard!`);
  }

  getInitials(name: string): string {
    if (!name) return this.config().initialsFallback;
    const parts = name.trim().split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  showToast(msg: string): void {
    this.toastMessage.set(msg);
    setTimeout(() => this.toastMessage.set(null), 3000);
  }
}
