import { Component, computed, inject, OnDestroy, OnInit } from '@angular/core';
import { Router, RouterLink, RouterLinkActive } from '@angular/router';
import { RoleService } from '../../../core/services/role.service';
import { RefundRequestService } from '../../../core/services/refund-request.service';
import { NAV_ITEMS } from '../../models/nav.model';
@Component({
  selector: 'app-sidebar',
  standalone: true,
  imports: [RouterLink, RouterLinkActive],
  templateUrl: './sidebar.component.html',
  styleUrl: './sidebar.component.scss',
})
export class SidebarComponent implements OnInit, OnDestroy {
  readonly logo = 'logo.png';
  private roleService = inject(RoleService);
  private refundService = inject(RefundRequestService);
  private router = inject(Router);
  currentRole = this.roleService.currentRole;
  private badgeTimer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    // Badge counts only: the tiny backend summary, never the full refund list.
    void this.refundService.refreshSummary();
    // Keep the badge fresh while the page stays open, so new refunds show without a reload.
    this.badgeTimer = setInterval(() => void this.refundService.refreshSummary(), 60000);
  }

  ngOnDestroy(): void {
    if (this.badgeTimer) clearInterval(this.badgeTimer);
  }

  filteredNavItems = computed(() => {
    const role = this.currentRole();
    const counts = this.refundService.summaryCounts();
    const pendingCount = counts?.pendingCount ?? 0;
    const approvedPayoutCount = counts?.approvedCount ?? 0;

    // Code-based hiding: a nav item shows only when the role holds its permission code.
    // Role-split management pages keep their role list, since each role has its own route.
    if (role === null) return [];
    return NAV_ITEMS.filter((item) => {
      if (item.permission && !this.roleService.hasPermission(item.permission)) {
        return false;
      }
      if (item.roles && !item.roles.includes(role)) {
        return false;
      }
      return true;
    }).map((item) => {
      let badge: string | undefined = undefined;

      if (item.route === '/reports') {
        if (role === 'owner' || role === 'super-admin') {
          if (pendingCount > 0) badge = String(pendingCount);
        } else if (role === 'manager' || role === 'guard') {
          if (approvedPayoutCount > 0) badge = String(approvedPayoutCount);
        }
      }

      return {
        ...item,
        badge,
      };
    });
  });

  reloadPage(): void {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  }
  logout(): void {
    this.roleService.logout().subscribe((ok) => {
      if (ok) {
        this.router.navigate(['/login']);
      }
    });
  }
}
