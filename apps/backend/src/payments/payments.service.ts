import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type { PageQuery } from '../common/pagination';
import {
  PaymentsRepository,
  type DbPaymentRow,
  type PaymentListFilter,
} from './payments.repository';

export interface PaymentRecord {
  id: string;
  registrationId: string;
  ownerId: string;
  token: string;
  customerName: string;
  mobileNumber: string;
  vehicleNumber: string;
  vehicleType: string;
  packageType: 'Daily' | 'Monthly';
  amount: number;
  paymentMethod: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
  transactionId?: string;
  paymentStatus: 'Paid' | 'Failed' | 'Refunded';
  paidAt: string;
  paidAtIso: string;
  createdAt: string;
}

export interface PaymentSummary {
  totalCash: number;
  totalBkash: number;
  totalNagad: number;
  totalRocket: number;
  totalCollection: number;
  todayCash: number;
  todayBkash: number;
  todayNagad: number;
  todayRocket: number;
  todayCollection: number;
  todayGrossCollection: number;
  todayRefundTotal: number;
  totalRefundTotal: number;
}

@Injectable()
export class PaymentsService {
  constructor(private readonly paymentsRepo: PaymentsRepository) {}

  private mapRow(row: DbPaymentRow): PaymentRecord {
    const paidDate = new Date(row.paid_at);
    const paidIso = paidDate.toISOString();
    return {
      id: row.id,
      registrationId: row.registration_id,
      ownerId: row.owner_id,
      token: row.token,
      customerName: row.customer_name,
      mobileNumber: row.mobile_number || '',
      vehicleNumber: row.vehicle_number,
      vehicleType: row.vehicle_type || 'Car',
      packageType: row.package_type,
      amount: Number(row.amount) || 0,
      paymentMethod: row.payment_method,
      transactionId: row.transaction_id || undefined,
      paymentStatus: row.payment_status,
      paidAt: paidIso,
      paidAtIso: paidIso,
      createdAt: paidDate.toLocaleString('en-GB', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      }),
    };
  }

  // Ridoy rule: Today Collection never changes for a refund; Total Collection is net of completed refunds.
  private computeSummary(
    methodTotals: Array<{ payment_method: string; total_paid: string; today_paid: string }>,
    refundTotals: Array<{ payment_method: string; total_refunded: string; today_refunded: string }> = []
  ): PaymentSummary {
    const paidFor = (method: string, today: boolean) =>
      Number(
        methodTotals.find(
          (r) => r.payment_method.toLowerCase() === method.toLowerCase()
        )?.[today ? 'today_paid' : 'total_paid'] || 0
      );
    const refundFor = (method: string, today: boolean) =>
      Number(
        refundTotals.find(
          (r) => r.payment_method.toLowerCase() === method.toLowerCase()
        )?.[today ? 'today_refunded' : 'total_refunded'] || 0
      );
    const net = (method: string, today: boolean) =>
      paidFor(method, today) - refundFor(method, today);

    const totalCash = net('Cash', false);
    const totalBkash = net('bKash', false);
    const totalNagad = net('Nagad', false);
    const totalRocket = net('Rocket', false);
    const todayCash = paidFor('Cash', true);
    const todayBkash = paidFor('bKash', true);
    const todayNagad = paidFor('Nagad', true);
    const todayRocket = paidFor('Rocket', true);

    const todayGrossCollection =
      paidFor('Cash', true) + paidFor('bKash', true) +
      paidFor('Nagad', true) + paidFor('Rocket', true);
    const todayRefundTotal =
      refundFor('Cash', true) + refundFor('bKash', true) +
      refundFor('Nagad', true) + refundFor('Rocket', true);
    const totalRefundTotal =
      refundFor('Cash', false) + refundFor('bKash', false) +
      refundFor('Nagad', false) + refundFor('Rocket', false);
    return {
      totalCash,
      totalBkash,
      totalNagad,
      totalRocket,
      totalCollection: totalCash + totalBkash + totalNagad + totalRocket,
      todayCash,
      todayBkash,
      todayNagad,
      todayRocket,
      todayCollection: todayGrossCollection,
      todayGrossCollection,
      todayRefundTotal,
      totalRefundTotal,
    };
  }

  // One page of payments plus the full total; the summary always covers the whole owner scope.
  async findAll(
    caller: AuthUser,
    page: PageQuery = { limit: 100, offset: 0 },
    filter: PaymentListFilter = {},
  ): Promise<{
    payments: PaymentRecord[];
    total: number;
    limit: number;
    offset: number;
    summary: PaymentSummary;
  }> {
    const [rows, total, methodTotals, refundTotals] = await Promise.all([
      this.paymentsRepo.findPageForUser(caller, page.limit, page.offset, filter),
      this.paymentsRepo.countForUser(caller, filter),
      this.paymentsRepo.paymentMethodTotals(caller),
      this.paymentsRepo.completedRefundTotals(caller),
    ]);
    return {
      payments: rows.map((row) => this.mapRow(row)),
      total,
      limit: page.limit,
      offset: page.offset,
      summary: this.computeSummary(methodTotals, refundTotals),
    };
  }
}
