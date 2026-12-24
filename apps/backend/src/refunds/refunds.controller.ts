import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  IsIn,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Matches,
  Max,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { parsePageQuery } from '../common/pagination';
import { RefundsService } from './refunds.service';

// Blank optional fields from the form become undefined, and stray spaces never fail validation.
const trimOptional = () =>
  Transform(({ value }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  );

export class CreateRefundDto {
  @trimOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  paymentId?: string;

  @trimOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  registrationId?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3, { message: 'reason must be at least 3 characters' })
  @MaxLength(500)
  reason!: string;

  // Matches NUMERIC(10,2): an oversized or 3-decimal amount is a clear 400 here, not a database 500.
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { message: 'amount must be a number with at most 2 decimal places' },
  )
  @IsPositive({ message: 'amount must be greater than 0' })
  @Max(99999999.99, { message: 'amount is too large; enter an amount within the paid amount' })
  amount!: number;

  @trimOptional()
  @IsOptional()
  @IsIn(['bKash', 'Nagad', 'Rocket', 'Cash'], {
    message: 'refundMethod must be bKash, Nagad, Rocket or Cash',
  })
  refundMethod?: string;

  // Any 11-digit 01 number (011 included), matching member registration, so an auto-filled payout number never blocks submit.
  @trimOptional()
  @IsOptional()
  @Matches(/^01\d{9}$/, { message: 'payoutNumber must be an 11-digit mobile number starting with 01' })
  payoutNumber?: string;
}

export class DecideRefundDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  adminNotes?: string;
}

export class PayoutRefundDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  trxId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

// Refunds: everyone may request, only super-admin + owner may approve/reject, and guards never pay out; owner_id always comes from the payment, never the body.
@Controller('refunds')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class RefundsController {
  constructor(private readonly refundsService: RefundsService) {}

  @Get()
  @Permissions('refunds.view')
  async findAll(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('search') search?: string,
    @Query('status') status?: string,
  ) {
    const statuses = ['Pending', 'Approved', 'Rejected', 'Completed'];
    return this.refundsService.findAll(user, parsePageQuery(limit, offset), {
      search: search?.trim().slice(0, 80) || undefined,
      status: statuses.includes(status || '')
        ? (status as 'Pending' | 'Approved' | 'Rejected' | 'Completed')
        : undefined,
    });
  }

  @Get('summary')
  @Permissions('refunds.view')
  async summary(@CurrentUser() user: AuthUser) {
    return this.refundsService.summary(user);
  }

  @Post()
  @Permissions('refunds.request')
  async create(@Body() dto: CreateRefundDto, @CurrentUser() user: AuthUser) {
    return this.refundsService.create(dto, user);
  }

  @Patch(':id/approve')
  @Permissions('refunds.decide')
  async approve(
    @Param('id') id: string,
    @Body() dto: DecideRefundDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.refundsService.approve(id, user, dto?.adminNotes);
  }

  @Patch(':id/reject')
  @Permissions('refunds.decide')
  async reject(
    @Param('id') id: string,
    @Body() dto: DecideRefundDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.refundsService.reject(id, user, dto?.adminNotes);
  }

  @Patch(':id/payout')
  @Permissions('refunds.payout')
  async payout(
    @Param('id') id: string,
    @Body() dto: PayoutRefundDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.refundsService.payout(id, user, dto?.trxId, dto?.notes);
  }
}
