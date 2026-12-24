import { Component, OnInit, computed, effect, inject, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { RefundRequestService, RefundRequest, RefundMethod } from '../../core/services/refund-request.service';
import { RegistrationService } from '../../core/services/registration.service';
import { RoleService } from '../../core/services/role.service';
import { VehicleRegistration, paymentMethodLabel } from '../../shared/models/registration.model';

@Component({
  selector: 'app-reports-analytics',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule],
  templateUrl: './reports-analytics.component.html',
  styleUrl: './reports-analytics.component.scss',
})
export class ReportsAnalyticsComponent implements OnInit {
  readonly paymentMethodLabel = paymentMethodLabel;
  private refundService = inject(RefundRequestService);
  private registrationService = inject(RegistrationService);
  private roleService = inject(RoleService);
  private fb = inject(FormBuilder);

  currentUser = this.roleService.currentUser;

  ngOnInit(): void {
    void this.refundService.refreshFromBackend();
    void this.registrationService.refreshFromBackend();
  }

  allRequests = this.refundService.requests;
  allRegistrations = this.registrationService.allRegistrations;

  searchQuery = signal<string>('');
  statusFilter = signal<string>('all');

  readonly PAGE_SIZE = 10;
  currentPage = signal<number>(1);

  vehicleSearchInput = signal<string>('');
  autoMatchedRecord = signal<VehicleRegistration | null>(null);
  isFormRevealed = signal<boolean>(false);

  isRequestModalOpen = signal<boolean>(false);
  isReviewModalOpen = signal<boolean>(false);
  reviewTarget = signal<RefundRequest | null>(null);
  reviewAction = signal<'approve' | 'reject'>('approve');
  reviewNotes = signal<string>('');

  isPayoutModalOpen = signal<boolean>(false);
  payoutTarget = signal<RefundRequest | null>(null);
  payoutTrxId = signal<string>('');
  payoutNotes = signal<string>('');

  toastMessage = signal<string | null>(null);
  isSubmittingRequest = signal<boolean>(false);

  // Member/payout numbers accept any 11-digit 01 number (011 included), matching member registration; a stricter pattern silently blocked submit.
  requestForm: FormGroup = this.fb.group({
    memberName: ['', [Validators.required, Validators.minLength(3)]],
    memberPhone: ['', [Validators.required, Validators.pattern(/^01\d{9}$/)]],
    vehicleNumber: ['', [Validators.required]],
    token: [''],
    packageName: ['', [Validators.required]],
    paidAmount: [0, [Validators.required, Validators.min(0)]],
    refundAmount: [0, [Validators.required, Validators.min(0.01), Validators.max(99999999.99)]],
    refundMethod: ['bKash', [Validators.required]],
    payoutNumber: ['', [Validators.required, Validators.pattern(/^01\d{9}$/)]],
    reason: ['', [Validators.required, Validators.minLength(3)]],
  });

  private serverFiltered = signal<RefundRequest[] | null>(null);
  // Full match total beside the capped server page, so a 500-row cap is never silent.
  private serverFilteredTotal = signal<number | null>(null);
  private filterTimer: ReturnType<typeof setTimeout> | null = null;
  private filterSeq = 0;

  constructor() {
    effect(() => {
      const search = this.searchQuery().trim();
      const status = this.statusFilter();
      if (this.filterTimer) clearTimeout(this.filterTimer);
      const seq = ++this.filterSeq;
      if (!search && status === 'all') {
        this.serverFiltered.set(null);
        this.serverFilteredTotal.set(null);
        return;
      }
      const dbStatus = {
        pending: 'Pending',
        approved: 'Approved',
        completed: 'Completed',
        rejected: 'Rejected',
      }[status];
      this.filterTimer = setTimeout(() => {
        void this.refundService
          .fetchFilteredPage({ search: search || undefined, status: dbStatus }, 500, 0)
          .then((page) => {
            if (seq !== this.filterSeq) return;
            this.serverFiltered.set(page.items);
            this.serverFilteredTotal.set(page.total);
          })
          .catch(() => {
            if (seq !== this.filterSeq) return;
            this.serverFiltered.set(null);
            this.serverFilteredTotal.set(null);
          });
      }, 300);
    });
  }

