import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

export type RefundDbStatus = 'Pending' | 'Approved' | 'Rejected' | 'Completed';

export interface RefundRow {
  id: string;
  payment_id: string;
  registration_id: string;
  owner_id: string;
  refund_amount: string | number;
  reason: string;
  status: RefundDbStatus;
  refund_method: string | null;
  payout_number: string | null;
  admin_notes: string | null;
  requested_by: string;
  approved_by: string | null;
  reviewed_at: Date | string | null;
  disbursed_by: string | null;
  disbursed_at: Date | string | null;
  disbursal_trx_id: string | null;
  disbursal_notes: string | null;
  created_at: Date | string;
  requested_by_name?: string | null;
  requested_by_role?: string | null;
  approved_by_name?: string | null;
  approved_by_role?: string | null;
  disbursed_by_name?: string | null;
  disbursed_by_role?: string | null;
  payment_amount?: string | number | null;
  customer_name?: string | null;
  member_phone?: string | null;
  vehicle_number?: string | null;
  token?: string | null;
  package_type?: string | null;
  vehicle_type?: string | null;
  vehicle_model?: string | null;
  building_name?: string | null;
  serial_no?: string | number | null;
}

export interface RefundListFilter {
  search?: string;
  status?: RefundDbStatus;
}

export interface PaymentRow {
  id: string;
  registration_id: string;
  owner_id: string;
  amount: string | number;
}

// Query only; refund rules live in RefundsService.
@Injectable()
export class RefundsRepository {
  constructor(private readonly db: DatabaseService) {}

  private refundSchemaReady: Promise<void> | null = null;

