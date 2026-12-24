import { Component, effect, inject, OnInit } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { Router, ActivatedRoute } from '@angular/router';
import { NzButtonModule } from 'ng-zorro-antd/button';
import { NzInputModule } from 'ng-zorro-antd/input';
import { NzSelectModule } from 'ng-zorro-antd/select';
import { NzDatePickerModule } from 'ng-zorro-antd/date-picker';
import { NzTagModule } from 'ng-zorro-antd/tag';
import { NzMessageService } from 'ng-zorro-antd/message';
import { RegistrationService } from '../../core/services/registration.service';
import { PackagePricingService } from '../../core/services/package-pricing.service';
import { RoleService } from '../../core/services/role.service';
import { ParkingSlotService } from '../../core/services/parking-slot.service';
import { OwnerService, ParkingOwner } from '../../core/services/owner.service';
import { showErrorToastOnce } from '../../core/services/session-state.util';
import { VehicleRegistration, VehicleType, OtherVehicleType, PackageType, PaymentMethod, paymentMethodLabel } from '../../shared/models/registration.model';
import { SMART_PARKING_LOGO } from '../../shared/constants/logo.constant';
import { jsPDF } from 'jspdf';
import {
  exportTicketElementAsPdf,
  printTicketElement,
} from '../../shared/utils/invoice-pdf.util';

@Component({
  selector: 'app-vehicle-registration',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    NzButtonModule,
    NzInputModule,
    NzSelectModule,
    NzDatePickerModule,
    NzTagModule
  ],
  templateUrl: './vehicle-registration.component.html',
  styleUrl: './vehicle-registration.component.scss'
})
export class VehicleRegistrationComponent implements OnInit {
  readonly paymentMethodLabel = paymentMethodLabel;
  private fb = inject(FormBuilder);
  private regService = inject(RegistrationService);
  private message = inject(NzMessageService);
  private router = inject(Router);
  private pricingService = inject(PackagePricingService);
  private route = inject(ActivatedRoute);
  private roleService = inject(RoleService);
  // Invoice Entry By shows the saved profile photo from the database user.
  currentUser = this.roleService.currentUser;
  // Renew needs subscriptions.renew, which every role holds, guard included.
  private canRenewSubscription(): boolean {
    return this.roleService.hasPermission('subscriptions.renew');
  }
  private slotService = inject(ParkingSlotService);
  private ownerService = inject(OwnerService);
  private location = inject(Location);

  // Super-admin has no own owner, so the form must name the owner a new registration belongs to.
  get isSuperAdmin(): boolean {
    return this.roleService.currentUser()?.role === 'super-admin';
  }

  // Active owners are selectable; if none is active, every owner stays selectable so create is never dead-ended.
  get ownerOptions(): ParkingOwner[] {
    const owners = this.ownerService.owners();
    const active = owners.filter((o) => o.status === 'active');
    return active.length > 0 ? active : owners;
  }

  get ownerLoadFailed(): boolean {
    return this.ownerService.ownersLoadFailed();
  }

  get selectedOwner(): ParkingOwner | undefined {
    const ownerId = this.regForm.get('ownerId')?.value;
    return this.ownerOptions.find((o) => o.id === ownerId);
  }

  // The interceptor and this page report the same failure, so every error toast goes through the shared dedupe.
  private showErrorOnce(text: string, status = 0): void {
    showErrorToastOnce(this.message, text, status);
  }

  constructor() {
    // One owner means no real choice: preselect it as soon as the owner list loads.
    effect(() => {
      const options = this.ownerOptions;
      const control = this.regForm.get('ownerId');
      if (!control || !this.isSuperAdmin) return;
      if (control.value && options.length > 0 && !options.some((o) => o.id === control.value)) {
        control.setValue('');
      }
      if (!control.value && options.length === 1) {
        control.setValue(options[0].id);
      }
    });
  }

  private syncStepUrl(step: number): void {
    const stepRoutes = [
      '/registration',
      '/registration/package',
      '/registration/summary',
      '/registration/payment',
      '/member/invoice',
    ];
    this.location.replaceState(stepRoutes[step] || '/registration');
  }

  currentStep = 0;
  isSubmitting = false;
  completedRecord: VehicleRegistration | null = null;
  isRenewingExisting = false;
  renewRecordId: string | null = null;
  // Full expired record from the subscriptions page, so renew keeps its token even beyond the loaded first 100.
  renewRecord: VehicleRegistration | null = null;
  targetParkingZone: string | null = null;
  selectedSlotParam: string | null = null;

