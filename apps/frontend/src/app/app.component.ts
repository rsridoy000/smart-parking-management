import { Component, inject } from '@angular/core';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
  RouterOutlet,
} from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { LoaderComponent } from './shared/components/loader/loader.component';
import { LoadingService } from './core/services/loading.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, LoaderComponent],
  template: `
    <app-loader />
    <router-outlet />
  `,
})
export class AppComponent {
  private router = inject(Router);
  private loadingService = inject(LoadingService);
  private activeNavigationId = 0;

  constructor() { const warmBackend = () => { fetch('/api/health', { credentials: 'include' }).catch(() => undefined); }; warmBackend(); setInterval(() => { if (document.visibilityState === 'visible') warmBackend(); }, 240000);
    this.router.events.pipe(takeUntilDestroyed()).subscribe((event) => {
      if (event instanceof NavigationStart) {
        this.activeNavigationId = event.id;
        this.loadingService.show();
      } else if (
        event instanceof NavigationEnd ||
        event instanceof NavigationCancel ||
        event instanceof NavigationError
      ) {
        // Redirects (e.g. guard -> /login) emit Cancel for the old id and
        // Start/End for the new one; only the latest navigation may clear
        // the loader, and reset() guarantees no leaked count/timer keeps
        // the animation running after navigation finishes.
        if (event.id >= this.activeNavigationId) {
          this.loadingService.reset();
        }
      }
    });
  }
}
