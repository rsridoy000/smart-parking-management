import { Component, computed, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzSelectModule } from 'ng-zorro-antd/select';
import { NzModalModule, NzModalService } from 'ng-zorro-antd/modal';
import { NzMessageService } from 'ng-zorro-antd/message';
import { PackagePricingService, VehiclePackage } from '../../core/services/package-pricing.service';
import { RoleService } from '../../core/services/role.service';
import { OwnerService } from '../../core/services/owner.service';

@Component({
  selector: 'app-packages',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    NzButtonModule,
    NzInputModule,
    NzSelectModule,
    NzModalModule,
  ],
  templateUrl: './packages.component.html',
  styleUrl: './packages.component.scss',
})
export class PackagesComponent {
  private pricingService = inject(PackagePricingService);
  private modal = inject(NzModalService);
  private message = inject(NzMessageService);
  private router = inject(Router);
  private roleService = inject(RoleService);
  private ownerService = inject(OwnerService);

  // Super-admin chooses the package scope: Global (every owner) or one named owner.
  isSuperAdmin = computed(() => this.roleService.currentRole() === 'super-admin');
  owners = this.ownerService.owners;
  ownersLoadFailed = this.ownerService.ownersLoadFailed;
  newPackageOwnerId = '';
  editPackageOwnerId = '';

  // Code-based: only roles holding packages.manage (super-admin, owner, manager) may create or edit; guard is view-only.
  canManagePackages = computed(() => {
    return this.roleService.hasPermission('packages.manage');
  });

  // Delete is assigned-only: the owner it belongs to, or that owner's manager; super-admin deletes any, global included.
  canDeletePackage(pkg: VehiclePackage): boolean {
    if (!this.canManagePackages()) return false;
    const user = this.roleService.currentUser();
    if (!user) return false;
    if (user.role === 'super-admin') return true;
    // Local default cards have no backend row, so removing one only changes this browser list.
    if (!/^[0-9a-f-]{36}$/i.test(pkg.id)) return true;
    const assignedOwnerId = user.role === 'owner' ? user.id : user.ownerId;
    return !!assignedOwnerId && pkg.ownerId === assignedOwnerId;
  }

  selectedVehicle = signal<string>('all');

  readonly allPackages = this.pricingService.packages;
  readonly packagesLoadFailed = this.pricingService.packagesLoadFailed;

  // Filter options come from the DB-synced packages list, so only vehicles with an active package appear.
  readonly vehicleList = computed(() => {
    const names = [...new Set(this.allPackages().map(p => p.name))];
    return [
      { label: 'All Vehicles', value: 'all' },
      ...names.map(name => ({ label: name, value: name })),
    ];
  });

  readonly filteredPackages = computed(() => {
    const list = this.allPackages();
    const sel = this.selectedVehicle();

    if (!sel || sel === 'all') {
      return list;
    }

    return list.filter(p => p.name.toLowerCase() === sel.toLowerCase());
  });

  isModalVisible = false;
  editingPackage: VehiclePackage | null = null;
  editDailyPrice: number | null = 0;
  editMonthlyPrice: number | null = 0;
  editDiscountPercent: number | null = 0;
  isNewPackageMode = false;
  newPackageName = '';
  newPackageCategory = 'Standard';

  onVehicleFilterChange(val: string): void {
    this.selectedVehicle.set(val);
  }

  // Discount is clamped to 0-100 so a stored value can never make the price negative.
  private clampedDiscount(percent?: number | null): number {
    return Math.min(100, Math.max(0, Number(percent) || 0));
  }

  getDiscountedMonthly(pkg: VehiclePackage): number {
    const discount = this.clampedDiscount(pkg.discountPercent);
    if (discount <= 0) return pkg.monthlyPrice;
    return Math.round(pkg.monthlyPrice * (1 - discount / 100));
  }

  getSaveAmount(pkg: VehiclePackage): number {
    const discount = this.clampedDiscount(pkg.discountPercent);
    if (discount <= 0) return 0;
    return Math.round(pkg.monthlyPrice * (discount / 100));
  }

  selectPlan(pkg: VehiclePackage): void {
    const vehicleParam = pkg.otherTypeDetail || pkg.name;
    this.router.navigate(['/registration'], {
      queryParams: {
        type: vehicleParam,
        pkg: 'Monthly'
      }
    });
  }

  openEditModal(pkg: VehiclePackage, event?: MouseEvent): void {
    if (event) event.stopPropagation();
    if (!this.canManagePackages()) {
      this.message.error('You do not have permission to edit packages.');
      return;
    }
    this.isNewPackageMode = false;
    if (this.isSuperAdmin()) this.ownerService.refreshFromBackend();
    this.editPackageOwnerId = pkg.ownerId || '';
    this.editingPackage = { ...pkg };
    this.editDailyPrice = pkg.dailyPrice;
    this.editMonthlyPrice = pkg.monthlyPrice;
    this.editDiscountPercent = pkg.discountPercent || 0;
    this.isModalVisible = true;
  }

