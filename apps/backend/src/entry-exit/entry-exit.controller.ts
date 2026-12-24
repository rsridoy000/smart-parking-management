import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import {
  JwtAuthGuard,
  type AuthUser,
} from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import { EntryExitService } from './entry-exit.service';

export class EntryExitDto {
  @IsIn(['check-in', 'check-out'])
  action!: 'check-in' | 'check-out';

  // Gate lookup accepts the pass token or the plate number.
  @ValidateIf((o: EntryExitDto) => !o.plateNumber || o.token !== undefined)
  @IsString()
  @MinLength(2)
  @MaxLength(30)
  token?: string;

  @ValidateIf((o: EntryExitDto) => !o.token)
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  plateNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  slotId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  zoneId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  floorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  zoneName?: string;

  @IsOptional()
  @IsIn(['daily', 'monthly'])
  planType?: 'daily' | 'monthly';

  @IsOptional()
  @IsIn(['Cash', 'bKash', 'Nagad', 'Rocket'], { message: 'paymentMethod must be Cash, bKash, Nagad or Rocket' })
  paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
}

@Controller('entry-exit')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class EntryExitController {
  constructor(private readonly entryExitService: EntryExitService) {}

  // Records list: DB filter + paging via query (search, vehicleType, packageType, status, startDate, endDate).
  @Get()
  @Permissions('entry-exit.view')
  findAll(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('search') search?: string,
    @Query('vehicleType') vehicleType?: string,
    @Query('packageType') packageType?: string,
    @Query('status') status?: string,
    @Query('startDate') startDate?: string,
    @Query('endDate') endDate?: string,
  ) {
    return this.entryExitService.list(user, limit, offset, {
      search,
      vehicleType,
      packageType,
      status,
      startDate,
      endDate,
    });
  }

  @Post()
  @Permissions('entry-exit.process')
  process(@Body() dto: EntryExitDto, @CurrentUser() user: AuthUser) {
    return this.entryExitService.process(dto, user);
  }
}
