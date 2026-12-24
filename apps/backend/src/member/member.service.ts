import { Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type { CreateMemberDto, CreateMemberInvoiceDto, RenewMemberDto, UpdateRegistrationSlotDto } from './member.dto';
import type { PageQuery } from '../common/pagination';
import {
  MemberRepository,
  type DbRegistrationRow,
  type RegistrationListFilter,
} from './member.repository';

export interface RegistrationRecord {
  id: string;
  serialNo: number;
  listSl?: number;
  approvedBy?: string;
  token: string;
  customerName: string;
  mobileNumber: string;
  vehicleNumber: string;
  vehicleType: string;
  vehicleModel?: string;
  otherTypeDetail?: string;
  packageType: 'Daily' | 'Monthly';
  durationMonths: number;
  startDate: string;
  endDate: string;
  amount: number;
  paymentMethod: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
  paymentStatus: 'Paid' | 'Failed' | 'Refunded';
  registrationStatus: 'Active' | 'Upcoming' | 'Expired' | 'Exited' | 'Cancelled';
  assignedSlot?: string;
  assignedFloorName?: string;
  assignedZoneName?: string;
  createdAt: string;
}

// Member business logic only; every query lives in MemberRepository.
@Injectable()
export class MemberService {
  constructor(private readonly memberRepo: MemberRepository) {}

  // Entry By is the real creator name with their role, so a guard invoice never reads Super Admin.
  private formatApprovedBy(name?: string | null, role?: string | null): string | undefined {
    const labels: Record<string, string> = {
      'super-admin': 'Super Admin',
      owner: 'Owner',
      manager: 'Manager',
      guard: 'Security Guard',
    };
    const label = role ? labels[role] || role : '';
    const cleanName = (name || '').trim();
    if (cleanName && label) return `${cleanName} (${label})`;
    return cleanName || label || undefined;
  }

  private mapRow(row: DbRegistrationRow): RegistrationRecord {
    const startDate = row.start_date
      ? new Date(row.start_date).toISOString()
      : new Date().toISOString();
    const endDate = row.end_date
      ? new Date(row.end_date).toISOString()
      : startDate;
    const durationDays = Number(row.duration_days) || (row.package_type === 'Monthly' ? 30 : 1);

    return {
      id: row.id,
      serialNo: Number(row.serial_no) || 0,
      listSl: row.list_sl == null ? undefined : Number(row.list_sl),
      approvedBy: this.formatApprovedBy(row.approved_by_name, row.approved_by_role),
      token: row.token,
      customerName: row.customer_name,
      mobileNumber: row.mobile_number,
      vehicleNumber: row.vehicle_number,
      vehicleType: row.vehicle_type,
      vehicleModel: row.vehicle_model || undefined,
      otherTypeDetail: row.other_type_detail || undefined,
      packageType: row.package_type,
      durationMonths:
        row.package_type === 'Monthly' ? Math.max(1, Math.round(durationDays / 30)) : 1,
      startDate,
      endDate,
      amount: Number(row.package_price) || 0,
      // Real payment row values; Cash/Paid only when no payment row exists (free pass).
      paymentMethod: (row.payment_method as RegistrationRecord['paymentMethod']) || 'Cash',
      paymentStatus: (row.payment_status as RegistrationRecord['paymentStatus']) || 'Paid',
      registrationStatus:
        row.status === 'Expired' || row.status === 'Exited' || row.status === 'Cancelled'
          ? row.status
          : new Date(startDate).getTime() > Date.now()
            ? 'Upcoming'
            : 'Active',
      assignedSlot: row.assigned_slot || undefined,
      assignedFloorName: row.assigned_floor_name || undefined,
      assignedZoneName: row.assigned_zone_name || undefined,
      createdAt: row.created_at
        ? new Date(row.created_at).toISOString()
        : startDate,
    };
  }

  // Super-admin sees every registration; other roles see only their owner's list, one page at a time.
  async findAllRegistrations(
    caller: AuthUser,
    page: PageQuery = { limit: 100, offset: 0 },
    filter: RegistrationListFilter = {},
  ): Promise<{
    registrations: RegistrationRecord[];
    total: number;
    limit: number;
    offset: number;
  }> {
    const rows = await this.memberRepo.findAllRegistrations(caller, page.limit, page.offset, filter);
    const total = await this.memberRepo.countRegistrations(caller, filter);
    return {
      registrations: rows.map((row) => this.mapRow(row)),
      total,
      limit: page.limit,
      offset: page.offset,
    };
  }

  async searchRegistrations(caller: AuthUser, query: string) {
    const rows = await this.memberRepo.searchRegistrations(caller, query);
    return { registrations: rows.map((row) => this.mapRow(row)) };
  }

  async createRegistration(dto: CreateMemberDto, caller: AuthUser): Promise<RegistrationRecord> {
    const row = await this.memberRepo.createRegistration(dto, caller);
    return this.mapRow(row);
  }

  // Renew keeps the same member and token, and extends the package with a new payment.
  async renewRegistration(
    id: string,
    dto: RenewMemberDto,
    caller: AuthUser
  ): Promise<RegistrationRecord> {
    const updated = await this.memberRepo.renewRegistration(id, dto, caller);
    if (!updated) {
      throw new NotFoundException('Registration not found');
    }
    return this.mapRow(updated);
  }

  async updateRegistrationSlot(
    id: string,
    dto: UpdateRegistrationSlotDto,
    caller: AuthUser
  ): Promise<RegistrationRecord> {
    const updated = await this.memberRepo.updateRegistrationSlot(id, dto, caller);
    if (!updated) {
      throw new NotFoundException('Registration not found');
    }
    return this.mapRow(updated);
  }

  async exitRegistration(id: string, caller: AuthUser): Promise<RegistrationRecord> {
    const updated = await this.memberRepo.exitRegistration(id, caller);
    if (!updated) {
      throw new NotFoundException('Registration not found');
    }
    return this.mapRow(updated);
  }

  async deleteRegistration(id: string, caller: AuthUser) {
    const deleted = await this.memberRepo.deleteRegistration(id, caller);
    if (!deleted) {
      throw new NotFoundException('Registration not found');
    }
    return { id: deleted.id, token: deleted.token, deleted: true };
  }

  // Invoice is built from the stored registration/payment only; approvedBy is the stored invoice creator.
  async createInvoice(dto: CreateMemberInvoiceDto, caller: AuthUser) {
    const saved = await this.memberRepo.saveManualInvoice(dto, caller);
    if (!saved) {
      throw new NotFoundException('Registration not found');
    }
    const row = saved.registration;
    const issuedAt = saved.issued_at
      ? new Date(saved.issued_at).toISOString()
      : new Date().toISOString();
    const durationDays = Number(row.duration_days) || 1;

    return {
      id: saved.id || null,
      invoiceNo: saved.invoice_no,
      issuedAt,
      status: 'Issued',
      registrationId: row.id,
      serial: row.list_sl == null ? Number(row.serial_no) || 0 : Number(row.list_sl),
      listSl: row.list_sl == null ? undefined : Number(row.list_sl),
      serialNo: Number(row.serial_no) || 0,
      approvedBy:
        this.formatApprovedBy(row.approved_by_name, row.approved_by_role) ||
        'Smart Parking System',
      member: {
        customerName: row.customer_name,
        mobileNumber: row.mobile_number,
      },
      vehicle: {
        vehicleNumber: row.vehicle_number,
        vehicleType: row.vehicle_type,
        otherTypeDetail: row.other_type_detail || null,
        token: row.token,
        assignedSlot: row.assigned_slot || null,
      },
      package: {
        packageType: row.package_type,
        durationMonths:
          row.package_type === 'Monthly' ? Math.max(1, Math.round(durationDays / 30)) : null,
        startDate: row.start_date ? new Date(row.start_date).toISOString() : null,
        endDate: row.end_date ? new Date(row.end_date).toISOString() : null,
      },
      payment: {
        amount: saved.amount,
        paymentMethod: saved.paymentMethod,
        transactionId: saved.payment?.transaction_id || null,
        paymentStatus: saved.paymentStatus,
      },
    };
  }

  // QR pass check: only an Active, unexpired token returns pass data; anything else is 404.
  async getPublicPassByToken(token: string) {
    const row = await this.memberRepo.findPublicPassByToken(token);
    if (!row) {
      throw new NotFoundException('Pass or invoice not found');
    }
    const endTime = row.end_date ? new Date(row.end_date).getTime() : 0;
    const startTime = row.start_date ? new Date(row.start_date).getTime() : 0;
    if (row.status !== 'Active' || startTime > Date.now() || (endTime > 0 && endTime < Date.now())) {
      throw new NotFoundException('Pass expired or no longer valid');
    }
    const endFormatted = row.end_date
      ? new Date(row.end_date).toLocaleDateString('en-GB', {
          day: '2-digit',
          month: 'short',
          year: 'numeric',
        })
      : 'One Day Pass';

    return {
      serial: row.list_sl == null ? Number(row.serial_no) || 0 : Number(row.list_sl),
      listSl: row.list_sl == null ? undefined : Number(row.list_sl),
      serialNo: Number(row.serial_no) || 0,
      token: row.token,
      invoiceNo: row.invoice_no || undefined,
      slot: row.assigned_slot || 'Dynamic',
      floor: row.assigned_floor_name || undefined,
      zone: row.assigned_zone_name || undefined,
      name: row.customer_name,
      // PC team decision (caf0b08): the QR pass shows the full customer mobile.
      mobile: row.mobile_number,
      vehicle: row.vehicle_number,
      type: row.vehicle_type,
      model: row.vehicle_model || undefined,
      pkg: row.package_type,
      status: row.status,
      approvedBy:
        this.formatApprovedBy(row.approved_by_name, row.approved_by_role) ||
        'Smart Parking System',
      startDate: row.start_date
        ? new Date(row.start_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
        : undefined,
      endDate: row.package_type === 'Monthly' ? endFormatted : undefined,
      validity: row.package_type === 'Monthly' ? endFormatted : 'One Day Pass',
      amount: Number(row.package_price) || 0,
      payment: row.payment_method || 'Cash',
      date: new Date(row.start_date || row.created_at).toLocaleString('en-GB', {
        hour12: true,
      }),
    };
  }
}
