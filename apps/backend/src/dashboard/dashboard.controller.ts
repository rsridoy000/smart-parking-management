import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';
import {
  JwtAuthGuard,
  type AuthUser,
} from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get()
  @Permissions('dashboard.view')
  async getDashboard(@CurrentUser() user: AuthUser) {
    if (!user) {
      throw new ForbiddenException('Authentication required');
    }
    const data = await this.dashboardService.getDashboard(user);
    return {
      role: user.role,
      data,
    };
  }
}
