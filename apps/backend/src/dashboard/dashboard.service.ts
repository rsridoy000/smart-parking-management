import { ForbiddenException, Injectable } from '@nestjs/common';
import { getPermissionsForRole } from '@smart-parking/shared-types';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import { ParkingService } from '../parking/parking.service';
import { PaymentsService } from '../payments/payments.service';
import { DashboardRepository } from './dashboard.repository';

export interface DashboardResponse {
  summary: {
    totalOwners: number;
    totalManagers: number;
    totalGuards: number;
    totalMembers: number;
    todayIn: number;
    todayOut: number;
    currentlyParked: number;
    todaySubscriptions: number;
    activeSubscriptions: number;
  };
  collections: {
    totalAmount: number;
    todayAmount: number;
    todayGrossAmount: number;
    todayRefundAmount: number;
    totalRefundAmount: number;
  };
  parkingStatus: {
    total: number;
    occupied: number;
    available: number;
    maintenance: number;
    reserved: number;
    occupancyPercent: number;
  };
  recentActivities: Array<{
    id: string;
    kind: 'in' | 'out' | 'subscription' | 'renew';
    icon: string;
    iconColor: string;
    message: string;
    timeAgo: string;
  }>;
  todayRecords: Array<{
    id: string;
    vehicle: string;
    ownerInitials: string;
    ownerColor: string;
    ownerName: string;
    slot: string;
    time: string;
    status: 'Parked' | 'Exited';
    type: 'Daily' | 'Monthly';
    entryToday: boolean;
    exitToday: boolean;
  }>;
  recentPayments: Array<{
    id: string;
    customerName: string;
    vehicleNumber: string;
    packageType: 'Daily' | 'Monthly';
    amount: number;
    paymentMethod: string;
    date: string;
  }>;
}

@Injectable()
export class DashboardService {
  constructor(
    private readonly dashboardRepo: DashboardRepository,
    private readonly paymentsService: PaymentsService,
    private readonly parkingService: ParkingService,
  ) {}

  private formatTimeAgo(dateVal: Date | string): string {
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return 'Just now';
    const diffSec = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
    if (diffSec < 60) return 'Just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin} min ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr} hr ago`;
    return d.toLocaleDateString('en-GB');
  }

