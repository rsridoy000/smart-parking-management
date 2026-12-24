import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type { PageQuery } from '../common/pagination';
import { UsersRepository } from '../user-management/users.repository';
import {
  RefundsRepository,
  type RefundListFilter,
  type RefundRow,
} from './refunds.repository';

export interface CreateRefundInput {
  paymentId?: string;
  registrationId?: string;
  reason: string;
  amount: number;
  refundMethod?: string;
  payoutNumber?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Business logic only; every query lives in RefundsRepository.
@Injectable()
export class RefundsService {
  constructor(
    private readonly refundsRepo: RefundsRepository,
    private readonly usersRepo: UsersRepository,
  ) {}

  private mapRow(row: RefundRow) {
    const packageName = row.package_type
      ? `${row.package_type} Pass (${row.vehicle_type || 'Vehicle'}${row.vehicle_model ? ` - ${row.vehicle_model}` : ''})`
      : null;
    return {
      id: row.id,
      serialNo: row.serial_no != null ? Number(row.serial_no) : undefined,
      paymentId: row.payment_id,
      registrationId: row.registration_id,
      ownerId: row.owner_id,
      refundAmount: Number(row.refund_amount),
      paymentAmount:
        row.payment_amount === null || row.payment_amount === undefined
          ? null
          : Number(row.payment_amount),
      reason: row.reason,
      status: row.status,
      refundMethod: row.refund_method || 'Cash',
      payoutNumber: row.payout_number,
      adminNotes: row.admin_notes,
      requestedBy: row.requested_by,
      requestedByName: row.requested_by_name ?? null,
      requestedByRole: row.requested_by_role ?? null,
      approvedBy: row.approved_by,
      approvedByName: row.approved_by_name ?? null,
      approvedByRole: row.approved_by_role ?? null,
      reviewedAt: row.reviewed_at ? new Date(row.reviewed_at).toISOString() : null,
      disbursedBy: row.disbursed_by,
      disbursedByName: row.disbursed_by_name ?? null,
      disbursedByRole: row.disbursed_by_role ?? null,
      disbursedAt: row.disbursed_at ? new Date(row.disbursed_at).toISOString() : null,
      disbursalTrxId: row.disbursal_trx_id,
      disbursalNotes: row.disbursal_notes,
      customerName: row.customer_name ?? null,
      memberPhone: row.member_phone ?? null,
      vehicleNumber: row.vehicle_number ?? null,
      token: row.token ?? null,
      packageName,
      buildingName: row.building_name ?? null,
      createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    };
  }

  // Refund scope is strict: only super-admin is unscoped; staff without an owner are rejected, never shown everything.
  private scopeOwnerId(user: AuthUser): string | null {
    if (user.role === 'super-admin') return null;
    const ownerId = user.role === 'owner' ? user.sub : user.ownerId;
    if (ownerId && UUID_PATTERN.test(ownerId)) return ownerId;
    if (ownerId) {
      throw new ForbiddenException('Your session is invalid. Please logout and login again, then retry the refund.');
    }
    throw new ForbiddenException('Your account has no owner assigned, so refunds are blocked.');
  }

  // Known database failures become a clear message the user can act on, never a bare Internal Server Error.
  private rethrowClear(err: unknown): never {
    if (err instanceof HttpException) throw err;
    const code = (err as { code?: string } | null)?.code;
    if (code === '23503') {
      throw new BadRequestException(
        'Refund was not saved: the vehicle, payment or your user record no longer exists in the database. Search and select the vehicle again; if it still fails, logout and login again.',
      );
    }
    if (code === '23514' || code === '23502') {
      throw new BadRequestException(
        'Refund was not saved: a value was rejected by the database. Check the refund amount, method and payout number, then try again.',
      );
    }
    if (code === '22003') {
      throw new BadRequestException('Refund amount is too large. Enter an amount within the paid amount.');
    }
    if (code === '22001' || code === '22P02') {
      throw new BadRequestException(
        'Refund was not saved: one of the values has an invalid format. Select the vehicle again and check the payout number.',
      );
    }
    if (code === '42703' || code === '42P01') {
      throw new ServiceUnavailableException(
        'The refund database table on this PC is not updated yet. Restart the backend once so it updates the refund table, then try again.',
      );
    }
    if (code && ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', '57P03', '08001', '08006'].includes(code)) {
      throw new ServiceUnavailableException(
        'Database connection failed on this PC, so the refund was not saved. Check PostgreSQL is running, then try again.',
      );
    }
    throw err;
  }

