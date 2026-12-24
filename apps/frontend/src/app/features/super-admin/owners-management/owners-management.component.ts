import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { OwnerService, ParkingOwner, StaffMember } from '../../../core/services/owner.service';
import { RoleService } from '../../../core/services/role.service';

@Component({
  selector: 'app-owners-management',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './owners-management.component.html',
  styleUrl: './owners-management.component.scss',
})
export class OwnersManagementComponent implements OnInit {
  private ownerService = inject(OwnerService);
  private roleService = inject(RoleService);
  private fb = inject(FormBuilder);

  currentRole = this.roleService.currentRole;

  ngOnInit(): void {
    this.ownerService.refreshFromBackend();
  }

  searchQuery = signal<string>('');
  statusFilter = signal<string>('all');

  isFormModalOpen = signal<boolean>(false);
  isDetailModalOpen = signal<boolean>(false);
  isDeleteModalOpen = signal<boolean>(false);

  isEditing = signal<boolean>(false);
  selectedOwner = signal<ParkingOwner | null>(null);

  isAddingStaff = signal<boolean>(false);
  isEditingStaff = signal<boolean>(false);
  selectedStaff = signal<StaffMember | null>(null);
  staffDeleteTarget = signal<{ staff: StaffMember } | null>(null);
  isStaffDeleteOpen = signal<boolean>(false);

  // Only the new-password input is shown; a saved password is never displayed — the backend never returns one.
  showFormPassword = signal<boolean>(false);
  showStaffFormPassword = signal<boolean>(false);

  copiedGmail = signal<string | null>(null);

  toastMessage = signal<string | null>(null);
  ownerFormError = signal<string | null>(null);
  staffFormError = signal<string | null>(null);