  filteredRequests = computed(() => {
    const server = this.serverFiltered();
    if (server) return server;
    const list = this.allRequests();
    const query = this.searchQuery().toLowerCase().trim();
    const status = this.statusFilter();
    // Owner scope is enforced by the backend; the client only filters by search and status.
    return list.filter((item) => {
      const matchesStatus = status === 'all' || item.status === status;
      const matchesQuery =
        !query ||
        item.memberName.toLowerCase().includes(query) ||
        item.memberPhone.includes(query) ||
        item.vehicleNumber.toLowerCase().includes(query) ||
        (item.token && item.token.toLowerCase().includes(query)) ||
        item.packageName.toLowerCase().includes(query) ||
        item.reason.toLowerCase().includes(query) ||
        item.requestedBy.name.toLowerCase().includes(query);

      return matchesStatus && matchesQuery;
    });
  });

  totalPages = computed(() => Math.max(1, Math.ceil(this.filteredRequests().length / this.PAGE_SIZE)));
  pageNumbers = computed(() => Array.from({ length: this.totalPages() }, (_, i) => i + 1));
  pagedRequests = computed(() => {
    const page = this.currentPage();
    const start = (page - 1) * this.PAGE_SIZE;
    return this.filteredRequests().slice(start, start + this.PAGE_SIZE);
  });

  goToPage(page: number): void {
    if (page >= 1 && page <= this.totalPages()) {
      this.currentPage.set(page);
      // Reaching the last loaded page pulls the next server page in.
      if (page >= this.totalPages() - 1) void this.refundService.loadNextPage();
    }
  }

  // KPI/tab counts are whole-scope server totals; search, status filter and paging never change them.
  private summaryCounts = this.refundService.summaryCounts;
  totalCount = computed(
    () => this.summaryCounts()?.totalCount ?? this.refundService.totalRequests(),
  );
  pendingCount = computed(
    () => this.summaryCounts()?.pendingCount
      ?? this.allRequests().filter((r) => r.status === 'pending').length,
  );
  approvedCount = computed(
    () => this.summaryCounts()?.approvedCount
      ?? this.allRequests().filter((r) => r.status === 'approved').length,
  );
  completedCount = computed(
    () => this.summaryCounts()?.completedCount
      ?? this.allRequests().filter((r) => r.status === 'completed').length,
  );
  rejectedCount = computed(
    () => this.summaryCounts()?.rejectedCount
      ?? this.allRequests().filter((r) => r.status === 'rejected').length,
  );

  // True match total for the list footer: server total when filtered, whole-scope total otherwise.
  displayTotal = computed(() => {
    if (this.serverFilteredTotal() !== null) return this.serverFilteredTotal()!;
    // Filter fetch failed and the local list is showing, so its length is the honest total.
    const filtered = !!this.searchQuery().trim() || this.statusFilter() !== 'all';
    return filtered ? this.filteredRequests().length : this.totalCount();
  });
  isCapped = computed(
    () => this.serverFilteredTotal() !== null
      && this.serverFilteredTotal()! > this.filteredRequests().length,
  );
  isPartiallyLoaded = computed(
    () => this.serverFilteredTotal() === null
      && !this.searchQuery().trim() && this.statusFilter() === 'all'
      && this.displayTotal() > this.filteredRequests().length,
  );

  // Real DB total of completed payouts (owner-scoped); search/filter/page never change it.
  totalRefundAmount = this.refundService.totalRefundAmount;