  // schema.sql is not auto-run, so an older PC database can miss the refund table/columns and every request 500s; add them safely at first use.
  private ensureRefundSchema(): Promise<void> {
    if (!this.refundSchemaReady) {
      this.refundSchemaReady = (async () => {
        await this.db.query(
          `CREATE TABLE IF NOT EXISTS refund_requests (
             id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
             payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
             registration_id UUID NOT NULL REFERENCES registrations(id) ON DELETE RESTRICT,
             owner_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
             refund_amount NUMERIC(10, 2) NOT NULL CHECK (refund_amount > 0),
             reason TEXT NOT NULL,
             status VARCHAR(10) NOT NULL DEFAULT 'Pending'
               CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Completed')),
             refund_method VARCHAR(10) NOT NULL DEFAULT 'Cash'
               CHECK (refund_method IN ('Cash', 'bKash', 'Nagad', 'Rocket')),
             payout_number VARCHAR(14) NULL,
             admin_notes TEXT NULL,
             requested_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
             approved_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
             reviewed_at TIMESTAMPTZ NULL,
             disbursed_by UUID NULL REFERENCES users(id) ON DELETE SET NULL,
             disbursed_at TIMESTAMPTZ NULL,
             disbursal_trx_id VARCHAR(100) NULL,
             disbursal_notes TEXT NULL,
             created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
           )`,
        );
        await this.db.query(
          `ALTER TABLE refund_requests
             ADD COLUMN IF NOT EXISTS payment_id UUID,
             ADD COLUMN IF NOT EXISTS registration_id UUID,
             ADD COLUMN IF NOT EXISTS owner_id UUID,
             ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(10, 2),
             ADD COLUMN IF NOT EXISTS reason TEXT,
             ADD COLUMN IF NOT EXISTS status VARCHAR(10) NOT NULL DEFAULT 'Pending',
             ADD COLUMN IF NOT EXISTS refund_method VARCHAR(10) NOT NULL DEFAULT 'Cash',
             ADD COLUMN IF NOT EXISTS payout_number VARCHAR(14),
             ADD COLUMN IF NOT EXISTS admin_notes TEXT,
             ADD COLUMN IF NOT EXISTS requested_by UUID,
             ADD COLUMN IF NOT EXISTS approved_by UUID,
             ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
             ADD COLUMN IF NOT EXISTS disbursed_by UUID,
             ADD COLUMN IF NOT EXISTS disbursed_at TIMESTAMPTZ,
             ADD COLUMN IF NOT EXISTS disbursal_trx_id VARCHAR(100),
             ADD COLUMN IF NOT EXISTS disbursal_notes TEXT,
             ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
        );
        // The detail join reads these columns, so an old database missing one would save the refund and still 500 on the reply.
        await this.db.query(
          `ALTER TABLE users ADD COLUMN IF NOT EXISTS building_name VARCHAR(100)`,
        );
        await this.db.query(
          `ALTER TABLE registrations
             ADD COLUMN IF NOT EXISTS mobile_number VARCHAR(20),
             ADD COLUMN IF NOT EXISTS package_type VARCHAR(10),
             ADD COLUMN IF NOT EXISTS vehicle_type VARCHAR(40),
             ADD COLUMN IF NOT EXISTS vehicle_model VARCHAR(40)`,
        );
        await this.db.query(
          `ALTER TABLE payments
             ADD COLUMN IF NOT EXISTS customer_name VARCHAR(100),
             ADD COLUMN IF NOT EXISTS vehicle_number VARCHAR(40),
             ADD COLUMN IF NOT EXISTS token VARCHAR(30)`,
        );
        try {
          await this.db.query(
            `ALTER TABLE refund_requests DROP CONSTRAINT IF EXISTS refund_requests_status_check`,
          );
          await this.db.query(
            `ALTER TABLE refund_requests ADD CONSTRAINT refund_requests_status_check
               CHECK (status IN ('Pending', 'Approved', 'Rejected', 'Completed'))`,
          );
          await this.db.query(
            `ALTER TABLE refund_requests DROP CONSTRAINT IF EXISTS refund_requests_refund_method_check`,
          );
          await this.db.query(
            `ALTER TABLE refund_requests ADD CONSTRAINT refund_requests_refund_method_check
               CHECK (refund_method IN ('Cash', 'bKash', 'Nagad', 'Rocket'))`,
          );
        } catch {
          // Old rows with unexpected values can block the check refresh; creating a Pending request still works.
        }
        await this.db.query(
          `CREATE INDEX IF NOT EXISTS idx_refunds_owner_status ON refund_requests (owner_id, status)`,
        );
        await this.db.query(
          `CREATE INDEX IF NOT EXISTS idx_refunds_payment ON refund_requests (payment_id)`,
        );
        try {
          await this.db.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS uq_refunds_disbursal_trx
               ON refund_requests (disbursal_trx_id) WHERE disbursal_trx_id IS NOT NULL`,
          );
        } catch {
          // Old duplicate TrxIDs can block the index; the service check still blocks new duplicates.
        }
      })().catch((err) => {
        this.refundSchemaReady = null;
        throw err;
      });
    }
    return this.refundSchemaReady;
  }

  // Serial is the chronological position inside the caller's scope, so a status/search filter never renumbers a refund.
  private detailSelect(scopeAllOwners: boolean): string {
    return `
    SELECT r.*,
           (SELECT COUNT(*) FROM refund_requests r2
             WHERE ${scopeAllOwners ? 'TRUE' : 'r2.owner_id = r.owner_id'}
               AND (r2.created_at < r.created_at
                    OR (r2.created_at = r.created_at AND r2.id <= r.id))) AS serial_no,
           req.full_name AS requested_by_name, req.role AS requested_by_role,
           appr.full_name AS approved_by_name, appr.role AS approved_by_role,
           disb.full_name AS disbursed_by_name, disb.role AS disbursed_by_role,
           own.building_name,
           p.amount AS payment_amount, p.customer_name, p.vehicle_number, p.token,
           reg.mobile_number AS member_phone, reg.package_type,
           reg.vehicle_type, reg.vehicle_model
    FROM refund_requests r
    LEFT JOIN users req ON req.id = r.requested_by
    LEFT JOIN users appr ON appr.id = r.approved_by
    LEFT JOIN users disb ON disb.id = r.disbursed_by
    LEFT JOIN users own ON own.id = r.owner_id
    LEFT JOIN payments p ON p.id = r.payment_id
    LEFT JOIN registrations reg ON reg.id = r.registration_id`;
  }

  // One shared filter WHERE for the refund list and its total, inside the owner scope.
  private listFilter(
    scopeOwnerId: string | null,
    filter: RefundListFilter = {},
  ): { where: string; params: unknown[] } {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (scopeOwnerId) {
      params.push(scopeOwnerId);
      clauses.push(`r.owner_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      clauses.push(`r.status = $${params.length}`);
    }
    if (filter.search) {
      const like = `%${filter.search.replace(/[\\%_]/g, '\\$&')}%`;
      params.push(like);
      const n = `$${params.length}`;
      clauses.push(
        `(COALESCE(p.customer_name, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(reg.mobile_number, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(p.vehicle_number, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(p.token, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(reg.package_type, '') ILIKE ${n} ESCAPE '\\'` +
          ` OR r.reason ILIKE ${n} ESCAPE '\\'` +
          ` OR COALESCE(req.full_name, '') ILIKE ${n} ESCAPE '\\')`,
      );
    }
    return {
      where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '',
      params,
    };
  }

  async findAllForOwner(
    scopeOwnerId: string | null,
    limit = 100,
    offset = 0,
    filter: RefundListFilter = {},
  ): Promise<RefundRow[]> {
    await this.ensureRefundSchema();
    const { where, params } = this.listFilter(scopeOwnerId, filter);
    const res = await this.db.query<RefundRow>(
      `${this.detailSelect(scopeOwnerId === null)} ${where} ORDER BY r.created_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    return res.rows;
  }

  // Full scoped total beside the page, with the same filter as the list.
  async countForOwner(
    scopeOwnerId: string | null,
    filter: RefundListFilter = {},
  ): Promise<number> {
    await this.ensureRefundSchema();
    const { where, params } = this.listFilter(scopeOwnerId, filter);
    const res = await this.db.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
         FROM refund_requests r
         LEFT JOIN users req ON req.id = r.requested_by
         LEFT JOIN payments p ON p.id = r.payment_id
         LEFT JOIN registrations reg ON reg.id = r.registration_id
         ${where}`,
      params,
    );
    return Number(res.rows[0]?.total || 0);
  }

  // KPI summary from the whole owner scope: completed payout total plus status/today counts, never the loaded page.
  async summaryForOwner(scopeOwnerId: string | null): Promise<{
    totalRefundAmount: number;
    totalCount: number;
    todayCount: number;
    pendingCount: number;
    approvedCount: number;
    completedCount: number;
    rejectedCount: number;
  }> {
    await this.ensureRefundSchema();
    const res = await this.db.query<{
      total_refund_amount: string | null;
      total_count: string;
      today_count: string;
      pending_count: string;
      approved_count: string;
      completed_count: string;
      rejected_count: string;
    }>(
      `SELECT COALESCE(SUM(refund_amount) FILTER (WHERE status = 'Completed'), 0)::text AS total_refund_amount,
              COUNT(*)::text AS total_count,
              COUNT(*) FILTER (
                WHERE (created_at AT TIME ZONE 'Asia/Dhaka')::date = (now() AT TIME ZONE 'Asia/Dhaka')::date)::text AS today_count,
              COUNT(*) FILTER (WHERE status = 'Pending')::text AS pending_count,
              COUNT(*) FILTER (WHERE status = 'Approved')::text AS approved_count,
              COUNT(*) FILTER (WHERE status = 'Completed')::text AS completed_count,
              COUNT(*) FILTER (WHERE status = 'Rejected')::text AS rejected_count
         FROM refund_requests
        WHERE ($1::uuid IS NULL OR owner_id = $1)`,
      [scopeOwnerId],
    );
    const row = res.rows[0];
    return {
      totalRefundAmount: Number(row?.total_refund_amount || 0),
      totalCount: Number(row?.total_count || 0),
      todayCount: Number(row?.today_count || 0),
      pendingCount: Number(row?.pending_count || 0),
      approvedCount: Number(row?.approved_count || 0),
      completedCount: Number(row?.completed_count || 0),
      rejectedCount: Number(row?.rejected_count || 0),
    };
  }

  async findDetailById(id: string, scopeAllOwners = false): Promise<RefundRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<RefundRow>(
      `${this.detailSelect(scopeAllOwners)} WHERE r.id = $1 LIMIT 1`,
      [id],
    );
    return res.rows[0] ?? null;
  }

  async findPaymentById(paymentId: string): Promise<PaymentRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<PaymentRow>(
      'SELECT id, registration_id, owner_id, amount FROM payments WHERE id = $1 LIMIT 1',
      [paymentId],
    );
    return res.rows[0] ?? null;
  }

  async findLatestPaymentByRegistrationId(registrationId: string): Promise<PaymentRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<PaymentRow>(
      `SELECT id, registration_id, owner_id, amount FROM payments
       WHERE registration_id = $1 ORDER BY paid_at DESC LIMIT 1`,
      [registrationId],
    );
    return res.rows[0] ?? null;
  }

  // Pending, Approved and Completed all reserve money, so their sum caps any new request.
  async sumReservedByPaymentId(paymentId: string): Promise<number> {
    await this.ensureRefundSchema();
    const res = await this.db.query<{ total: string | null }>(
      `SELECT COALESCE(SUM(refund_amount), 0)::text AS total FROM refund_requests
       WHERE payment_id = $1 AND status IN ('Pending', 'Approved', 'Completed')`,
      [paymentId],
    );
    return Number(res.rows[0]?.total || 0);
  }

  async insert(params: {
    paymentId: string;
    registrationId: string;
    ownerId: string;
    amount: number;
    reason: string;
    refundMethod: string;
    payoutNumber: string | null;
    requestedBy: string;
  }): Promise<RefundRow> {
    await this.ensureRefundSchema();
    const res = await this.db.query<RefundRow>(
      `INSERT INTO refund_requests
         (payment_id, registration_id, owner_id, refund_amount, reason, status,
          refund_method, payout_number, requested_by)
       VALUES ($1, $2, $3, $4, $5, 'Pending', $6, $7, $8)
       RETURNING *`,
      [
        params.paymentId,
        params.registrationId,
        params.ownerId,
        params.amount,
        params.reason,
        params.refundMethod,
        params.payoutNumber,
        params.requestedBy,
      ],
    );
    return res.rows[0];
  }

  async findByDisbursalTrxId(trxId: string, excludeId: string): Promise<RefundRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<RefundRow>(
      'SELECT * FROM refund_requests WHERE disbursal_trx_id = $1 AND id <> $2 LIMIT 1',
      [trxId, excludeId],
    );
    return res.rows[0] ?? null;
  }

  async findById(id: string): Promise<RefundRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<RefundRow>(
      'SELECT * FROM refund_requests WHERE id = $1 LIMIT 1',
      [id],
    );
    return res.rows[0] ?? null;
  }

  // Approve/reject is one atomic transition: only a Pending row changes, so double-approve is impossible.
  async decidePending(
    id: string,
    status: 'Approved' | 'Rejected',
    approvedBy: string,
    adminNotes: string | null,
  ): Promise<RefundRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<RefundRow>(
      `UPDATE refund_requests
       SET status = $2, approved_by = $3, reviewed_at = NOW(), admin_notes = $4
       WHERE id = $1 AND status = 'Pending'
       RETURNING *`,
      [id, status, approvedBy, adminNotes],
    );
    return res.rows[0] ?? null;
  }

  // Payout is one atomic transition: only an Approved row can be paid, never twice.
  async payoutApproved(
    id: string,
    disbursedBy: string,
    trxId: string | null,
    notes: string | null,
  ): Promise<RefundRow | null> {
    await this.ensureRefundSchema();
    const res = await this.db.query<RefundRow>(
      `UPDATE refund_requests
       SET status = 'Completed', disbursed_by = $2, disbursed_at = NOW(),
           disbursal_trx_id = $3, disbursal_notes = $4
       WHERE id = $1 AND status = 'Approved'
       RETURNING *`,
      [id, disbursedBy, trxId, notes],
    );
    return res.rows[0] ?? null;
  }

  // Cap check and insert share one transaction with the payment row locked, so concurrent requests cannot over-reserve.
  async insertWithCapLock(params: {
    paymentId: string;
    registrationId: string;
    ownerId: string;
    amount: number;
    reason: string;
    refundMethod: string;
    payoutNumber: string | null;
    requestedBy: string;
  }): Promise<{ refund: RefundRow } | { remaining: number }> {
    await this.ensureRefundSchema();
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const paymentRes = await client.query<PaymentRow>(
        'SELECT id, registration_id, owner_id, amount FROM payments WHERE id = $1 LIMIT 1 FOR UPDATE',
        [params.paymentId],
      );
      const payment = paymentRes.rows[0];
      if (!payment) {
        await client.query('ROLLBACK');
        return { remaining: 0 };
      }
      const reservedRes = await client.query<{ total: string | null }>(
        `SELECT COALESCE(SUM(refund_amount), 0)::text AS total FROM refund_requests
         WHERE payment_id = $1 AND status IN ('Pending', 'Approved', 'Completed')`,
        [params.paymentId],
      );
      const remaining = Number(payment.amount) - Number(reservedRes.rows[0]?.total || 0);
      if (params.amount > remaining) {
        await client.query('ROLLBACK');
        return { remaining };
      }
      const res = await client.query<RefundRow>(
        `INSERT INTO refund_requests
           (payment_id, registration_id, owner_id, refund_amount, reason, status,
            refund_method, payout_number, requested_by)
         VALUES ($1, $2, $3, $4, $5, 'Pending', $6, $7, $8)
         RETURNING *`,
        [
          payment.id,
          payment.registration_id,
          payment.owner_id,
          params.amount,
          params.reason,
          params.refundMethod,
          params.payoutNumber,
          params.requestedBy,
        ],
      );
      await client.query('COMMIT');
      return { refund: res.rows[0] };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  // Payout, payment status and subscription exit commit together; only a full current-period refund ends the pass.
  async payoutWithSideEffects(
    id: string,
    disbursedBy: string,
    trxId: string | null,
    notes: string | null,
  ): Promise<RefundRow | null> {
    await this.ensureRefundSchema();
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      const refundRes = await client.query<RefundRow>(
        'SELECT * FROM refund_requests WHERE id = $1 LIMIT 1 FOR UPDATE',
        [id],
      );
      const refund = refundRes.rows[0];
      if (!refund || refund.status !== 'Approved') {
        await client.query('ROLLBACK');
        return null;
      }
      const updatedRes = await client.query<RefundRow>(
        `UPDATE refund_requests
         SET status = 'Completed', disbursed_by = $2, disbursed_at = NOW(),
             disbursal_trx_id = $3, disbursal_notes = $4
         WHERE id = $1 AND status = 'Approved'
         RETURNING *`,
        [id, disbursedBy, trxId, notes],
      );
      const updated = updatedRes.rows[0];

      const totalsRes = await client.query<{
        paid: string; refunded: string; has_later_payment: boolean;
      }>(
        `SELECT p.amount::text AS paid,
                COALESCE((SELECT SUM(refund_amount) FROM refund_requests
                           WHERE payment_id = p.id AND status = 'Completed'), 0)::text AS refunded,
                EXISTS (SELECT 1 FROM payments later
                         WHERE later.registration_id = p.registration_id
                           AND later.id <> p.id
                           AND later.payment_status IN ('Paid', 'Refunded')
                           AND (later.paid_at > p.paid_at
                                OR (later.paid_at = p.paid_at AND later.id > p.id))) AS has_later_payment
           FROM payments p WHERE p.id = $1 LIMIT 1 FOR UPDATE OF p`,
        [refund.payment_id],
      );
      const paid = Number(totalsRes.rows[0]?.paid || 0);
      const refunded = Number(totalsRes.rows[0]?.refunded || 0);
      const fullyRefunded = paid > 0 && refunded >= paid;
      if (fullyRefunded) {
        await client.query(
          `UPDATE payments SET payment_status = 'Refunded' WHERE id = $1`,
          [refund.payment_id],
        );
      }
      // Only a full refund of the current period ends the pass; partial or old-payment refunds keep it running.
      const endsPass = fullyRefunded && !totalsRes.rows[0]?.has_later_payment;
      if (endsPass) {
        const regRes = await client.query<{
          owner_id: string;
          token: string;
        }>(
          `UPDATE registrations SET status = 'Exited', assigned_slot = NULL
            WHERE id = $1 AND status NOT IN ('Exited', 'Cancelled')
            RETURNING owner_id, token`,
          [refund.registration_id],
        );
        const reg = regRes.rows[0];
        if (reg) {
          await client.query(
            `UPDATE slot_allocations SET status = 'RELEASED', released_at = NOW()
              WHERE owner_id = $2 AND status IN ('OCCUPIED', 'RESERVED')
                AND (registration_id = $1
                     OR (registration_id IS NULL AND token IS NOT NULL AND token <> ''
                         AND $3::text IS NOT NULL AND UPPER(token) = UPPER($3)))`,
            [refund.registration_id, reg.owner_id, reg.token],
          );
        } else {
          await client.query(
            `UPDATE slot_allocations SET status = 'RELEASED', released_at = NOW()
              WHERE registration_id = $1 AND status IN ('OCCUPIED', 'RESERVED')`,
            [refund.registration_id],
          );
        }
        await client.query(
          `UPDATE entry_exit_logs SET status = 'Exited', exit_time = NOW(), exit_by = $2
            WHERE registration_id = $1 AND status = 'Parked'`,
          [refund.registration_id, disbursedBy],
        );
      }
      await client.query('COMMIT');
      return updated;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}