  deletePackage(pkg: VehiclePackage, event?: MouseEvent): void {
    if (event) event.stopPropagation();
    if (!this.canDeletePackage(pkg)) {
      this.message.error('Only the assigned owner or their manager can delete this package.');
      return;
    }
    this.modal.confirm({
      nzTitle: `Are you sure you want to delete the "${pkg.name}" package?`,
      nzContent: 'The package will be deactivated and removed from this list.',
      nzOkText: 'Delete',
      nzOkDanger: true,
      nzCancelText: 'Cancel',
      nzOnOk: () => {
        this.pricingService.deletePackage(pkg.id).subscribe((res) => {
          if (res.ok) {
            this.message.success(`Package "${pkg.name}" deleted successfully!`);
            if (this.isModalVisible && this.editingPackage?.id === pkg.id) {
              this.closeModal();
            }
          } else {
            this.message.error(res.message || `Failed to delete package "${pkg.name}".`);
          }
        });
      }
    });
  }

  openNewPackageModal(): void {
    if (!this.canManagePackages()) {
      this.message.error('You do not have permission to create packages.');
      return;
    }
    this.isNewPackageMode = true;
    this.newPackageName = '';
    this.newPackageOwnerId = '';
    if (this.isSuperAdmin()) this.ownerService.refreshFromBackend();
    this.newPackageCategory = 'Commercial';
    this.editDailyPrice = 100;
    this.editMonthlyPrice = 3000;
    this.editDiscountPercent = 0;
    this.isModalVisible = true;
  }

  closeModal(): void {
    this.isModalVisible = false;
    this.editingPackage = null;
  }

  savePackage(): void {
    if (!this.canManagePackages()) {
      this.message.error('You do not have permission to create or modify packages.');
      return;
    }
    if (this.isNewPackageMode) {
      if (!this.newPackageName.trim()) {
        this.message.error('Please enter a vehicle name.');
        return;
      }
      // Blank price is not a free package: both prices must be entered (0 only when typed).
      if (
        this.editDailyPrice === null || this.editDailyPrice === undefined || (this.editDailyPrice as unknown) === '' ||
        this.editMonthlyPrice === null || this.editMonthlyPrice === undefined || (this.editMonthlyPrice as unknown) === ''
      ) {
        this.message.error('Enter the daily and monthly prices. Leaving them blank does not make a free package; enter 0 for a free package.');
        return;
      }
      if (Number(this.editDailyPrice) < 0 || Number(this.editMonthlyPrice) < 0) {
        this.message.error('Price cannot be negative.');
        return;
      }
      if (Number(this.editDiscountPercent) < 0 || Number(this.editDiscountPercent) > 100) {
        this.message.error('Discount must be between 0% and 100%.');
        return;
      }
      const id = this.newPackageName.trim().toLowerCase().replace(/\s+/g, '-');
      const newPkg: VehiclePackage = {
        id,
        ownerId: this.isSuperAdmin() && this.newPackageOwnerId ? this.newPackageOwnerId : undefined,
        name: this.newPackageName.trim(),
        displayName: this.newPackageName.trim(),
        vehicleType: 'Other',
        otherTypeDetail: this.newPackageName.trim(),
        icon: 'commute',
        iconBg: '#e0f2fe',
        iconColor: '#0284c7',
        category: this.newPackageCategory,
        slotPrefix: this.newPackageName.charAt(0).toUpperCase(),
        dailyPrice: Number(this.editDailyPrice),
        monthlyPrice: Number(this.editMonthlyPrice),
        discountPercent: Number(this.editDiscountPercent)
      };
      this.pricingService.addPackage(newPkg).subscribe((res) => {
        if (res.ok) {
          this.message.success(`Added new package for ${newPkg.name}!`);
          this.closeModal();
        } else {
          this.message.error(res.message || `Failed to add package for ${newPkg.name}. Please try again.`);
        }
      });
      return;
    }

    if (!this.editingPackage) return;

    if (
      (this.editDailyPrice !== null && this.editDailyPrice < 0) ||
      (this.editMonthlyPrice !== null && this.editMonthlyPrice < 0)
    ) {
      this.message.error('Price cannot be negative.');
      return;
    }
    if (
      this.editDiscountPercent !== null && (this.editDiscountPercent as unknown) !== '' &&
      (Number(this.editDiscountPercent) < 0 || Number(this.editDiscountPercent) > 100)
    ) {
      this.message.error('Discount must be between 0% and 100%.');
      return;
    }

    // A cleared price field keeps the saved price; only filled fields change anything.
    const keepIfBlank = (next: number | null, prev: number) =>
      next === null || next === undefined || (next as unknown) === '' ? prev : Number(next);
    const editing = this.editingPackage;
    // Scope change is super-admin only and sent only when it actually changed.
    const scopeChanged = this.isSuperAdmin() && (this.editPackageOwnerId || '') !== (editing.ownerId || '');
    this.pricingService.updatePackagePrice(
      editing.id,
      keepIfBlank(this.editDailyPrice, editing.dailyPrice),
      keepIfBlank(this.editMonthlyPrice, editing.monthlyPrice),
      keepIfBlank(this.editDiscountPercent, editing.discountPercent || 0),
      scopeChanged ? { ownerId: this.editPackageOwnerId || null } : undefined
    ).subscribe((res) => {
      if (res.ok) {
        this.message.success(`Rates updated for ${editing.name}!`);
        this.closeModal();
      } else {
        this.message.error(res.message || `Failed to update rates for ${editing.name}. Please try again.`);
      }
    });
  }
}