  ownerForm: FormGroup = this.fb.group({
    fullName: ['', [Validators.required, Validators.minLength(3)]],
    gmail: ['', [Validators.required, Validators.email]],
    username: ['', [Validators.required, Validators.minLength(3)]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(/^01\d{9}$/)]],
    assignedBuilding: ['', [Validators.required]],
    status: ['active', [Validators.required]],
    notes: [''],
  });

  staffForm: FormGroup = this.fb.group({
    name: ['', [Validators.required, Validators.minLength(3)]],
    gmail: ['', [Validators.required, Validators.email]],
    username: ['', [Validators.required, Validators.minLength(3)]],
    password: ['', [Validators.required, Validators.minLength(8)]],
    phone: ['', [Validators.required, Validators.pattern(/^01\d{9}$/)]],
    status: ['active', [Validators.required]],
    role: ['manager', [Validators.required]],
  });

  // Edit mode: every field optional, format checks only apply to filled fields; create keeps required.
  private applyOwnerValidators(editing: boolean): void {
    const req = editing ? [] : [Validators.required];
    const set = (name: string, validators: unknown[]) => {
      const ctrl = this.ownerForm.get(name);
      ctrl?.setValidators(validators as never);
      ctrl?.updateValueAndValidity();
    };
    set('fullName', [...req, Validators.minLength(3)]);
    set('gmail', [...req, Validators.email]);
    set('username', [...req, Validators.minLength(3)]);
    set('password', [...req, Validators.minLength(8)]);
    set('phone', [...req, Validators.pattern(/^01\d{9}$/)]);
    set('assignedBuilding', [...req]);
    set('status', [...req]);
  }

  private applyStaffValidators(editing: boolean): void {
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
    set('role', [...req]);
  }

  allOwners = this.ownerService.owners;

  filteredOwners = computed(() => {
    const list = this.allOwners();
    const query = this.searchQuery().toLowerCase().trim();
    const status = this.statusFilter();

    return list.filter((owner) => {
      const matchesStatus = status === 'all' || owner.status === status;
      const matchesQuery =
        !query ||
        owner.fullName.toLowerCase().includes(query) ||
        owner.gmail.toLowerCase().includes(query) ||
        owner.username.toLowerCase().includes(query) ||
        owner.phone.includes(query) ||
        owner.assignedBuilding.toLowerCase().includes(query) ||
        owner.id.toLowerCase().includes(query);
      return matchesStatus && matchesQuery;
    });
  });

  totalOwnersCount = computed(() => this.allOwners().length);
  activeOwnersCount = computed(() => this.allOwners().filter((o) => o.status === 'active').length);
  inactiveOwnersCount = computed(() => this.allOwners().filter((o) => o.status === 'inactive').length);
  totalLocationsCount = computed(() => {
    const locations = new Set(this.allOwners().map((o) => o.assignedBuilding.trim()));
    return locations.size;
  });
  totalManagersCount = computed(() =>
    this.allOwners().reduce((sum, o) => sum + o.managers.length, 0)
  );
  totalGuardsCount = computed(() =>
    this.allOwners().reduce((sum, o) => sum + o.guards.length, 0)
  );

  onPhoneInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    let digits = input.value.replace(/\D/g, '');
    if (digits.length > 11) digits = digits.slice(0, 11);
    input.value = digits;
    this.ownerForm.get('phone')?.setValue(digits, { emitEvent: false });
  }

  onStaffPhoneInput(event: Event): void {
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
    this.ownerForm.get('username')?.setValue(lower, { emitEvent: false });
  }

  onStaffUsernameInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const lower = input.value.toLowerCase().replace(/\s+/g, '');
    input.value = lower;
    this.staffForm.get('username')?.setValue(lower, { emitEvent: false });
  }

  openAddModal(): void {
    this.ownerFormError.set(null);
    this.isEditing.set(false);
    this.selectedOwner.set(null);
    this.showFormPassword.set(false);
    this.applyOwnerValidators(false);
    this.ownerForm.reset({
      fullName: '',
      gmail: '',
      username: '',
      password: '',
      phone: '',
      assignedBuilding: '',
      status: 'active',
      notes: '',
    });
    this.isFormModalOpen.set(true);
  }

  openEditModal(owner: ParkingOwner): void {
    this.ownerFormError.set(null);
    this.isEditing.set(true);
    this.selectedOwner.set(owner);
    this.showFormPassword.set(false);
    this.applyOwnerValidators(true);
    this.ownerForm.patchValue({
      fullName: owner.fullName,
      gmail: owner.gmail,
      username: owner.username,
      password: '',
      phone: owner.phone,
      assignedBuilding: owner.assignedBuilding,
      status: owner.status,
      notes: owner.notes || '',
    });
    this.isFormModalOpen.set(true);
  }

  onSubmitForm(): void {
    if (this.ownerForm.invalid) {
      this.ownerForm.markAllAsTouched();
      return;
    }
    const val = this.ownerForm.value;
    const cleanUsername = (val.username || '').trim().toLowerCase();
    this.ownerFormError.set(null);
    const colors = ['#0891b2', '#10b981', '#8b5cf6', '#f59e0b', '#ef4444', '#3b82f6', '#ec4899', '#14b8a6'];

    if (this.isEditing()) {
      const owner = this.selectedOwner()!;
      const cleanPwd = (val.password || '').trim();
      // Only filled and changed fields are sent; blank or untouched fields keep their saved value.
      const changes: Record<string, string> = {};
      const addIfChanged = (key: string, next: string, prev: string) => {
        const clean = (next || '').trim();
        if (clean && clean !== (prev || '').trim()) changes[key] = clean;
      };
      addIfChanged('fullName', val.fullName, owner.fullName);
      addIfChanged('gmail', (val.gmail || '').trim().toLowerCase(), owner.gmail);
      addIfChanged('username', cleanUsername, owner.username);
      addIfChanged('phone', val.phone, owner.phone);
      addIfChanged('assignedBuilding', val.assignedBuilding, owner.assignedBuilding);
      addIfChanged('status', val.status, owner.status);
      addIfChanged('notes', val.notes, owner.notes || '');
      if (cleanPwd) changes['password'] = cleanPwd;
      this.ownerService
        .updateOwner(owner.id, changes)
        .subscribe((res) => {
          if (res.ok) {
            this.showToast(`Owner "${changes['fullName'] || owner.fullName}" updated.`);
            this.closeFormModal();
          } else {
            this.ownerFormError.set(res.message || 'Failed to update owner.');
          }
        });
    } else {
      this.ownerService
        .addOwner({
          fullName: val.fullName,
          gmail: val.gmail,
          username: cleanUsername,
          password: val.password,
          phone: val.phone,
          assignedBuilding: val.assignedBuilding,
          status: val.status,
          notes: val.notes,
          avatarColor: colors[Math.floor(Math.random() * colors.length)],
        })
        .subscribe((res) => {
          if (res.ok) {
            this.showToast(`Owner "${val.fullName}" registered successfully!`);
            this.closeFormModal();
          } else {
            this.ownerFormError.set(res.message || 'Duplicate username or email!');
          }
        });
    }
  }

  closeFormModal(): void {
    this.isFormModalOpen.set(false);
    this.selectedOwner.set(null);
  }

  openDetailModal(owner: ParkingOwner): void {
    this.selectedOwner.set(owner);
    this.isDetailModalOpen.set(true);
    this.isAddingStaff.set(false);
    this.isEditingStaff.set(false);
    this.selectedStaff.set(null);
    this.staffForm.reset({ name: '', username: '', password: '', phone: '', role: 'manager' });
  }

  closeDetailModal(): void {
    this.isDetailModalOpen.set(false);
    this.isAddingStaff.set(false);
    this.isEditingStaff.set(false);
    this.selectedStaff.set(null);
  }

  refreshSelectedOwner(): void {
    const id = this.selectedOwner()?.id;
    if (id) {
      const fresh = this.allOwners().find((o) => o.id === id) || null;
      this.selectedOwner.set(fresh);
    }
  }

  openAddStaff(role: 'manager' | 'guard'): void {
    this.isAddingStaff.set(true);
    this.isEditingStaff.set(false);
    this.selectedStaff.set(null);
    this.showStaffFormPassword.set(false);
    this.applyStaffValidators(false);
    this.staffForm.reset({ name: '', gmail: '', username: '', password: '', phone: '', status: 'active', role });
  }

  openEditStaff(staff: StaffMember): void {
    this.isEditingStaff.set(true);
    this.isAddingStaff.set(true);
    this.selectedStaff.set(staff);
    this.showStaffFormPassword.set(false);
    this.applyStaffValidators(true);
    this.staffForm.patchValue({
      name: staff.name,
      gmail: staff.gmail,
      username: staff.username,
      password: '',
      phone: staff.phone,
      status: staff.status || 'active',
      role: staff.role,
    });
  }

  cancelStaffForm(): void {
    this.isAddingStaff.set(false);
    this.isEditingStaff.set(false);
    this.selectedStaff.set(null);
    this.staffForm.reset({ name: '', gmail: '', username: '', password: '', phone: '', status: 'active', role: 'manager' });
  }

  onSubmitStaff(): void {
    if (this.staffForm.invalid) {
      this.staffForm.markAllAsTouched();
      return;
    }
    const val = this.staffForm.value;
    const owner = this.selectedOwner();
    if (!owner) return;
    const cleanUsername = (val.username || '').trim().toLowerCase();
    this.staffFormError.set(null);

    if (this.isEditingStaff() && this.selectedStaff()) {
      const staff = this.selectedStaff()!;
      const cleanPwd = (val.password || '').trim();
      // Only filled and changed fields are sent; blank or untouched fields keep their saved value.
      const changes: Record<string, string> = {};
      const addIfChanged = (key: string, next: string, prev: string) => {
        const clean = (next || '').trim();
        if (clean && clean !== (prev || '').trim()) changes[key] = clean;
      };
      addIfChanged('name', val.name, staff.name);
      addIfChanged('gmail', (val.gmail || '').trim().toLowerCase(), staff.gmail);
      addIfChanged('username', cleanUsername, staff.username);
      addIfChanged('phone', val.phone, staff.phone);
      addIfChanged('status', val.status, staff.status || 'active');
      addIfChanged('role', val.role, staff.role);
      if (cleanPwd) changes['password'] = cleanPwd;
      this.ownerService
        .updateStaff(owner.id, staff.id, changes)
        .subscribe((res) => {
          if (res.ok) {
            const role = changes['role'] || staff.role;
            this.showToast(`${role === 'manager' ? 'Manager' : 'Guard'} "${changes['name'] || staff.name}" updated.`);
            this.cancelStaffForm();
            this.refreshSelectedOwner();
          } else {
            this.staffFormError.set(res.message || 'Failed to update staff.');
          }
        });
    } else {
      this.ownerService
        .addStaff(owner.id, {
          name: val.name,
          gmail: val.gmail,
          username: cleanUsername,
          password: val.password,
          phone: val.phone,
          role: val.role,
          status: val.status,
        })
        .subscribe((res) => {
          if (res.ok) {
            this.showToast(`${val.role === 'manager' ? 'Manager' : 'Guard'} "${val.name}" added successfully.`);
            this.cancelStaffForm();
            this.refreshSelectedOwner();
          } else {
            this.staffFormError.set(res.message || 'Duplicate username or email!');
          }
        });
    }
  }

  openStaffDelete(staff: StaffMember): void {
    this.staffDeleteTarget.set({ staff });
    this.isStaffDeleteOpen.set(true);
  }

  confirmStaffDelete(): void {
    const target = this.staffDeleteTarget();
    const owner = this.selectedOwner();
    if (target && owner) {
      this.ownerService.deleteStaff(owner.id, target.staff.id).subscribe((res) => {
        if (res.ok) {
          this.showToast(`"${target.staff.name}" removed.`);
          this.refreshSelectedOwner();
        } else {
          this.showToast(res.message || `Failed to remove "${target.staff.name}".`);
        }
      });
    }
    this.isStaffDeleteOpen.set(false);
    this.staffDeleteTarget.set(null);
  }

  cancelStaffDelete(): void {
    this.isStaffDeleteOpen.set(false);
    this.staffDeleteTarget.set(null);
  }


  copyGmail(gmail: string, event?: Event): void {
    if (event) event.stopPropagation();
    if (navigator.clipboard) {
      navigator.clipboard.writeText(gmail);
    } else {
      this.fallbackCopy(gmail);
    }
    this.copiedGmail.set(gmail);
    this.showToast(`Gmail "${gmail}" copied!`);
    setTimeout(() => this.copiedGmail.set(null), 2500);
  }

  copyText(text: string, label: string): void {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
    } else {
      this.fallbackCopy(text);
    }
    this.showToast(`${label} copied to clipboard!`);
  }


  copyCredentials(owner: ParkingOwner): void {
    const portalUrl =
      typeof window !== 'undefined'
        ? `${window.location.origin}/dashboard`
        : 'http://localhost:4200/dashboard';
    const text = `Smart Parking Management - Owner Access Pass\n---------------------------------------\nSerial: #${owner.serialNo} (ID: ${owner.id})\nOwner Name: ${owner.fullName}\nUsername: ${owner.username}\nGmail: ${owner.gmail}\nPassword: (set at creation — not stored, ask Super Admin for a reset)\nPhone: ${owner.phone}\nBuilding / Branch: ${owner.assignedBuilding}\nStatus: ${owner.status.toUpperCase()}\nJoined: ${owner.createdAt}\nPortal: ${portalUrl}\n---------------------------------------`;
    this.copyText(text, 'Owner credentials');
  }

  private fallbackCopy(text: string): void {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }

  toggleStatus(owner: ParkingOwner): void {
    const newStatus = owner.status === 'active' ? 'Inactive' : 'Active';
    this.ownerService.toggleStatus(owner.id).subscribe((res) => {
      if (res.ok) {
        this.showToast(`Owner status changed to ${newStatus}`);
      } else {
        this.showToast(res.message || 'Failed to change owner status.');
      }
    });
  }

  openDeleteModal(owner: ParkingOwner): void {
    this.selectedOwner.set(owner);
    this.isDeleteModalOpen.set(true);
  }

  closeDeleteModal(): void {
    this.isDeleteModalOpen.set(false);
  }

  confirmDelete(): void {
    const owner = this.selectedOwner();
    if (owner) {
      this.ownerService.deleteOwner(owner.id).subscribe((res) => {
        if (res.ok) {
          this.showToast(`Owner "${owner.fullName}" removed.`);
        } else {
          this.showToast(res.message || `Failed to remove owner "${owner.fullName}".`);
        }
      });
    }
    this.closeDeleteModal();
  }

  getInitials(name: string): string {
    if (!name) return 'OW';
    const parts = name.trim().split(' ').filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  showToast(msg: string): void {
    this.toastMessage.set(msg);
    setTimeout(() => this.toastMessage.set(null), 3200);
  }
}
