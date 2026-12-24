import { Injectable, signal } from '@angular/core';

@Injectable({
  providedIn: 'root',
})
export class LoadingService {
  readonly isLoading = signal(true); // refresh/first-entry splash

  private activeCount = 0;
  private initialUntil = Date.now() + 900;
  private delayElapsed = false;
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private safetyTimer: ReturnType<typeof setTimeout> | null = null;

  show(): void {
    this.activeCount++;
    if (this.delayElapsed || this.showTimer) {
      this.updateVisible();
      return;
    }
    // Fast clicks/reloads finish before this delay, so the spinner is
    // never seen; it only appears for genuinely slow work (>500ms).
    this.showTimer = setTimeout(() => {
      this.showTimer = null;
      this.delayElapsed = true;
      this.updateVisible();
    }, 500);
  }

  hide(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    if (this.activeCount === 0) this.clear();
    else this.updateVisible();
  }

  /** Force-clear any leaked count/timer (e.g. on NavigationEnd). */
  reset(): void {
    this.activeCount = 0;
    this.clear();
  }

  private updateVisible(): void {
    const visible = (this.activeCount > 0 && this.delayElapsed) || Date.now() < this.initialUntil;
    this.isLoading.set(visible);
    if (visible && !this.safetyTimer) {
      // Backstop: a leaked show() can never spin forever.
      this.safetyTimer = setTimeout(() => this.reset(), 12000);
    }
  }

  private clear(): void {
    if (this.showTimer) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    if (this.safetyTimer) {
      clearTimeout(this.safetyTimer);
      this.safetyTimer = null;
    }
    this.delayElapsed = false;
    const remain = this.initialUntil - Date.now();
    if (remain > 0) { this.isLoading.set(true); setTimeout(() => { if (this.activeCount === 0) this.isLoading.set(false); }, remain); }
    else this.isLoading.set(false);
  }
}
