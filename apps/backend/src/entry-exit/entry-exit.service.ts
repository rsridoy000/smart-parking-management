import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { getPermissionsForRole } from '@smart-parking/shared-types';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type { EntryExitDto } from './entry-exit.controller';
import {
  EntryExitRepository,
  type DbEntryExitRow,
  type EntryExitLogFilter,
} from './entry-exit.repository';

export interface EntryExitListQuery {
  search?: string;
  vehicleType?: string;
  packageType?: string;
  status?: string;
  startDate?: string;
  endDate?: string;
}

export interface EntryExitRecord {
  id: string;
  registrationId: string | null;
  token: string;
  vehicleNumber: string;
  vehicleType: string;
  packageType: 'Daily' | 'Monthly';
  customerName: string | null;
  mobileNumber: string | null;
  floorName: string | null;
  zoneName: string | null;
  serialNo?: number;
  slotCode: string | null;
  entryTime: string;
  exitTime: string | null;
  status: 'Parked' | 'Exited';
  amount: number;
}

// Gate rules only; every query lives in EntryExitRepository.
@Injectable()
export class EntryExitService {
  constructor(private readonly entryExitRepo: EntryExitRepository) {}

  // Amount is money data: without payments.view it leaves the backend as 0, never the real price.
  private mapRow(row: DbEntryExitRow, canViewPayments = true): EntryExitRecord {
    return {
      id: row.id,
      registrationId: row.registration_id,
      token: row.token,
      vehicleNumber: row.vehicle_number,
      vehicleType: row.vehicle_type,
      packageType: row.package_type,
      customerName: row.customer_name,
      mobileNumber: row.mobile_number,
      floorName: row.floor_name,
      zoneName: row.zone_name,
      serialNo: row.serial_no != null ? Number(row.serial_no) : undefined,
      slotCode: row.slot_code,
      entryTime: new Date(row.entry_time).toISOString(),
      exitTime: row.exit_time ? new Date(row.exit_time).toISOString() : null,
      status: row.status,
      amount: canViewPayments ? Number(row.amount) || 0 : 0,
    };
  }

  // Only known filter values reach the query; anything else means no filter on that field.
  private cleanFilter(query: EntryExitListQuery = {}): EntryExitLogFilter {
    // Only a real calendar day reaches Postgres, so an impossible date can never 500 the records list.
    const date = (value?: string) => {
      const v = value?.trim();
      if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
      const [y, m, d] = v.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
        ? v
        : undefined;
    };
    const text = (value?: string, max = 80) => value?.trim().slice(0, max) || undefined;
    let startDate = date(query.startDate);
    let endDate = date(query.endDate);
    // A reversed range is the same Asia/Dhaka days; swap it instead of returning zero records.
    if (startDate && endDate && startDate > endDate) [startDate, endDate] = [endDate, startDate];
    return {
      search: text(query.search),
      vehicleType: text(query.vehicleType, 40),
      packageType:
        query.packageType === 'Daily' || query.packageType === 'Monthly'
          ? query.packageType
          : undefined,
      status:
        query.status === 'Parked' || query.status === 'Exited' ? query.status : undefined,
      startDate,
      endDate,
    };
  }

  // One payload feeds the gate page, records page and today cards; records filter in the DB.
  async list(
    caller: AuthUser,
    limitInput?: string,
    offsetInput?: string,
    query: EntryExitListQuery = {},
  ) {
    const limit = Math.min(5000, Math.max(1, Math.floor(Number(limitInput)) || 1000));
    const offset = Math.max(0, Math.floor(Number(offsetInput)) || 0);
    const filter = this.cleanFilter(query);
    const canViewPayments = getPermissionsForRole(caller.role).includes('payments.view');
    const ownerId = await this.entryExitRepo.resolveOwnerId(caller);
    const [rows, parkedRows, todayRows, summary, total, collection, todayCollection] = await Promise.all([
      this.entryExitRepo.listLogs(ownerId, limit, offset, filter),
      // Parked and today rows load in full so paging can never hide them from the gate page.
      this.entryExitRepo.listParkedLogs(ownerId),
      this.entryExitRepo.listTodayLogs(ownerId),
      this.entryExitRepo.getSummary(ownerId),
      this.entryExitRepo.countLogs(ownerId, filter),
      // No payments.view: both collection totals stay 0 and the money queries never run.
      canViewPayments
        ? this.entryExitRepo.filteredCollection(ownerId, filter)
        : Promise.resolve(0),
      canViewPayments
        ? this.entryExitRepo.getTodayCollection(ownerId)
        : Promise.resolve(0),
    ]);
    const logs = rows.map((row) => this.mapRow(row, canViewPayments));
    return {
      activeVehicles: parkedRows.map((row) => this.mapRow(row, canViewPayments)),
      todayVehicles: todayRows.map((row) => this.mapRow(row, canViewPayments)),
      logs,
      records: logs,
      total,
      filteredCollection: collection,
      limit,
      offset,
      summary: {
        todayIn: Number(summary?.today_in || 0),
        todayOut: Number(summary?.today_out || 0),
        currentlyParked: Number(summary?.currently_parked || 0),
        todayRecords: Number(summary?.today_records || 0),
        todayDaily: Number(summary?.today_daily || 0),
        todayMonthly: Number(summary?.today_monthly || 0),
        todayCollection,
      },
    };
  }

