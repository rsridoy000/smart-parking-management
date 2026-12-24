import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { PermissionsGuard } from './common/permissions';
import { HealthController } from './health/health.controller';
import { ParkingController } from './parking/parking.controller';
import { EntryExitController } from './entry-exit/entry-exit.controller';
import { PackagesController } from './packages/packages.controller';
import { PaymentsController } from './payments/payments.controller';
import { RefundsController } from './refunds/refunds.controller';
import { UserManagementController } from './user-management/user-management.controller';
import { MemberModule } from './member/member.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { UserManagementService } from './user-management/user-management.service';
import { PackagesService } from './packages/packages.service';
import { PackagesRepository } from './packages/packages.repository';
import { RefundsService } from './refunds/refunds.service';
import { RefundsRepository } from './refunds/refunds.repository';
import { ParkingRepository } from './parking/parking.repository';
import { ParkingService } from './parking/parking.service';
import { PaymentsService } from './payments/payments.service';
import { PaymentsRepository } from './payments/payments.repository';
import { EntryExitService } from './entry-exit/entry-exit.service';
import { EntryExitRepository } from './entry-exit/entry-exit.repository';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    DatabaseModule,
    AuthModule,
    MemberModule,
    DashboardModule,
  ],
  controllers: [
    HealthController,
    ParkingController,
    EntryExitController,
    PackagesController,
    PaymentsController,
    RefundsController,
    UserManagementController,
  ],
  providers: [
    UserManagementService,
    PackagesService,
    PackagesRepository,
    RefundsService,
    RefundsRepository,
    ParkingRepository,
    ParkingService,
    PaymentsService,
    PaymentsRepository,
    EntryExitService,
    EntryExitRepository,
    // Global guards: every route is authenticated + permission-checked unless marked @Public().
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