  private async audit(
    userId: string | null,
    action: string,
    refundId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.usersRepo.insertAuditLog(userId, action, 'refund_requests', refundId, details);
    } catch {
      // An audit failure never blocks the refund flow.
    }
  }

  async findAll(
    user: AuthUser,
    page: PageQuery = { limit: 100, offset: 0 },
    filter: RefundListFilter = {},
  ) {
    try {
      const scopeOwnerId = this.scopeOwnerId(user);
      const [rows, total] = await Promise.all([
        this.refundsRepo.findAllForOwner(scopeOwnerId, page.limit, page.offset, filter),
        this.refundsRepo.countForOwner(scopeOwnerId, filter),
      ]);
      return {
        refunds: rows.map((row) => this.mapRow(row)),
        total,
        limit: page.limit,
        offset: page.offset,
      };
    } catch (err) {
      this.rethrowClear(err);
    }
  }

  // KPI boxes come from the whole owner scope: completed payout total plus status/today counts.
  async summary(user: AuthUser) {
    try {
      return await this.refundsRepo.summaryForOwner(this.scopeOwnerId(user));
    } catch (err) {
      this.rethrowClear(err);
    }
  }

  async create(dto: CreateRefundInput, user: AuthUser) {
    try {
      return await this.createChecked(dto, user);
    } catch (err) {
      this.rethrowClear(err);
    }
  }

  private async createChecked(dto: CreateRefundInput, user: AuthUser) {
    // NUMERIC(10,2) in the database: a bigger or 3-decimal amount used to overflow/round to 0 and 500.
    if (!Number.isFinite(dto.amount) || dto.amount <= 0) {
      throw new BadRequestException('Refund amount must be greater than 0.');
    }
    if (dto.amount > 99999999.99) {
      throw new BadRequestException('Refund amount is too large. Enter an amount within the paid amount.');
    }
    if (Math.abs(dto.amount * 100 - Math.round(dto.amount * 100)) > 0.000001) {
      throw new BadRequestException('Refund amount can have at most 2 decimal places (paisa).');
    }
    const reason = (dto.reason || '').trim();
    if (reason.length < 3) {
      throw new BadRequestException('Please write the refund reason (at least 3 characters).');
    }
    dto = { ...dto, reason };
    const refundMethod = dto.refundMethod || 'Cash';
    const payoutNumber = dto.payoutNumber?.trim() || null;
    if (refundMethod !== 'Cash' && !payoutNumber) {
      throw new BadRequestException(`Payout number is required for ${refundMethod} refund. Enter the 11-digit account number or select Cash.`);
    }
    if (refundMethod !== 'Cash' && payoutNumber && !/^01\d{9}$/.test(payoutNumber)) {
      throw new BadRequestException('Payout number must be an 11-digit mobile number starting with 01, or select Cash.');
    }

    let payment = null;
    if (dto.paymentId && UUID_PATTERN.test(dto.paymentId)) {
      payment = await this.refundsRepo.findPaymentById(dto.paymentId);
    } else if (dto.registrationId && UUID_PATTERN.test(dto.registrationId)) {
      payment = await this.refundsRepo.findLatestPaymentByRegistrationId(dto.registrationId);
    } else {
      throw new BadRequestException('Select a registered vehicle first: paymentId or registrationId is required');
    }
    if (!payment) {
      throw new NotFoundException('No payment found for this vehicle, so a refund cannot be requested');
    }

    const scopeOwnerId = this.scopeOwnerId(user);
    if (scopeOwnerId && scopeOwnerId !== payment.owner_id) {
      throw new ForbiddenException('You can only request refunds for your own property');
    }

    // Cumulative cap is checked under a payment row lock, so concurrent requests cannot pass together.
    const result = await this.refundsRepo.insertWithCapLock({
      paymentId: payment.id,
      registrationId: payment.registration_id,
      ownerId: payment.owner_id,
      amount: dto.amount,
      reason: dto.reason,
      refundMethod,
      payoutNumber: refundMethod === 'Cash' ? null : payoutNumber,
      requestedBy: user.sub,
    });
    if ('remaining' in result) {
      throw new BadRequestException(
        result.remaining > 0
          ? `Refund amount ${dto.amount} exceeds the remaining refundable amount ${result.remaining} for this payment`
          : 'This payment has already been fully refunded or a refund is already in progress',
      );
    }
    const refund = result.refund;
    await this.audit(user.sub, 'REFUND_REQUESTED', refund.id, {
      paymentId: payment.id,
      amount: dto.amount,
    });
    const detail = await this.refundsRepo.findDetailById(refund.id, user.role === 'super-admin');
    return { refund: this.mapRow(detail ?? refund) };
  }

