import { ForbiddenException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { AuthUser } from '../common/guards/jwt-auth.guard';

export interface DbPaymentRow {
  id: string;
  registration_id: string;
  owner_id: string;
  token: string;
  customer_name: string;
  vehicle_number: string;
  package_type: 'Daily' | 'Monthly';
  amount: string | number;
  payment_method: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
  transaction_id: string | null;
  payment_status: 'Paid' | 'Failed' | 'Refunded';
  collected_by: string | null;
  paid_at: Date | string;
  vehicle_type?: string | null;
  mobile_number?: string | null;
}

export interface PaymentListFilter {
  search?: string;
  paymentMethod?: string;
  vehicleType?: string;
}

@Injectable()
export class PaymentsRepository {
  constructor(private readonly db: DatabaseService) {}

  // One owner scope for list, count and totals, so paging can never widen what a caller sees.
  private scope(caller: AuthUser): { where: string; params: unknown[] } {
    // Super-admin scope is every real owner, matching dashboard and records totals.
    if (caller.role === 'super-admin') {
      return { where: "WHERE p.owner_id IN (SELECT id FROM users WHERE role = 'owner')", params: [] };
    }
    // Staff without an owner are rejected instead of silently scoping to themselves.
    if (caller.role !== 'owner' && !caller.ownerId) {
      throw new ForbiddenException('Your account has no owner assigned, so payments are blocked.');
    }
    return {
      where: 'WHERE p.owner_id = $1',
      params: [caller.role === 'owner' ? caller.sub : caller.ownerId],
    };
  }

  // List filters run in the database on top of the owner scope; totals stay whole-scope.
  private filteredScope(
    caller: AuthUser,
    filter: PaymentListFilter = {},
  ): { where: string; params: unknown[] } {
    const base = this.scope(caller);
    const clauses: string[] = base.where ? [base.where.replace(/^WHERE /, '')] : [];
    const params = [...base.params];
    const add = (clause: string, value: unknown) => {
      params.push(value);
      clauses.push(clause.replace('?', `$${params.length}`));
    };
    if (filter.paymentMethod) add('p.payment_method = ?', filter.paymentMethod);
    if (filter.vehicleType) {
      params.push(filter.vehicleType);
      const n = `$${params.length}`;
      clauses.push(
        `(LOWER(COALESCE(r.vehicle_type, '')) = LOWER(${n})` +
          ` OR LOWER(COALESCE(r.other_type_detail, '')) = LOWER(${n}))`,
      );
    }
    if (filter.search) {
      const like = `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
      params.push(like);
      const n = `$${params.length}`;
      clauses.push(
        `(p.customer_name ILIKE ${n} ESCAPE '\\' OR p.vehicle_number ILIKE ${n} ESCAPE '\\'` +
          ` OR p.token ILIKE ${n} ESCAPE '\\' OR COALESCE(p.transaction_id, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.mobile_number, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(r.other_type_detail, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR p.id::text ILIKE ${n} ESCAPE '\\')`,
      );
    }
    return {
      where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  async findPageForUser(
    caller: AuthUser,
    limit = 100,
    offset = 0,
    filter: PaymentListFilter = {},
  ): Promise<DbPaymentRow[]> {
    const scope = this.filteredScope(caller, filter);
    const res = await this.db.query<DbPaymentRow>(
      `SELECT p.*, r.vehicle_type, r.mobile_number
         FROM payments p
         LEFT JOIN registrations r ON r.id = p.registration_id
         ${scope.where}
        ORDER BY p.paid_at DESC
        LIMIT $${scope.params.length + 1} OFFSET $${scope.params.length + 2}`,
      [...scope.params, limit, offset],
    );
    return res.rows;
  }

  async countForUser(
    caller: AuthUser,
    filter: PaymentListFilter = {},
  ): Promise<number> {
    const scope = this.filteredScope(caller, filter);
    const res = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM payments p
         LEFT JOIN registrations r ON r.id = p.registration_id ${scope.where}`,
      scope.params,
    );
    return Number(res.rows[0]?.total || 0);
  }

  // Collection totals come from the whole scope in SQL, never from whichever page was loaded.
  async paymentMethodTotals(caller: AuthUser): Promise<Array<{
    payment_method: string;
    total_paid: string;
    today_paid: string;
  }>> {
    const scope = this.scope(caller);
    // Received gross: a fully refunded payment was still received on its paid day, so Today keeps it; completed refunds net only the all-time Total below.
    const paidWhere = scope.where
      ? `${scope.where} AND p.payment_status IN ('Paid', 'Refunded')`
      : `WHERE p.payment_status IN ('Paid', 'Refunded')`;
    const res = await this.db.query<{
      payment_method: string;
      total_paid: string;
      today_paid: string;
    }>(
      `SELECT p.payment_method,
              COALESCE(SUM(p.amount), 0)::text AS total_paid,
              COALESCE(SUM(p.amount) FILTER (
                WHERE (p.paid_at AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date), 0)::text AS today_paid
         FROM payments p
         ${paidWhere}
        GROUP BY p.payment_method`,
      scope.params,
    );
    return res.rows;
  }

  // Completed refunds reduce Total Collection only; today rows feed the refund box, never Today Collection.
  async completedRefundTotals(caller: AuthUser): Promise<Array<{
    payment_method: string;
    total_refunded: string;
    today_refunded: string;
  }>> {
    const base = this.scope(caller);
    const scope = {
      where: base.where ? `AND ${base.where.replace(/^WHERE /, '')}` : '',
      params: base.params,
    };
    const res = await this.db.query<{
      payment_method: string;
      total_refunded: string;
      today_refunded: string;
    }>(
      `SELECT p.payment_method,
              COALESCE(SUM(r.refund_amount), 0)::text AS total_refunded,
              COALESCE(SUM(r.refund_amount) FILTER (
                WHERE (r.disbursed_at AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date), 0)::text AS today_refunded
         FROM refund_requests r
         JOIN payments p ON p.id = r.payment_id
        WHERE r.status = 'Completed' ${scope.where}
        GROUP BY p.payment_method`,
      scope.params
    );
    return res.rows;
  }
}
