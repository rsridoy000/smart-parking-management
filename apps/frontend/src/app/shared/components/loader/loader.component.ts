import { Component, Input, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { LoadingService } from '../../../core/services/loading.service';

@Component({
  selector: 'app-loader',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './loader.component.html',
  styleUrl: './loader.component.scss',
})
export class LoaderComponent {
  private loadingService = inject(LoadingService);

  @Input() inline = false;

  @Input() visible?: boolean;

  get isVisible(): boolean {
    if (this.visible !== undefined) return this.visible;
    if (this.inline) return true;
    return this.loadingService.isLoading();
  }
}