  async getDashboard(caller: AuthUser): Promise<DashboardResponse> {
    // Dashboard scope: super-admin sees all owners; everyone else sees only their owner's data.
    const isSuperAdmin = caller.role === 'super-admin';
    const ownerId = isSuperAdmin
      ? null
      : caller.role === 'owner'
        ? caller.sub
        : caller.ownerId || (await this.dashboardRepo.resolveOwnerId(caller.sub));
    if (!isSuperAdmin && !ownerId) {
      throw new ForbiddenException('Your account has no owner assigned, so the dashboard is blocked.');
    }
    // No payments.view means no money anywhere below: collections, recent payments and activity text.
    const canViewPayments = getPermissionsForRole(caller.role).includes('payments.view');

    const [uc, rc, ec, zoneStats, allocStats, parkingSummary, todayRows, activityRows, paymentData] =
      await Promise.all([
        this.dashboardRepo.getUserCounts(ownerId),
        this.dashboardRepo.getRegistrationCounts(ownerId),
        this.dashboardRepo.getEntryExitCounts(ownerId),
        this.dashboardRepo.getParkingZoneStats(ownerId),
        this.dashboardRepo.getSlotAllocationStats(ownerId),
        // Reserved is the parking area tail reservation, so the circle and box match that page for this caller.
        this.parkingService.findSummary(caller),
        this.dashboardRepo.getTodayRecords(ownerId),
        this.dashboardRepo.getRecentActivities(ownerId),
        // Reuse PaymentsService so Dashboard & Payment History share totals; guards never load payments at all.
        canViewPayments
          ? this.paymentsService.findAll(caller, { limit: 5, offset: 0 })
          : Promise.resolve({
              payments: [],
              total: 0,
              limit: 5,
              offset: 0,
              summary: {
                totalCollection: 0,
                todayCollection: 0,
                todayGrossCollection: 0,
                todayRefundTotal: 0,
                totalRefundTotal: 0,
              },
            }),
      ]);

    const totalSlotsDb = Number(zoneStats?.total_slots || 0);
    const currentlyParked = Number(ec?.currently_parked || 0);
    // Occupied units match the parking area; Currently Parked stays the vehicle count.
    const occupied = Number(allocStats?.occupied_alloc || 0);
    const reserved = Number(parkingSummary?.overallStats?.packageUnits || 0);
    // Maintenance zones already count their units; allocation maintenance adds only other zones.
    const maintenance =
      Number(zoneStats?.maintenance_slots || 0) +
      Number(allocStats?.maintenance_alloc || 0);
    // Available is the parking area Free count itself, so both pages always show one number.
    const available = parkingSummary?.overallStats?.availableUnits == null
      ? Math.max(0, totalSlotsDb - occupied - reserved - maintenance)
      : Number(parkingSummary.overallStats.availableUnits);
    const occupancyPercent = totalSlotsDb > 0
      ? Math.min(100, Math.round((occupied / totalSlotsDb) * 100))
      : 0;

    const avatarColors = ['#0891b2', '#10b981', '#8b5cf6', '#d97706', '#ec4899'];

    return {
      summary: {
        // Owner total is super-admin only; other roles get 0 so the response shape stays numeric.
        totalOwners: isSuperAdmin ? Number(uc?.owners || 0) : 0,
        totalManagers: Number(uc?.managers || 0),
        totalGuards: Number(uc?.guards || 0),
        totalMembers: Number(rc?.total_members || 0),
        todayIn: Number(ec?.today_in || 0),
        todayOut: Number(ec?.today_out || 0),
        currentlyParked,
        todaySubscriptions: Number(rc?.today_subs || 0),
        activeSubscriptions: Number(rc?.active_subs || 0),
      },
      collections: {
        totalAmount: paymentData.summary.totalCollection,
        // Today amount is today's received payments; refunds reduce Total and show in the refund box only.
        todayAmount: paymentData.summary.todayCollection,
        todayGrossAmount: paymentData.summary.todayGrossCollection,
        todayRefundAmount: paymentData.summary.todayRefundTotal,
        totalRefundAmount: paymentData.summary.totalRefundTotal,
      },
      parkingStatus: {
        total: totalSlotsDb,
        occupied,
        available,
        maintenance,
        reserved,
        occupancyPercent,
      },
      recentActivities: activityRows.map((a) => {
        const slot = a.slot_code ? ` · Slot ${a.slot_code}` : '';
        const paid = canViewPayments && Number(a.amount || 0) > 0
          ? ` · ${a.payment_method || 'Cash'} · ৳${new Intl.NumberFormat('en-IN').format(Number(a.amount))}`
          : '';
        const days = a.duration_days ? ` (${a.duration_days} days)` : '';
        const detail =
          a.kind === 'out'
            ? `Checked Out${slot}`
            : a.kind === 'subscription'
              ? `New ${a.package_type} Subscription${days}${paid}`
              : a.kind === 'renew'
                ? `${a.package_type} Pass Renewed${days}${paid}`
                : `Checked In${slot}`;
        return {
          id: a.id,
          kind: a.kind,
          icon:
            a.kind === 'out'
              ? 'logout'
              : a.kind === 'subscription'
                ? 'workspace_premium'
                : a.kind === 'renew'
                  ? 'autorenew'
                  : 'login',
          iconColor:
            a.kind === 'out'
              ? '#ef4444'
              : a.kind === 'subscription'
                ? '#d97706'
                : a.kind === 'renew'
                  ? '#7c3aed'
                  : '#10b981',
          message: `${a.token} · ${a.customer_name} · ${a.vehicle_number} — ${detail}`,
          timeAgo: this.formatTimeAgo(a.event_time),
        };
      }),
      todayRecords: todayRows.map((r, idx) => {
        const name = (r.customer_name || 'G').trim();
        return {
          id: r.id,
          vehicle: r.vehicle_number,
          ownerInitials: name.slice(0, 2).toUpperCase(),
          ownerColor: avatarColors[idx % avatarColors.length],
          ownerName: name,
          slot: r.slot_code || 'Dynamic',
          // Exited rows show exit time so the Today Out list reads correctly.
          time: new Date(
            r.status === 'Exited' && r.exit_time ? r.exit_time : r.entry_time,
          ).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit', hour12: true, timeZone: 'Asia/Dhaka',
          }),
          status: r.status,
          type: r.package_type,
          entryToday: !!r.entry_today,
          exitToday: !!r.exit_today,
        };
      }),
      recentPayments: paymentData.payments.slice(0, 5).map((p) => ({
        id: p.id,
        customerName: p.customerName,
        vehicleNumber: p.vehicleNumber,
        packageType: p.packageType,
        amount: p.amount,
        paymentMethod: p.paymentMethod,
        date: new Date(p.paidAt).toLocaleString('en-GB', { timeZone: 'Asia/Dhaka' }),
      })),
    };
  }
}
