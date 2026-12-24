import { Injectable } from '@angular/core';
import { PreloadingStrategy, Route } from '@angular/router';
import { Observable, from, of } from 'rxjs';

// Lazy chunks preload one by one while the browser is idle, so a menu click opens instantly without loading everything at once.
@Injectable({ providedIn: 'root' })
export class IdlePreloadingStrategy implements PreloadingStrategy {
  private queue: Promise<void> = Promise.resolve();
  private started = false;

  preload(route: Route, load: () => Observable<unknown>): Observable<unknown> {
    const connection = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || connection?.effectiveType === '2g' || connection?.effectiveType === 'slow-2g') {
      return of(null);
    }
    this.queue = this.queue.then(() => this.loadWhenIdle(load, this.started ? 40 : 400));
    this.started = true;
    return from(this.queue);
  }

  private loadWhenIdle(load: () => Observable<unknown>, delayMs: number): Promise<void> {
    return new Promise((resolve) => {
      const run = () => {
        load().subscribe({ complete: () => resolve(), error: () => resolve() });
      };
      setTimeout(() => {
        const idle = (window as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void }).requestIdleCallback;
        if (idle) idle(run, { timeout: 500 });
        else run();
      }, delayMs);
    });
  }
}