  vehicleTypes: VehicleType[] = ['Car', 'Bike', 'Bus', 'Cycle', 'Other'];
  // Custom packages appear here too, so a new vehicle type can actually be registered.
  get otherVehicleTypes(): string[] {
    const defaults = ['Truck', 'Pickup', 'Microbus', 'CNG', 'Ambulance', 'Van'];
    const fromPackages = this.pricingService.packages()
      .map((p) => p.otherTypeDetail || (defaults.includes(p.name) ? p.name : ''))
      .filter((name) => !!name && !['Car', 'Bike', 'Bus', 'Cycle'].includes(name));
    return [...new Set([...defaults, ...fromPackages])];
  }
  paymentMethods: PaymentMethod[] = ['Cash', 'bKash', 'Nagad', 'Rocket'];
  readonly onlinePaymentNumber = '01787026652';
  readonly brandLogo = SMART_PARKING_LOGO;
  readonly logoUrl = SMART_PARKING_LOGO;

  get pricing(): Record<PackageType, Record<string, number>> {
    return this.pricingService.getPricingMap();
  }

  regForm: FormGroup = this.fb.group({
    // Only super-admin picks this; owner/manager/guard registrations take their own owner on the backend.
    ownerId: [''],
    customerName: ['', [Validators.required, Validators.minLength(3)]],
    mobileNumber: ['', [Validators.required, Validators.pattern(/^01\d{9}$/)]],
    vehicleNumber: ['', [Validators.required]],
    vehicleModel: [''],
    vehicleType: ['Car' as VehicleType, [Validators.required]],
    otherTypeDetail: ['Truck'],

    packageType: ['Daily' as PackageType, [Validators.required]],
    durationMonths: [1],
    startDate: [new Date()],
    endDate: [''],

    paymentMethod: ['Cash' as PaymentMethod, [Validators.required]],
    transactionId: ['']
  });

