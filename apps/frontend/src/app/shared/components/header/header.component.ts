import { Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { CommonModule } from '@angular/common';
import { RoleService } from '../../../core/services/role.service';
import { HttpClient } from '@angular/common/http';
import { environment } from '../../../../environments/environment';
import { ROLE_LABELS } from '../../models/user.model';
import { NAV_ITEMS } from '../../models/nav.model';

// One row in the header search dropdown: either a member or a menu page.
interface SearchResult {
  kind: 'member' | 'page';
  title: string;
  subtitle: string;
  icon: string;
  route: string;
  queryParams?: Record<string, string>;
}

@Component({
  selector: 'app-header',
  standalone: true,
  imports: [RouterLink, CommonModule],
  templateUrl: './header.component.html',
  styleUrl: './header.component.scss',
})
export class HeaderComponent {
  private roleService = inject(RoleService);
  private http = inject(HttpClient);
  private router = inject(Router);

  currentUser = this.roleService.currentUser;
  currentRole = this.roleService.currentRole;

  // Before login resolves there is no role or building to show, so both stay blank.
  roleLabel = computed(() => {
    const user = this.currentUser();
    return user ? ROLE_LABELS[user.role] : '';
  });

  assignedBuildingName = computed(() => {
    const user = this.currentUser();
    if (!user) return '';
    if (user.role === 'super-admin') {
      return user.assignedBuilding || 'All Properties';
    }
    return user.assignedBuilding || '';
  });

  // Header search state: the typed text and whether the dropdown is open.
  searchQuery = signal('');
  isSearchOpen = signal(false);

  private memberResultsSignal = signal<SearchResult[]>([]);
  memberResults = this.memberResultsSignal.asReadonly();
  private searchTimer: ReturnType<typeof setTimeout> | null = null;
  private searchSeq = 0;

  // Member matches come from the database search (6 rows), never a list loaded on every page.
  private loadMemberResults(query: string): void {
    const seq = ++this.searchSeq;
    if (!query) {
      this.memberResultsSignal.set([]);
      return;
    }
    this.http
      .get<{ registrations: Array<{ customerName: string; vehicleNumber: string; token: string; listSl?: number; serialNo: number; registrationStatus: string }> }>(
        `${environment.apiUrl}/api/registrations`,
        { params: { search: query, limit: 6, offset: 0 }, withCredentials: true },
      )
      .subscribe({
        next: (res) => {
          if (seq !== this.searchSeq) return;
          this.memberResultsSignal.set(
            (res?.registrations ?? []).slice(0, 6).map((member) => ({
              kind: 'member' as const,
              title: member.customerName,
              subtitle: `${member.vehicleNumber} · ${member.token} · #${member.listSl ?? member.serialNo} · ${member.registrationStatus}`,
              icon: 'person',
              route: '/subscriptions',
              queryParams: { search: member.token },
            })),
          );
        },
        error: () => {
          if (seq === this.searchSeq) this.memberResultsSignal.set([]);
        },
      });
  }

  // Page matches reuse the sidebar menu, so a role only finds pages it is allowed to open.
  pageResults = computed<SearchResult[]>(() => {
    const query = this.searchQuery().trim().toLowerCase();
    if (!query) return [];
    const role = this.currentRole();
    if (role === null) return [];
    return NAV_ITEMS.filter((item) => {
      if (item.permission && !this.roleService.hasPermission(item.permission)) return false;
      if (item.roles && !item.roles.includes(role)) return false;
      return this.matchesQuery(item.label, query);
    })
      .slice(0, 5)
      .map((item) => ({
        kind: 'page' as const,
        title: item.label,
        subtitle: 'Menu page',
        icon: item.icon,
        route: item.route,
      }));
  });

  hasResults = computed(() => this.memberResults().length + this.pageResults().length > 0);

  // Match loosely: "dha123456" still finds vehicle "DHA-12-3456" and "entryexit" finds "Entry / Exit".
  private matchesQuery(field: string, query: string): boolean {
    const compact = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
    return field.toLowerCase().includes(query) || compact(field).includes(compact(query));
  }

  onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchQuery.set(value);
    this.isSearchOpen.set(true);
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.loadMemberResults(value.trim()), 250);
  }

  onSearchFocus(): void {
    if (this.searchQuery().trim()) this.isSearchOpen.set(true);
  }

  // Close only when focus leaves the whole search box, so result clicks still register.
  onSearchFocusOut(event: FocusEvent): void {
    const searchBox = event.currentTarget as HTMLElement;
    if (!searchBox.contains(event.relatedTarget as Node | null)) {
      this.isSearchOpen.set(false);
    }
  }

  // Enter opens the first result, member matches before page matches.
  onSearchEnter(): void {
    const first = this.memberResults()[0] ?? this.pageResults()[0];
    if (first) this.openResult(first);
  }

  clearSearch(): void {
    this.searchQuery.set('');
    this.memberResultsSignal.set([]);
    this.isSearchOpen.set(false);
  }

  openResult(result: SearchResult): void {
    this.clearSearch();
    void this.router.navigate([result.route], { queryParams: result.queryParams });
  }
}
