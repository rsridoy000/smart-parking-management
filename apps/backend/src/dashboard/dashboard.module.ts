import { Module } from '@nestjs/common';
import { ParkingRepository } from '../parking/parking.repository';
import { ParkingService } from '../parking/parking.service';
import { PaymentsRepository } from '../payments/payments.repository';
import { PaymentsService } from '../payments/payments.service';
import { DashboardController } from './dashboard.controller';
import { DashboardRepository } from './dashboard.repository';
import { DashboardService } from './dashboard.service';

@Module({
  controllers: [DashboardController],
  providers: [
    DashboardService,
    DashboardRepository,
    PaymentsService,
    PaymentsRepository,
    ParkingService,
    ParkingRepository,
  ],
})
export class DashboardModule {}
