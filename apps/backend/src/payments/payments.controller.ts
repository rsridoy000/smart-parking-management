import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import { parsePageQuery } from '../common/pagination';
import { PaymentsService } from './payments.service';

@Controller('payments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get()
  @Permissions('payments.view')
  async findAll(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('search') search?: string,
    @Query('paymentMethod') paymentMethod?: string,
    @Query('vehicleType') vehicleType?: string,
  ) {
    const methods = ['Cash', 'bKash', 'Nagad', 'Rocket'];
    return this.paymentsService.findAll(user, parsePageQuery(limit, offset), {
      search: search?.trim().slice(0, 80) || undefined,
      paymentMethod: methods.includes(paymentMethod || '') ? paymentMethod : undefined,
      vehicleType: vehicleType?.trim().slice(0, 40) || undefined,
    });
  }
}
