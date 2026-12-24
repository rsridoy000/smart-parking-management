import { Component, computed, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { RoleService } from '../../core/services/role.service';
import { environment } from '../../../environments/environment';
import { NzMessageService } from 'ng-zorro-antd/message';
import { reportRefreshFailure } from '../../core/services/session-state.util';
import { msUntilNextDhakaMidnight } from '../../core/services/entry-exit.service';
import { ParkingRecord, ParkingStatusData, ActivityItem } from '../../shared/models/dashboard.model';

interface DashboardApiPayload {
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
  };
  parkingStatus: ParkingStatusData;
  recentActivities: ActivityItem[];
  todayRecords: ParkingRecord[];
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

@Component({
  selector: 'app-super-admin-dashboard',
  standalone: true,
  imports: [
    CommonModule,
    RouterLink,
  ],
  templateUrl: './super-admin-dashboard.component.html',
  styleUrl: './super-admin-dashboard.component.scss',
})
export class SuperAdminDashboardComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private roleService = inject(RoleService);
  private router = inject(Router);
  private message = inject(NzMessageService);

  currentRole = this.roleService.currentRole;
  currentUser = this.roleService.currentUser;

  private static lastGoodData: { key: string; data: DashboardApiPayload } | null = null; private dashboardData = signal<DashboardApiPayload | null>(SuperAdminDashboardComponent.lastGoodData?.key === this.cacheKey() ? SuperAdminDashboardComponent.lastGoodData.data : null); private cacheKey(): string { const u: any = this.currentUser() as any; return `${u?.id ?? u?.username ?? u?.email ?? ''}|${this.currentRole()}`; }

  // Every card hides by permission code from the shared registry, never by role list.
  canViewOwners = computed(() => this.roleService.hasPermission('users.create'));
  canViewManagers = computed(() => this.roleService.hasPermission('users.update'));
  canViewGuards = computed(() => this.roleService.hasPermission('staff.create'));
  canViewPayments = computed(() => this.roleService.hasPermission('payments.view'));
  canViewSubscriptions = computed(() => this.roleService.hasPermission('subscriptions.view'));
  // Top-row Guards/Members are the owner-level view (users.update); other guard viewers keep the KPI-row card.
  showTopGuardsCard = computed(() => this.canViewGuards() && this.roleService.hasPermission('users.update'));
  showManagerGuardsCard = computed(() => this.canViewGuards() && !this.showTopGuardsCard());
  showTopMembersCard = computed(() =>
    this.canViewSubscriptions() && this.roleService.hasPermission('users.update')
  );
  canViewEntryExit = computed(() => this.roleService.hasPermission('entry-exit.view'));
  canViewParkingSlots = computed(() => this.roleService.hasPermission('parking.slots.view'));
  showGuardActions = computed(() => this.currentRole() === 'guard');
  // Each role opens its own management section, so a card click never bounces back to the dashboard.
  managersLink = computed(() =>
    this.currentRole() === 'owner' ? '/owner/manager-management' : '/super-admin/manager-management');
  guardsLink = computed(() =>
    this.currentRole() === 'owner'
      ? '/owner/guard-management'
      : this.currentRole() === 'manager'
        ? '/manager/guard-management'
        : '/super-admin/guard-management');

  // ── REAL DATABASE COUNTS ──
  totalOwners = computed(() => this.dashboardData()?.summary.totalOwners ?? 0);
  totalManagers = computed(() => this.dashboardData()?.summary.totalManagers ?? 0);
  totalGuards = computed(() => this.dashboardData()?.summary.totalGuards ?? 0);
  totalMembers = computed(() => this.dashboardData()?.summary.totalMembers ?? 0);

  private formatTaka(val: number): string {
    return '৳' + new Intl.NumberFormat('en-IN').format(val || 0);
  }

  displayTotalCollection = computed(() =>
    this.formatTaka(this.dashboardData()?.collections.totalAmount ?? 0)
  );

  displayTodayCollection = computed(() =>
    this.formatTaka(this.dashboardData()?.collections.todayAmount ?? 0)
  );

  displayTodayIn = computed(() => this.dashboardData()?.summary.todayIn ?? 0);
  displayTodayOut = computed(() => this.dashboardData()?.summary.todayOut ?? 0);
  displayCurrentlyParked = computed(() => this.dashboardData()?.summary.currentlyParked ?? 0);
  displaySubCount = computed(() => {
    const s = this.dashboardData()?.summary;
    if (!s) return 0;
    if (this.currentRole() === 'super-admin') return s.todaySubscriptions;
    if (this.currentRole() === 'owner') return s.activeSubscriptions;
    return s.totalMembers;
  });

  // ── REAL PARKING STATUS (PostgreSQL + Parking Area Zones) ──
  parkingStatus = computed<ParkingStatusData>(() => {
    // Capacity, reserved, maintenance and occupancy are computed by the backend dashboard.
    return this.dashboardData()?.parkingStatus
      ?? { total: 0, occupied: 0, available: 0, maintenance: 0, reserved: 0, occupancyPercent: 0 };
  });

  get occupiedPercent(): number {
    return this.parkingStatus().occupancyPercent;
  }

  get safeTotalSlots(): number {
    return Math.max(1, this.parkingStatus().total);
  }

  inCardLabel = computed(() => this.currentRole() === 'guard' ? 'Today Vehicle In' : "Today's In");
  outCardLabel = computed(() => this.currentRole() === 'guard' ? 'Today Vehicle Out' : "Today's Out");
  subCardLabel = computed(() => {
    const role = this.currentRole();
    if (role === 'super-admin') return "Today's Subscription";
    if (role === 'owner') return 'Active Subscriptions';
    return 'Total Members';
  });

  parkingTitle = computed(() => {
    const role = this.currentRole();
    if (role === 'super-admin') return 'Parking Status';
    if (role === 'guard') return 'Parking Slot Overview';
    return 'Building Parking Slot Overview';
  });

  parkingSubtitleSuffix = computed(() =>
    this.currentRole() === 'super-admin' ? 'total slots' : 'total capacity'
  );

  activityTitle = computed(() => {
    const role = this.currentRole();
    if (role === 'super-admin') return 'Recent Activity';
    if (role === 'owner') return 'Recent Property Activity';
    if (role === 'manager') return 'Recent Activity Log';
    return 'Live Activity Feed';
  });

  activitySubtitle = computed(() => {
    const role = this.currentRole();
    if (role === 'super-admin') return 'Live events recorded across all stations';
    if (role === 'owner') return 'Live events recorded by managers and staff';
    if (role === 'manager') return 'Live events recorded by guards & systems';
    return '';
  });

  inFilterLabel = computed(() => this.currentRole() === 'guard' ? 'Vehicle In' : 'Only In');
  outFilterLabel = computed(() => this.currentRole() === 'guard' ? 'Vehicle Out' : 'Only Out');

  displayActivities = computed(() => {
    const list = this.dashboardData()?.recentActivities ?? [];
    // Guard Live Activity shows 6 real entries; other roles keep 5.
    const limit = this.currentRole() === 'guard' ? 6 : 5;
    return list.slice(0, limit);
  });

  getActivityKind(act: { kind?: string; icon?: string; message?: string }): 'in' | 'out' | 'subscription' | 'renew' | 'other' {
    if (act.kind === 'in' || act.kind === 'out' || act.kind === 'subscription' || act.kind === 'renew') {
      return act.kind;
    }
    const msg = (act.message || '').toLowerCase();
    const icon = (act.icon || '').toLowerCase();
    if (icon === 'logout' || msg.includes('exited') || msg.includes('checked out') || msg.includes(' check-out')) {
      return 'out';
    }
    if (icon === 'autorenew' || msg.includes('renewed') || msg.includes('renewal')) {
      return 'renew';
    }
    if (
      icon === 'credit_card' ||
      icon === 'workspace_premium' ||
      msg.includes('monthly') ||
      msg.includes('registered') ||
      msg.includes('subscription')
    ) {
      return 'subscription';
    }
    if (
      icon === 'login' ||
      icon === 'directions_car' ||
      icon === 'directions_bus' ||
      icon === 'two_wheeler' ||
      msg.includes('checked in') ||
      msg.includes('entry') ||
      msg.includes('parked')
    ) {
      return 'in';
    }
    return 'other';
  }

  getActivityIcon(act: { kind?: string; icon?: string; message?: string }): string {
    const kind = this.getActivityKind(act);
    if (kind === 'in') return 'login';
    if (kind === 'out') return 'logout';
    if (kind === 'subscription') return 'workspace_premium';
    if (kind === 'renew') return 'autorenew';
    return act.icon || 'notifications';
  }

  getActivityBadgeLabel(act: { kind?: string; icon?: string; message?: string }): string {
    const kind = this.getActivityKind(act);
    if (kind === 'in') return 'IN';
    if (kind === 'out') return 'OUT';
    if (kind === 'subscription') return 'NEW PASS';
    if (kind === 'renew') return 'RENEWED';
    return 'INFO';
  }

  recentPayments = computed(() => this.dashboardData()?.recentPayments ?? []);

  recordsFilter = signal<'all' | 'in' | 'out' | 'parked' | 'subscription'>('all');

  filteredTodayRecords = computed(() => {
    const filter = this.recordsFilter();
    const recs = this.dashboardData()?.todayRecords ?? [];
    // In/Out follow today's entry/exit time, not just the current parked status.
    let filtered = recs;
    if (filter === 'in') filtered = recs.filter(r => r.entryToday);
    else if (filter === 'out') filtered = recs.filter(r => r.exitToday);
    else if (filter === 'parked') filtered = recs.filter(r => r.status === 'Parked');
    else if (filter === 'subscription') filtered = recs.filter(r => r.type === 'Monthly');
    // Every role shows 4 records like guard; the rest stay behind View All Records.
    return filtered.slice(0, 4);
  });

  setRecordsFilter(filter: 'all' | 'in' | 'out' | 'parked' | 'subscription'): void {
    this.recordsFilter.set(filter);
  }

  navigateTo(route?: string): void {
    if (route) this.router.navigate([route]);
  }

  private midnightTimer: ReturnType<typeof setTimeout> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;

  // One dashboard for every role: the backend scopes the data, cards hide by permission.
  async ngOnInit(): Promise<void> {
    // Only the one dashboard API loads here; every card value comes from its payload.
    await this.loadDashboard();
    this.scheduleMidnightReload();
    // Live Activity and cards refresh every minute while the dashboard stays open.
    this.refreshTimer = setInterval(() => void this.loadDashboard(), 60_000);
  }

  ngOnDestroy(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
  }

  // A dashboard left open overnight reloads at Dhaka midnight: today in/out reset, parked stays.
  private scheduleMidnightReload(): void {
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    this.midnightTimer = setTimeout(() => {
      void this.loadDashboard();
      this.scheduleMidnightReload();
    }, msUntilNextDhakaMidnight());
  }

  private async loadDashboard(): Promise<void> {
    try {
      const res = await firstValueFrom(
        this.http.get<{ data: DashboardApiPayload }>(`${environment.apiUrl}/api/dashboard`, {
          withCredentials: true,
        })
      );
      if (res?.data) {
        this.dashboardData.set(res.data); SuperAdminDashboardComponent.lastGoodData = { key: this.cacheKey(), data: res.data };
      }
    } catch (err) {
      reportRefreshFailure(this.message, err, this.dashboardData() !== null);
    }
  }
}