  // Transaction IDs are stored uppercase, matching the payment SMS format.
  onTransactionIdInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    const upper = input.value.toUpperCase();
    if (input.value !== upper) {
      input.value = upper;
    }
    this.regForm.get('transactionId')?.setValue(upper, { emitEvent: false });
  }

  ngOnInit(): void {
    void this.regService.refreshFromBackend();
    this.updateEndDate();
    // Fresh owner list for the super-admin select; a single owner is preselected by the effect above.
    if (this.isSuperAdmin) {
      this.ownerService.refreshFromBackend();
    }

    this.regForm.get('startDate')?.valueChanges.subscribe(() => this.updateEndDate());
    this.regForm.get('durationMonths')?.valueChanges.subscribe(() => this.updateEndDate());
    this.regForm.get('packageType')?.valueChanges.subscribe(() => this.updateEndDate());
    this.regForm.get('otherTypeDetail')?.valueChanges.subscribe((sub) => {
      if (this.vehicleType === 'Other' && sub) this.autoSelectZoneForVehicle(sub);
    });

    this.route.queryParams.subscribe(params => {
      const typeParam = params['type'] || params['vType'];
      const pkgParam = params['pkg'] || params['packageType'];
      const zoneParam = params['zone'] || params['targetZone'];
      const slotParam = params['slot'];
      const nameParam = params['name'] || params['customerName'];
      const mobileParam = params['mobile'] || params['mobileNumber'];
      const plateParam = params['plate'] || params['vehicleNumber'];

      if (zoneParam) {
        this.targetParkingZone = zoneParam;
      }
      if (slotParam) {
        this.selectedSlotParam = slotParam;
      }
      if (nameParam) {
        this.regForm.patchValue({ customerName: nameParam });
      }
      if (mobileParam) {
        this.regForm.patchValue({ mobileNumber: mobileParam });
      }
      if (plateParam) {
        this.regForm.patchValue({ vehicleNumber: plateParam });
      }
      if (typeParam) {
        if (['Car', 'Bike', 'Bus', 'Cycle'].includes(typeParam)) {
          this.onSelectVehicleType(typeParam as VehicleType);
        } else if (this.otherVehicleTypes.includes(typeParam)) {
          this.onSelectVehicleType('Other');
          this.regForm.patchValue({ otherTypeDetail: typeParam });
        }
      }
      if (pkgParam && (pkgParam === 'Daily' || pkgParam === 'Monthly')) {
        this.regForm.patchValue({ packageType: pkgParam });
      }
    });

    const historyState = typeof history !== 'undefined' ? (history.state as any) : null;
    const nav = this.router.getCurrentNavigation();
    const renewRecord = (historyState?.renewRecord || nav?.extras?.state?.['renewRecord']) as VehicleRegistration | undefined;
    if (renewRecord && this.canRenewSubscription()) {
      this.isRenewingExisting = true;
      this.renewRecordId = renewRecord.id;
      this.renewRecord = renewRecord;
      this.regForm.patchValue({
        customerName: renewRecord.customerName,
        mobileNumber: renewRecord.mobileNumber,
        vehicleNumber: renewRecord.vehicleNumber,
        vehicleType: renewRecord.vehicleType,
        otherTypeDetail: renewRecord.otherTypeDetail || 'Truck',
        vehicleModel: renewRecord.vehicleModel,
        packageType: renewRecord.packageType || 'Monthly',
        durationMonths: 1,
        startDate: new Date(),
        paymentMethod: 'Cash'
      }, { emitEvent: false });
      this.updateEndDate();
      this.currentStep = 3;
      this.syncStepUrl(3);
      setTimeout(() => {
        this.message.info(`Renewing Token #${renewRecord.token} for ${renewRecord.vehicleNumber}. Please complete payment.`);
      }, 100);
    }

    this.regForm.get('vehicleNumber')?.valueChanges.subscribe((plate) => {
      if (plate && !this.renewRecordId) {
        const expired = this.canRenewSubscription() ? this.regService.getExpiredRecord(plate) : null;
        if (expired) {
          this.regService.releaseParkedVehicles(
            [{ token: expired.token, vehicleNumber: expired.vehicleNumber }],
            'Subscription Expired (Auto-Exited)'
          );
          this.isRenewingExisting = true;
          this.message.info(`Found previous expired record for "${plate}". Submitting will RENEW with same Token #${expired.token}`);
          // Auto-fill existing customer details
          this.regForm.patchValue({
            customerName: expired.customerName,
            mobileNumber: expired.mobileNumber,
            vehicleType: expired.vehicleType,
            vehicleModel: expired.vehicleModel
          }, { emitEvent: false });
          return;
        }

        this.isRenewingExisting = false;
        // Parked/duplicate is decided by the backend on submit, never by stale localStorage data.
      }
    });
  }

  get packageType(): PackageType {
    return this.regForm.get('packageType')?.value;
  }

  get vehicleType(): VehicleType {
    return this.regForm.get('vehicleType')?.value;
  }

  get otherTypeDetail(): string {
    return this.regForm.get('otherTypeDetail')?.value || 'Truck';
  }

  get durationMonths(): number {
    return this.regForm.get('durationMonths')?.value || 1;
  }

  get currentEndDate(): string {
    return this.regForm.get('endDate')?.value || '';
  }

  updateEndDate(): void {
    const startVal = this.regForm.get('startDate')?.value;
    if (startVal) {
      // Backend duration is 30 days per month (1 for Daily); summary shows the same end date.
      const days = this.packageType === 'Monthly' ? this.durationMonths * 30 : 1;
      const d = new Date(new Date(startVal).getTime() + days * 24 * 60 * 60 * 1000);
      const formatted = d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      this.regForm.get('endDate')?.setValue(formatted);
    }
  }

  get totalAmount(): number {
    const pkg = this.packageType;
    let key = this.vehicleType;
    if (key === 'Other') {
      key = (this.otherTypeDetail as any);
    }
    const baseRate = this.pricing[pkg][key] ?? 100;

    if (pkg === 'Monthly') {
      return baseRate * this.durationMonths;
    }
    return baseRate;
  }

  cycleToken = '';

  // A target zone that did not select this vehicle is swapped for a selected zone, never an error.
  private autoSelectZoneForVehicle(effectiveType: string): void {
    if (!this.targetParkingZone) return;
    const zones = this.slotService.zones();
    const current = zones.find((z) => z.id === this.targetParkingZone);
    if (!current || this.slotService.zoneAllowsVehicle(current, effectiveType)) return;
    const target = this.slotService.findZoneForVehicle(effectiveType, current.ownerId);
    this.selectedSlotParam = null;
    if (target) {
      this.targetParkingZone = target.id;
      this.message.info(
        `${effectiveType} is not selected in ${current.name}, so ${target.name} was selected automatically.`,
      );
    } else {
      // No selected zone loaded yet: submit re-picks from fresh backend data instead of erroring here.
      this.targetParkingZone = null;
    }
  }

  private effectiveVehicleType(): string {
    return this.vehicleType === 'Other' ? this.otherTypeDetail : this.vehicleType;
  }

  missingPackageMessage(): string | null { if (!this.pricingService.packagesLoaded() || this.pricingService.packagesLoadFailed()) return null; const type = this.vehicleType; return this.pricingService.packages().some((pkg) => pkg.vehicleType === type) ? null : `Please create a ${type} package first.`; } onSelectVehicleType(type: VehicleType): void {
    this.regForm.get('vehicleType')?.setValue(type);
    this.autoSelectZoneForVehicle(type === 'Other' ? this.otherTypeDetail : type);

    if (type === 'Cycle') {
      this.cycleToken = this.regService.generateUniqueToken('Cycle');
      this.regForm.get('vehicleNumber')?.setValue(this.cycleToken);
    } else {
      const currentVal = this.regForm.get('vehicleNumber')?.value || '';
      if (this.cycleToken && currentVal === this.cycleToken) {
        this.regForm.get('vehicleNumber')?.setValue('');
      }
      this.cycleToken = '';
    }
  }

  nextStep(): void {
    if (this.currentStep === 0) { const missingPackage = this.missingPackageMessage(); if (missingPackage) { this.message.warning(missingPackage); return; }
      const name = this.regForm.get('customerName')?.value;
      const phone = this.regForm.get('mobileNumber')?.value;
      const plate = this.regForm.get('vehicleNumber')?.value;

      if (!name || name.trim().length < 3) {
        this.message.warning('Please enter customer full name.');
        return;
      }
      if (!phone || !/^01[0-9]{9}$/.test(phone)) {
        this.message.warning('Mobile number must start with 01 and be 11 digits (e.g. 01712345678).');
        return;
      }
      if (!plate || !plate.trim()) {
        this.message.warning('Please enter vehicle license / identification number.');
        return;
      }
      // One owner is no choice: fill it here too in case the list loaded after the preselect effect ran.
      if (this.isSuperAdmin && !this.regForm.get('ownerId')?.value && this.ownerOptions.length === 1) {
        this.regForm.get('ownerId')?.setValue(this.ownerOptions[0].id);
      }
      // Renew keeps the existing pass owner; a brand-new super-admin registration must name its owner here.
      if (this.isSuperAdmin && !this.renewRecordId && !this.isRenewingExisting && !this.regForm.get('ownerId')?.value) {
        this.message.warning(
          this.ownerLoadFailed
            ? 'Owner list load failed. Please check the connection and refresh the page.'
            : this.ownerOptions.length === 0
            ? 'No owner account exists yet. Create an owner first, then register the vehicle.'
            : 'Please select the owner this registration belongs to.'
        );
        return;
      }

      if (this.regService.isVehicleAlreadyActive(plate)) {
        this.showErrorOnce(`Vehicle "${plate}" already has an Active pass/token in parking! Duplicate entry prohibited.`);
        return;
      }
    }

    if (this.currentStep < 4) {
      this.currentStep++;
      this.syncStepUrl(this.currentStep);
    }
  }

  prevStep(): void {
    if (this.currentStep > 0) {
      this.currentStep--;
      this.syncStepUrl(this.currentStep);
    }
  }

  async confirmAndGenerateToken(): Promise<void> {
    // A second click while submitting must not create a duplicate registration or payment.
    if (this.isSubmitting) return;
    const val = this.regForm.value;
    if (val.paymentMethod !== 'Cash' && !val.transactionId) {
      this.message.warning('Please enter the Transaction ID for mobile banking payment.');
      return;
    }

    if (this.regService.isVehicleAlreadyActive(val.vehicleNumber)) {
      this.showErrorOnce(`Vehicle "${val.vehicleNumber}" already registered!`);
      return;
    }

    // Already-parked is checked in the database by the backend create call; its error toast explains a refusal.
    const effectiveType =
      val.vehicleType === 'Other' && val.otherTypeDetail
        ? val.otherTypeDetail.trim()
        : val.vehicleType;

    let targetZoneId = this.targetParkingZone;
    let resolvedFloorName: string | undefined;
    let resolvedZoneName: string | undefined;
    // Super-admin slot pick stays inside the selected owner's zones, so parking can never land under another owner.
    const selectedOwnerIdForSlot = this.isSuperAdmin
      ? (val.ownerId || '').trim() ||
        (this.ownerOptions.length === 1 ? this.ownerOptions[0].id : undefined)
      : undefined;
    // No floor or no zone for this owner blocks registration and renew before any park or invoice call.
    if (await this.slotService.refreshStructure()) {
      const scopedFloors = this.slotService.floors().filter(
        (f) => !selectedOwnerIdForSlot || f.ownerId === selectedOwnerIdForSlot,
      );
      const hasZoneOnFloor = this.slotService.zones().some(
        (z) => (!selectedOwnerIdForSlot || z.ownerId === selectedOwnerIdForSlot)
          && scopedFloors.some((f) => f.id === z.floorId),
      );
      if (scopedFloors.length === 0 || !hasZoneOnFloor) {
        this.showErrorOnce('Create a floor and zone first');
        return;
      }
    }
    // A clicked zone that is another owner's, or did not select this vehicle, is re-picked automatically.
    if (targetZoneId) {
      await this.slotService.refreshSummary();
      const targetZone = this.slotService.zones().find((z) => z.id === targetZoneId);
      const wrongOwner = !!(selectedOwnerIdForSlot && targetZone?.ownerId
        && targetZone.ownerId !== selectedOwnerIdForSlot);
      const notSelected = !!targetZone
        && !this.slotService.zoneAllowsVehicle(targetZone, effectiveType);
      if (!targetZone || wrongOwner || notSelected) {
        if (notSelected && targetZone) {
          this.message.info(
            `${effectiveType} is not selected in ${targetZone.name}, so a selected zone is being picked automatically.`,
          );
        }
        targetZoneId = null;
        this.targetParkingZone = null;
        this.selectedSlotParam = null;
      }
    }

    if (!targetZoneId) {
      // Fresh zone data first: a stale summary must not report no space; the backend makes the final decision.
      await this.slotService.refreshSummary();
      const matchedSlot = this.slotService.findFirstFreeSlotForVehicle(
        effectiveType,
        val.packageType === 'Monthly',
        selectedOwnerIdForSlot,
      );
      if (matchedSlot) {
        targetZoneId = matchedSlot.zoneId;
        resolvedFloorName = matchedSlot.floorName;
        resolvedZoneName = matchedSlot.zoneName;
      }
    }

    if (!targetZoneId) {
      if (this.slotService.zones().length > 0) {
        const anySelected = this.slotService.zones().some(
          (z) => (!selectedOwnerIdForSlot || z.ownerId === selectedOwnerIdForSlot)
            && this.slotService.zoneAllowsVehicle(z, effectiveType),
        );
        this.showErrorOnce(
          anySelected
            ? `The selected zones for ${effectiveType} are now full. Registration will be available when a slot opens.`
            : `${effectiveType} is not selected in any zone, so registration is not available. In Zone Settings, select ${effectiveType} in the zone where you want to keep it.`,
        );
        return;
      }
      this.showErrorOnce('Create a floor and zone first');
      return;
    }

    this.isSubmitting = true;
    let parkedAllocationId: string | undefined;
    let parkedOwnerId: string | undefined;
    try {
      const isCycle = val.vehicleType === 'Cycle';
      const token = isCycle
        ? val.vehicleNumber
        : (this.renewRecordId
          ? (this.renewRecord?.token || this.regService.getRecordById(this.renewRecordId)?.token || this.regService.generateUniqueToken())
          : this.regService.generateUniqueToken());

      let explicitUnit: number | undefined;
      if (this.selectedSlotParam) {
        const match = this.selectedSlotParam.match(/-0*(\d+)$/);
        if (match) {
          explicitUnit = parseInt(match[1], 10);
        }
      }

      // Park in the zone FIRST so the exact real slot (e.g. A-04) is known before saving.
      let realSlotCode = this.selectedSlotParam || '';
      if (targetZoneId) {
        const parkRes = await this.slotService.parkVehicleInZone({
          zoneId: targetZoneId,
          vehicleNumber: val.vehicleNumber,
          vehicleType: val.vehicleType,
          otherTypeDetail: val.otherTypeDetail,
          token: token,
          driverName: val.customerName,
          customerName: val.customerName,
          isMonthly: val.packageType === 'Monthly',
          targetStartUnit: explicitUnit,
          ownerId: selectedOwnerIdForSlot,
        });

        if (!parkRes.success) {
          this.showErrorOnce(parkRes.message || 'Parking Full! No available slots in this zone.');
          this.isSubmitting = false;
          return;
        }

        if (parkRes.allocation) {
          parkedAllocationId = parkRes.allocation.id;
          parkedOwnerId = parkRes.allocation.ownerId;
          // Backend may auto-park in the selected zone, so the real zone comes from the allocation.
          const parkedZone = this.slotService.zones().find(
            (z) => z.id === parkRes.allocation!.zoneId,
          ) || this.slotService.zones().find((z) => z.id === targetZoneId);
          const zCode = parkedZone?.code || 'A';
          const unit = parkRes.allocation.startUnit;
          realSlotCode = `${zCode}-${unit < 10 ? '0' + unit : unit}`;
          resolvedFloorName = this.slotService.getFloorName(parkedZone?.floorId) || undefined;
          resolvedZoneName = parkedZone?.name || resolvedZoneName;
          if (parkedZone && parkedZone.id !== targetZoneId) {
            this.message.info(parkRes.message);
          }
        }
      }

      if (!realSlotCode) {
        const slotCheck = this.regService.getNextSlot(val.vehicleType, val.otherTypeDetail);
        realSlotCode = slotCheck.slotName;
      }

      if (this.renewRecordId) {
        const renewed = await this.regService.renewSubscription(
          this.renewRecordId,
          val.packageType === 'Monthly' ? val.durationMonths : 1,
          val.paymentMethod,
          this.totalAmount,
          val.transactionId,
          realSlotCode,
          val.packageType,
          parkedAllocationId,
          this.renewRecord || undefined
        );
        if (renewed) {
          this.completedRecord = renewed;
          this.currentStep = 4;
          this.syncStepUrl(4);
          return;
        }
      }

      const expiredRec = this.canRenewSubscription() ? this.regService.getExpiredRecord(val.vehicleNumber) : null;
      if (expiredRec) {
        const renewed = await this.regService.renewSubscription(
          expiredRec.id,
          val.packageType === 'Monthly' ? val.durationMonths : 1,
          val.paymentMethod,
          this.totalAmount,
          val.transactionId,
          realSlotCode,
          val.packageType,
          parkedAllocationId
        );
        if (renewed) {
          this.completedRecord = renewed;
          this.currentStep = 4;
          this.syncStepUrl(4);
          return;
        }
      }

      // Selected owner wins for super-admin; the parked allocation owner is only a fallback, never a guess.
      const selectedOwnerId =
        (val.ownerId || '').trim() ||
        (this.ownerOptions.length === 1 ? this.ownerOptions[0].id : undefined);
      if (this.isSuperAdmin && selectedOwnerId && parkedOwnerId && selectedOwnerId !== parkedOwnerId) {
        throw { error: { message: 'Selected owner does not match the parked slot owner. Select that owner or choose another slot.' } };
      }
      const registrationOwnerId = this.isSuperAdmin ? (selectedOwnerId || parkedOwnerId) : undefined;
      if (this.isSuperAdmin && !registrationOwnerId) {
        throw { error: { message: 'Please select the owner this registration belongs to.' } };
      }

      const startStr = val.startDate ? new Date(val.startDate).toISOString() : undefined;

      const currentUser = this.roleService.currentUser();
      const activeRole = currentUser?.role || '';
      const roleLabel = activeRole === 'super-admin' ? 'Super Admin'
        : activeRole === 'guard' ? 'Security Guard'
        : activeRole ? activeRole.charAt(0).toUpperCase() + activeRole.slice(1) : '';
      const formattedRole = currentUser?.name && roleLabel
        ? `${currentUser.name} (${roleLabel})`
        : currentUser?.name || roleLabel || 'Smart Parking System';

      const record = await this.regService.createRegistration({
        customerName: val.customerName,
        mobileNumber: val.mobileNumber,
        vehicleNumber: val.vehicleNumber,
        vehicleType: val.vehicleType,
        otherTypeDetail: val.vehicleType === 'Other' ? val.otherTypeDetail : undefined,
        vehicleModel: val.vehicleModel ? val.vehicleModel.trim() : 'None',
        packageType: val.packageType,
        durationMonths: val.packageType === 'Monthly' ? val.durationMonths : undefined,
        startDate: startStr,
        endDate: val.endDate || undefined,
        amount: this.totalAmount,
        paymentMethod: val.paymentMethod,
        transactionId: val.transactionId,
        approvedBy: formattedRole,
        assignedSlot: realSlotCode,
        assignedFloorName: resolvedFloorName,
        assignedZoneName: resolvedZoneName,
        customToken: token,
        allocationId: parkedAllocationId,
        ownerId: registrationOwnerId
      });

      this.completedRecord = record;
      this.currentStep = 4;
      this.syncStepUrl(4);
    } catch (err) {
      // Registration failed after parking: release the slot so it never stays orphan-occupied.
      if (parkedAllocationId) {
        void this.slotService.releaseZoneAllocationByTokenOrPlate(val.vehicleNumber, parkedOwnerId).catch(() => { /* release already toasted the failure */ });
      }
      const detail = (err as { error?: { message?: string } })?.error?.message;
      const status = (err as { status?: number })?.status ?? 0;
      this.showErrorOnce(detail || 'Failed to register vehicle. Please try again.', status);
    } finally {
      this.isSubmitting = false;
    }
  }

  goToParkingArea(): void {
    const slot = this.completedRecord?.assignedSlot;
    const floorName = this.completedRecord?.assignedFloorName;
    const zoneName = this.completedRecord?.assignedZoneName;
    const zones = this.slotService.zones();
    const floors = this.slotService.floors();
    let targetFloorId: string | undefined;
    let targetZoneId: string | undefined;

    if (floorName) {
      targetFloorId = floors.find(f => f.name.toLowerCase() === floorName.toLowerCase())?.id;
    }
    if (zoneName) {
      const byName =
        zones.find(z => z.name.toLowerCase() === zoneName.toLowerCase() && (!targetFloorId || z.floorId === targetFloorId)) ||
        zones.find(z => z.name.toLowerCase() === zoneName.toLowerCase());
      if (byName) {
        targetZoneId = byName.id;
        if (!targetFloorId) targetFloorId = byName.floorId;
      }
    }
    if (!targetZoneId && slot) {
      const prefix = slot.split('-')[0]?.trim().toUpperCase();
      const matchedZone =
        zones.find(z => z.code.toUpperCase() === prefix && (!targetFloorId || z.floorId === targetFloorId)) ||
        zones.find(z => z.code.toUpperCase() === prefix);
      if (matchedZone) {
        targetZoneId = matchedZone.id;
        if (!targetFloorId) targetFloorId = matchedZone.floorId;
      }
    }

    this.router.navigate(['/parking-area'], {
      queryParams: {
        ...(targetFloorId ? { floorId: targetFloorId } : {}),
        ...(targetZoneId ? { zoneId: targetZoneId } : {}),
        ...(slot ? { slot } : {}),
      }
    });
  }

  getZoneName(slot?: string): string {
    if (this.completedRecord?.assignedZoneName) {
      return this.completedRecord.assignedZoneName;
    }
    if (!slot) return 'Zone A';
    const prefix = slot.split('-')[0]?.trim().toUpperCase();
    if (prefix) {
      const matchedZone = this.slotService.zones().find(z => z.code.toUpperCase() === prefix);
      if (matchedZone) return matchedZone.name;
      return `Zone ${prefix}`;
    }
    return 'Zone A';
  }

  getFloorNameForSlot(slot?: string): string {
    if (this.completedRecord?.assignedFloorName) {
      return this.completedRecord.assignedFloorName;
    }
    if (!slot) return '—';
    return this.slotService.getFloorNameBySlotCode(slot) || '—';
  }

  printInvoice(): void {
    printTicketElement('official-ticket-card', 'pass-print-iframe', 'Parking Pass Invoice');
  }

  async downloadInvoice(): Promise<void> {
    if (!this.completedRecord) return;
    const r = this.completedRecord;
    const exported = await exportTicketElementAsPdf(
      'official-ticket-card',
      `Parking_Pass_${r.assignedSlot}_${r.token}.pdf`,
    );
    if (exported) return;

    const doc = new jsPDF();

    doc.addImage(SMART_PARKING_LOGO, 'PNG', 84, 7, 42, 15);

    doc.setFontSize(10);
    doc.setTextColor(100, 116, 139);
    doc.text('Official Parking Pass & Token Invoice', 105, 26.5, { align: 'center' });
    doc.setDrawColor(226, 232, 240);
    doc.line(15, 30, 195, 30);

    doc.setFillColor(240, 253, 250);
    doc.roundedRect(15, 35, 180, 24, 3, 3, 'F');
    doc.setFontSize(14);
    doc.setTextColor(15, 23, 42);
    doc.text(`SERIAL NO: #${r.listSl ?? r.serialNo}`, 20, 46);
    doc.setTextColor(8, 145, 178);
    doc.setFontSize(15);
    doc.text(`TOKEN: ${r.token}`, 85, 46);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(13);
    doc.text(`SLOT: ${r.assignedSlot}`, 155, 46);
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text(`Issued Date & Time: ${r.createdAt}`, 20, 54);
    doc.text(`Operator Role: ${r.approvedBy || 'Smart Parking System'}`, 130, 54);

    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(226, 232, 240);
    doc.roundedRect(15, 65, 87, 44, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('CUSTOMER DETAILS', 20, 73);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Name: ${r.customerName}`, 20, 83);
    doc.text(`Mobile: ${r.mobileNumber}`, 20, 93);
    doc.text(`Account: Registered Member`, 20, 101);

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(108, 65, 87, 44, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('VEHICLE DETAILS', 113, 73);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Plate: ${r.vehicleNumber}`, 113, 83);
    const vehicleDisplayType = (r.vehicleType === 'Other' && r.otherTypeDetail)
      ? r.otherTypeDetail
      : (r.vehicleType + (r.otherTypeDetail ? ' (' + r.otherTypeDetail + ')' : ''));
    doc.text(`Type: ${vehicleDisplayType}`, 113, 93);
    const modelDisplay = (r.vehicleModel && r.vehicleModel.trim()) ? r.vehicleModel.trim() : 'None';
    doc.text(`Model: ${modelDisplay}`, 113, 101);

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(15, 115, 87, 48, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('PARKING & PACKAGE', 20, 123);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Package: ${r.packageType} Pass`, 20, 133);
    doc.text(`Assigned Slot: ${r.assignedSlot}`, 20, 141);
    if (r.packageType === 'Monthly' && r.endDate) {
      doc.text(`Start Date: ${r.startDate || 'Start Date'}`, 20, 149);
      doc.setTextColor(8, 145, 178);
      doc.text(`Valid Till: ${r.endDate}`, 20, 157);
      doc.setTextColor(15, 23, 42);
    } else {
      doc.text(`Validity: One Day Pass`, 20, 149);
    }

    doc.setFillColor(248, 250, 252);
    doc.roundedRect(108, 115, 87, 48, 2, 2, 'FD');
    doc.setFontSize(10);
    doc.setTextColor(8, 145, 178);
    doc.text('PAYMENT DETAILS', 113, 123);
    doc.setTextColor(15, 23, 42);
    doc.setFontSize(9);
    doc.text(`Total Amount: BDT ${r.amount}`, 113, 133);
    doc.text(`Method: ${paymentMethodLabel(r.paymentMethod)}`, 113, 141);
    if (r.transactionId) {
      doc.text(`Trx ID: ${r.transactionId}`, 113, 149);
    } else {
      doc.text(`Type: Cash Counter Payment`, 113, 149);
    }
    doc.setTextColor(5, 150, 105);
    doc.text(`Payment Status: PAID`, 113, 157);

    doc.setDrawColor(226, 232, 240);
    doc.line(15, 172, 195, 172);
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    doc.text('Present this token number or QR code at Gate Entry / Exit.', 105, 180, { align: 'center' });
    doc.text('Thank you for choosing Smart Parking Management!', 105, 186, { align: 'center' });

    doc.save(`Parking_Pass_${r.assignedSlot}_${r.token}.pdf`);
  }

  resetForm(): void {
    this.regForm.reset({
      // Keep the chosen owner so registering the next vehicle for the same owner needs no re-pick.
      ownerId: this.regForm.get('ownerId')?.value || '',
      vehicleType: 'Car',
      otherTypeDetail: 'Truck',
      packageType: 'Daily',
      durationMonths: 1,
      startDate: new Date(),
      paymentMethod: 'Cash',
      vehicleNumber: '',
      vehicleModel: '',
      customerName: '',
      mobileNumber: ''
    });
    this.updateEndDate();
    this.completedRecord = null;
    this.isRenewingExisting = false;
    this.renewRecordId = null;
    this.renewRecord = null;
    this.currentStep = 0;
    this.syncStepUrl(0);
    void this.router.navigate(['/registration'], { replaceUrl: true });
  }
}
