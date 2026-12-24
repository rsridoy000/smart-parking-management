import { Component, inject, Injector } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SidebarComponent } from '../../../shared/components/sidebar/sidebar.component';
import { HeaderComponent } from '../../../shared/components/header/header.component';
import { RoleService } from '../../services/role.service';
import { RegistrationService } from '../../services/registration.service';
import { ParkingSlotService } from '../../services/parking-slot.service';

@Component({
  selector: 'app-main-layout',
  standalone: true,
  imports: [RouterOutlet, SidebarComponent, HeaderComponent],
  templateUrl: './main-layout.component.html',
  styleUrl: './main-layout.component.scss',
})
export class MainLayoutComponent {
  private roleService = inject(RoleService);
  currentUser = this.roleService.currentUser;
  private injector = inject(Injector);

  constructor() {
    // Prefetch section data in the background after first paint so the
    // first click on Subscriptions / Parking Area renders instantly
    // from cached signals; each section still refreshes silently.
    setTimeout(() => {
      void this.injector.get(RegistrationService).refreshFromBackend();
      // Instantiating the slot service starts its parallel refresh.
      this.injector.get(ParkingSlotService);
    }, 700);
  }
}