  private getTodayLabel(): string {
    // Today is the Asia/Dhaka day, matching the refund date format in the service.
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short', year: 'numeric',
    }).formatToParts(new Date());
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${part('day')} ${part('month')} ${part('year')}`;
  }
  todayRequests = computed(() =>
    this.allRequests().filter((r) => r.requestedAt === this.getTodayLabel())
  );
  todayCount = computed(
    () => this.summaryCounts()?.todayCount ?? this.todayRequests().length,
  );

  isReasonModalOpen = signal<boolean>(false);
  reasonViewText = signal<string>('');
  openReasonModal(reason: string): void {
    this.reasonViewText.set(reason);
    this.isReasonModalOpen.set(true);
  }
  closeReasonModal(): void { this.isReasonModalOpen.set(false); }

  showTodayPanel = signal<boolean>(false);
  toggleTodayPanel(): void { this.showTodayPanel.set(!this.showTodayPanel()); }

  // Code-based: only refunds.decide roles (super-admin, owner) approve/reject, own request included; manager/guard cannot.
  canApprove = computed(() => {
    return this.roleService.hasPermission('refunds.decide');
  });

  // Same refunds.payout code as the backend route; guards never pay out.
  canPayout = computed(() => this.roleService.hasPermission('refunds.payout'));

  onPhoneInput(event: Event, field: 'memberPhone' | 'payoutNumber'): void {
    const input = event.target as HTMLInputElement;
    let digits = input.value.replace(/\D/g, '');
    if (digits.length > 11) digits = digits.slice(0, 11);
    input.value = digits;
    this.requestForm.get(field)?.setValue(digits, { emitEvent: false });
  }

  private searchSeq = 0;

  onSearchVehicleOrTN(query: string): void {
    this.vehicleSearchInput.set(query);
    const q = query.trim().toLowerCase();
    const seq = ++this.searchSeq;

    if (!q) {
      this.autoMatchedRecord.set(null);
      this.isFormRevealed.set(false);
      return;
    }

    const exact = (r: VehicleRegistration) =>
      r.vehicleNumber.toLowerCase() === q || r.token.toLowerCase() === q;
    const partial = (r: VehicleRegistration) =>
      r.vehicleNumber.toLowerCase().includes(q) || r.token.toLowerCase().includes(q);

    // Exact token/plate always wins; a partial match fills only when it is the only one.
    const localExact = this.allRegistrations().find(exact);
    if (localExact) {
      this.fillFromMatch(localExact);
      return;
    }
    const localPartials = this.allRegistrations().filter(partial);
    if (localPartials.length === 1) {
      this.fillFromMatch(localPartials[0]);
      return;
    }

    // Exited/expired/old passes are not in the local list, so the DB search decides.
    void this.registrationService.searchForRefund(query.trim())
      .then((rows) => {
        if (seq !== this.searchSeq) return;
        const match = rows.find(exact) || (rows.length === 1 ? rows[0] : undefined);
        if (match) {
          this.fillFromMatch(match);
        } else {
          this.autoMatchedRecord.set(null);
          if (rows.length > 1 || localPartials.length > 1) {
            this.showToast('Multiple vehicles matched. Enter the full token or plate number for an exact match.');
          }
        }
      })
      .catch(() => {
        if (seq === this.searchSeq) this.autoMatchedRecord.set(null);
      });
  }

  private fillFromMatch(match: VehicleRegistration): void {
    this.autoMatchedRecord.set(match);
    const pkgTitle = `${match.packageType} Pass (${match.vehicleType} - ${match.vehicleModel || 'Standard'})`;
    // Stored numbers may carry +880/spaces; the form fields need plain 11 digits or submit stays invalid.
    let phone = (match.mobileNumber || '').replace(/\D/g, '');
    if (phone.startsWith('880')) phone = `0${phone.slice(3)}`;
    this.requestForm.patchValue({
      memberName: match.customerName,
      memberPhone: phone,
      vehicleNumber: match.vehicleNumber,
      token: match.token,
      packageName: pkgTitle,
      paidAmount: match.amount,
      refundAmount: match.amount,
      refundMethod: 'bKash',
      payoutNumber: phone,
    });
    // A previous Cash selection cleared payout validators; bKash needs them back.
    this.onRefundMethodChange('bKash');
    this.isFormRevealed.set(true);
    this.showToast(`Found vehicle ${match.vehicleNumber} (${match.token})! Details auto-filled.`);
  }

  revealFormManually(): void {
    this.isFormRevealed.set(true);
    this.requestForm.patchValue({
      vehicleNumber: this.vehicleSearchInput().trim().toUpperCase(),
    });
  }

  onRefundMethodChange(method: RefundMethod): void {
    this.requestForm.get('refundMethod')?.setValue(method);
    if (method === 'Cash') {
      this.requestForm.get('payoutNumber')?.clearValidators();
    } else {
      this.requestForm.get('payoutNumber')?.setValidators([Validators.required, Validators.pattern(/^01\d{9}$/)]);
      if (!this.requestForm.get('payoutNumber')?.value) {
        this.requestForm.get('payoutNumber')?.setValue(this.requestForm.get('memberPhone')?.value);
      }
    }
    this.requestForm.get('payoutNumber')?.updateValueAndValidity();
  }

  openRequestModal(): void {
    this.vehicleSearchInput.set('');
    this.autoMatchedRecord.set(null);
    this.isFormRevealed.set(false);
    this.requestForm.reset({
      memberName: '',
      memberPhone: '',
      vehicleNumber: '',
      token: '',
      packageName: '',
      paidAmount: 0,
      refundAmount: 0,
      refundMethod: 'bKash',
      payoutNumber: '',
      reason: '',
    });
    // Reset keeps old validators, so restore the bKash payout rules after a Cash selection.
    this.onRefundMethodChange('bKash');
    this.isRequestModalOpen.set(true);
  }

  closeRequestModal(): void {
    this.isRequestModalOpen.set(false);
    this.isFormRevealed.set(false);
  }

  async onSubmitRequest(): Promise<void> {
    // A double click must not create two refund requests for the same payment.
    if (this.isSubmittingRequest()) return;
    const user = this.currentUser();
    if (!user) {
      this.showToast('Your session has expired. Please logout and login again, then submit the refund.');
      return;
    }
    if (this.requestForm.invalid) {
      this.requestForm.markAllAsTouched();
      // Never fail silently: name every invalid field in English and jump to the first one.
      const labels: Record<string, string> = {
        memberName: 'Member Name (at least 3 characters)',
        memberPhone: 'Member Phone (11 digits starting with 01)',
        vehicleNumber: 'Vehicle License Plate',
        packageName: 'Subscribed Package',
        paidAmount: 'Original Paid Amount',
        refundAmount: 'Refund Amount (greater than 0)',
        refundMethod: 'Refund Method',
        payoutNumber: 'Payout Account Number (11 digits starting with 01)',
        reason: 'Reason for Cancellation (at least 3 characters)',
      };
      const invalid = Object.keys(labels).filter((key) => this.requestForm.get(key)?.invalid);
      this.showToast(`Refund not submitted. Please fix: ${invalid.map((key) => labels[key]).join(', ')}.`);
      const first = invalid[0];
      if (first) {
        const el = document.querySelector<HTMLElement>(`[formcontrolname="${first}"]`);
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el?.focus();
      }
      return;
    }
    const val = this.requestForm.value;
    if (Math.abs(Number(val.refundAmount) * 100 - Math.round(Number(val.refundAmount) * 100)) > 0.000001) {
      this.showToast('Refund not submitted. Refund Amount can have at most 2 decimal places (paisa).');
      return;
    }
    if (Number(val.refundAmount) > Number(val.paidAmount)) {
      this.showToast('Refund not submitted. Refund Amount cannot be more than the Original Paid Amount.');
      return;
    }
    // Auto-filled identity fields are locked in the form; this re-check stops any edit slipping past.
    const autoMatched = this.autoMatchedRecord();
    if (autoMatched) {
      const samePlate = (val.vehicleNumber || '').trim().toUpperCase() === autoMatched.vehicleNumber.trim().toUpperCase();
      const sameToken = !val.token || val.token.trim().toUpperCase() === autoMatched.token.trim().toUpperCase();
      const sameName = (val.memberName || '').trim().toLowerCase() === autoMatched.customerName.trim().toLowerCase();
      const samePaid = Math.abs(Number(val.paidAmount) - Number(autoMatched.amount)) < 0.005;
      if (!samePlate || !sameToken || !sameName || !samePaid) {
        this.showToast('Refund not submitted. The auto-filled vehicle details were changed. Search the vehicle again so the refund goes to the right payment.');
        return;
      }
    }

    let matched = this.autoMatchedRecord();
    if (!matched) {
      // Manual entry still submits: resolve the typed plate/token to its payment record first.
      const query = (val.token || val.vehicleNumber || '').trim();
      try {
        const rows = query ? await this.registrationService.searchForRefund(query) : [];
        const q = query.toLowerCase();
        matched =
          rows.find((r) => r.vehicleNumber.toLowerCase() === q || r.token.toLowerCase() === q) || null;
      } catch {
        matched = null;
      }
      if (matched) this.autoMatchedRecord.set(matched);
    }
    if (!matched) {
      this.showToast('Refund not submitted. No registered vehicle matched the plate/token: search and select a registered vehicle first, because a refund needs its payment record.');
      return;
    }
    // The matched payment is the real cap, whatever paid amount was typed in manual entry.
    if (Number(matched.amount) > 0 && Number(val.refundAmount) > Number(matched.amount)) {
      this.showToast('Refund not submitted. Refund Amount cannot be more than the amount actually paid for this vehicle.');
      return;
    }

    this.isSubmittingRequest.set(true);
    try {
      await this.refundService.addRequest({
        registrationId: matched.id,
        memberName: val.memberName,
        memberPhone: val.memberPhone,
        vehicleNumber: val.vehicleNumber.toUpperCase(),
        token: val.token,
        buildingName: user.assignedBuilding || '',
        packageName: val.packageName,
        paidAmount: Number(val.paidAmount),
        refundAmount: Number(val.refundAmount),
        refundMethod: val.refundMethod,
        payoutNumber: val.refundMethod === 'Cash' ? undefined : val.payoutNumber,
        reason: val.reason,
        requestedBy: {
          name: user.name,
          role: user.role,
          username: user.username,
        },
      });
    } catch {
      // Error toast comes from the global error interceptor; keep the modal open for retry.
      return;
    } finally {
      this.isSubmittingRequest.set(false);
    }

    this.showToast('Cancellation & Refund request submitted to Owner for approval.');
    this.closeRequestModal();
  }

  // Approve/reject is enforced at method level too, not just by hiding the button.
  openReviewModal(req: RefundRequest, action: 'approve' | 'reject'): void {
    if (!this.canApprove()) {
      this.showToast('Only Super Admin or Owner can approve / reject refunds.');
      return;
    }
    this.reviewTarget.set(req);
    this.reviewAction.set(action);
    this.reviewNotes.set(
      action === 'approve'
        ? `Cancellation approved. Ready for ${paymentMethodLabel(req.refundMethod)} refund disbursement.`
        : 'Request rejected per parking refund policy.'
    );
    this.isReviewModalOpen.set(true);
  }

  closeReviewModal(): void {
    this.isReviewModalOpen.set(false);
    this.reviewTarget.set(null);
  }

  async confirmReview(): Promise<void> {
    const req = this.reviewTarget();
    const action = this.reviewAction();
    const user = this.currentUser();

    if (!req || !user) return;
    if (!this.canApprove()) {
      this.showToast('Only Super Admin or Owner can approve / reject refunds.');
      this.closeReviewModal();
      return;
    }

    try {
      if (action === 'approve') {
        await this.refundService.approveRequest(req.id, this.reviewNotes());
        this.showToast(`Refund for ${req.vehicleNumber} approved! Ready for ${paymentMethodLabel(req.refundMethod)} payment.`);
      } else {
        await this.refundService.rejectRequest(req.id, this.reviewNotes());
        this.showToast(`Refund for ${req.vehicleNumber} rejected.`);
      }
    } catch {
      // Error toast comes from the global error interceptor; keep the modal open for retry.
      return;
    }

    this.closeReviewModal();
  }

  openPayoutModal(req: RefundRequest): void {
    if (!this.canPayout()) {
      this.showToast('Security guards cannot pay out refunds.');
      return;
    }
    this.payoutTarget.set(req);
    this.payoutTrxId.set('');
    this.payoutNotes.set(
      req.refundMethod === 'Cash'
        ? `Cash ৳${req.refundAmount.toLocaleString()} handed over to customer.`
        : `${paymentMethodLabel(req.refundMethod)} payment transferred to ${req.payoutNumber || req.memberPhone}.`
    );
    this.isPayoutModalOpen.set(true);
  }

  closePayoutModal(): void {
    this.isPayoutModalOpen.set(false);
    this.payoutTarget.set(null);
  }

  async confirmPayout(): Promise<void> {
    const req = this.payoutTarget();
    const user = this.currentUser();
    if (!req || !user) return;
    if (req.refundMethod !== 'Cash' && !this.payoutTrxId().trim()) {
      this.showToast(`Please enter the ${paymentMethodLabel(req.refundMethod)} payout Transaction ID.`);
      return;
    }

    try {
      await this.refundService.confirmPayout(req.id, {
        trxId: this.payoutTrxId().trim() || undefined,
        notes: this.payoutNotes().trim(),
      });
    } catch {
      // Error toast comes from the global error interceptor; keep the modal open for retry.
      return;
    }

    // Payout exits the subscription on the backend, so reload registrations to drop it from the list.
    void this.registrationService.refreshFromBackend();
    this.showToast(`Refund of ৳${req.refundAmount.toLocaleString()} confirmed successful! Subscription exited.`);
    this.closePayoutModal();
  }

  showToast(msg: string): void {
    this.toastMessage.set(msg);
    setTimeout(() => this.toastMessage.set(null), 3200);
  }
}