  // Check-in needs a valid pass and no parked row; check-out needs that parked row.
  async process(dto: EntryExitDto, caller: AuthUser) {
    const canViewPayments = getPermissionsForRole(caller.role).includes('payments.view');
    const identifier = (dto.token || dto.plateNumber || '').trim().toUpperCase();
    const ownerId = await this.entryExitRepo.resolveOwnerId(caller);
    const client = await this.entryExitRepo.getClient();
    try {
      await client.query('BEGIN');
      const registration = await this.entryExitRepo.findRegistrationForGate(
        client,
        ownerId,
        identifier,
      );
      const parked = await this.entryExitRepo.findParkedLog(
        client,
        ownerId,
        identifier,
        registration?.id ?? null,
      );

      if (dto.action === 'check-in') {
        // Already inside is an error, never an automatic check-out.
        if (parked) {
          throw new ConflictException(
            `Vehicle "${parked.vehicle_number}" is already checked in (Token: ${parked.token}, Slot: ${parked.slot_code || 'Dynamic'}). Check out first, then check in again.`,
          );
        }
        if (!registration) {
          throw new NotFoundException(
            `No registration found with token or plate "${identifier}". Register the vehicle first.`,
          );
        }
        if (registration.status !== 'Active') {
          throw new ConflictException(
            `Pass for "${registration.vehicle_number}" is ${registration.status}, not Active. Renew or register again before check-in.`,
          );
        }
        if (registration.start_date && new Date(registration.start_date).getTime() > Date.now()) {
          throw new ConflictException(
            `Pass for "${registration.vehicle_number}" has not started yet. Check in on or after the start date.`,
          );
        }
        if (new Date(registration.end_date).getTime() < Date.now()) {
          throw new ConflictException(
            `Pass for "${registration.vehicle_number}" has expired. Renew before check-in.`,
          );
        }
        const slotCode = await this.entryExitRepo.validateGateSlot(
          client,
          registration,
          dto.slotId?.trim() || registration.assigned_slot || null,
        );
        const location = await this.entryExitRepo.resolveGateLocation(client, {
          ownerId: registration.owner_id,
          registrationId: registration.id,
          token: registration.token,
          slotCode,
          zoneId: dto.zoneId,
          floorName: dto.floorName,
          zoneName: dto.zoneName,
        });
        const inserted = await this.entryExitRepo.insertEntryLog(client, {
          registrationId: registration.id,
          ownerId: registration.owner_id,
          token: registration.token,
          vehicleNumber: registration.vehicle_number,
          vehicleType: registration.vehicle_type,
          packageType: registration.package_type,
          floorName: location.floorName,
          zoneName: location.zoneName,
          slotCode,
          entryBy: caller.sub,
          // Price is recorded once (first entry); repeat Monthly check-ins add 0, matching payments.
          recordAmount: (await this.entryExitRepo.hasPriorLog(client, registration.id))
            ? 0
            : Number(registration.package_price) || 0,
        });
        await this.entryExitRepo.insertAuditLog(
          client,
          caller.sub,
          'ENTRY_CHECK_IN',
          inserted.id,
          { token: inserted.token, vehicleNumber: inserted.vehicle_number },
        );
        await client.query('COMMIT');
        return {
          action: dto.action,
          record: this.mapRow(
            {
              ...inserted,
              customer_name: registration.customer_name,
              mobile_number: registration.mobile_number,
            },
            canViewPayments,
          ),
        };
      }

      // Check-out without a parked row is an error, not a silent no-op.
      if (!parked) {
        // No registration in this owner's scope (unknown or another owner's token) reads as not found, like everywhere else.
        if (!registration) {
          throw new NotFoundException(
            `No registration found with token or plate "${identifier}". Register the vehicle first.`,
          );
        }
        throw new ConflictException(
          `Vehicle "${identifier}" is not checked in, so it cannot check out. Check in first.`,
        );
      }
      const closed = await this.entryExitRepo.closeParkedLog(
        client,
        parked.id,
        caller.sub,
      );
      if (!closed) {
        throw new ConflictException(
          `Vehicle "${parked.vehicle_number}" was already checked out.`,
        );
      }
      await this.entryExitRepo.releaseSlotAllocations(
        client,
        parked.owner_id,
        parked.registration_id,
        parked.token,
        parked.vehicle_number,
      );
      // Daily pass ends at gate exit in its last day; advance-renewed days and Monthly stay Active.
      if (closed.package_type === 'Daily' && closed.registration_id) {
        await this.entryExitRepo.exitDailyRegistration(client, closed.registration_id);
      }
      await this.entryExitRepo.insertAuditLog(
        client,
        caller.sub,
        'ENTRY_CHECK_OUT',
        closed.id,
        { token: closed.token, vehicleNumber: closed.vehicle_number },
      );
      await client.query('COMMIT');
      return {
        action: dto.action,
        record: this.mapRow(
          {
            ...closed,
            customer_name: parked.customer_name,
            mobile_number: parked.mobile_number,
            amount: Number(parked.amount) || 0,
          },
          canViewPayments,
        ),
        // Receipt amount is the package amount from the backend, guard included; list amounts stay hidden.
        receiptAmount: Number(parked.amount) || 0,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      // The partial unique index is the last guard against a double check-in race.
      const code = (err as { code?: string })?.code;
      if (code === '23505') {
        throw new ConflictException(
          `Vehicle "${identifier}" is already checked in. Check out first, then check in again.`,
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