  // Approve/reject share this path; only super-admin or the owning owner may decide.
  private async decide(
    id: string,
    user: AuthUser,
    status: 'Approved' | 'Rejected',
    adminNotes?: string,
  ) {
    if (!UUID_PATTERN.test(id)) {
      throw new NotFoundException(`Refund request ${id} not found`);
    }
    const existing = await this.refundsRepo.findById(id);
    if (!existing) {
      throw new NotFoundException(`Refund request ${id} not found`);
    }

    // Only super-admin/owner decide: manager/guard-created requests are approved by them, never by manager/guard.
    if (user.role !== 'super-admin' && user.role !== 'owner') {
      throw new ForbiddenException('Only Super Admin or Owner can approve / reject refunds. Managers and guards can only request.');
    }
    if (user.role === 'owner' && user.sub !== existing.owner_id) {
      throw new ForbiddenException('You can only decide refunds for your own property');
    }
    // Super-admin/owner may approve their own request too; no second approver is needed.
    const updated = await this.refundsRepo.decidePending(
      id,
      status,
      user.sub,
      adminNotes?.trim() || null,
    );
    if (!updated) {
      throw new ConflictException(
        `Refund request is already ${existing.status} and cannot be ${status.toLowerCase()}`,
      );
    }

    await this.audit(
      user.sub,
      status === 'Approved' ? 'REFUND_APPROVED' : 'REFUND_REJECTED',
      id,
      { amount: Number(updated.refund_amount) },
    );
    const detail = await this.refundsRepo.findDetailById(id, user.role === 'super-admin');
    return { refund: this.mapRow(detail ?? updated) };
  }

  async approve(id: string, user: AuthUser, adminNotes?: string) {
    try {
      return await this.decide(id, user, 'Approved', adminNotes);
    } catch (err) {
      this.rethrowClear(err);
    }
  }

  async reject(id: string, user: AuthUser, adminNotes?: string) {
    try {
      return await this.decide(id, user, 'Rejected', adminNotes);
    } catch (err) {
      this.rethrowClear(err);
    }
  }

  // Payout works only after approval, inside owner scope, and never by a security guard.
  async payout(id: string, user: AuthUser, trxId?: string, notes?: string) {
    try {
      return await this.payoutChecked(id, user, trxId, notes);
    } catch (err) {
      this.rethrowClear(err);
    }
  }

  private async payoutChecked(id: string, user: AuthUser, trxId?: string, notes?: string) {
    if (user.role === 'guard') {
      throw new ForbiddenException(
        'Security guards cannot pay out refunds. An owner, manager or super-admin must pay out.'
      );
    }
    if (!UUID_PATTERN.test(id)) {
      throw new NotFoundException(`Refund request ${id} not found`);
    }
    const existing = await this.refundsRepo.findById(id);
    if (!existing) {
      throw new NotFoundException(`Refund request ${id} not found`);
    }

    const scopeOwnerId = this.scopeOwnerId(user);
    if (scopeOwnerId && scopeOwnerId !== existing.owner_id) {
      throw new ForbiddenException('You can only pay out refunds for your own property');
    }
    // Super-admin/owner may pay out their own approved refund; a manager requester still cannot pay out their own.
    if (existing.requested_by === user.sub && user.role === 'manager') {
      throw new ForbiddenException('The requester cannot pay out this refund. Another staff member must pay it out.');
    }
    const cleanTrxId = trxId?.trim() || null;
    if ((existing.refund_method || 'Cash') !== 'Cash' && !cleanTrxId) {
      throw new BadRequestException(`Transaction ID is required for ${existing.refund_method} refund payout.`);
    }
    if (cleanTrxId && (await this.refundsRepo.findByDisbursalTrxId(cleanTrxId, id))) {
      throw new ConflictException('This payout Transaction ID was already used for another refund.');
    }

    const updated = await this.refundsRepo.payoutWithSideEffects(
      id,
      user.sub,
      cleanTrxId,
      notes?.trim() || null,
    );
    if (!updated) {
      throw new ConflictException(
        `Refund request is ${existing.status}; only an Approved refund can be paid out`,
      );
    }

    await this.audit(user.sub, 'REFUND_PAID_OUT', id, {
      amount: Number(updated.refund_amount),
      trxId: trxId?.trim() || null,
    });
    const detail = await this.refundsRepo.findDetailById(id, user.role === 'super-admin');
    return { refund: this.mapRow(detail ?? updated) };
  }
}
