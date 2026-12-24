import {
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

export class EntryExitDto {
  @IsIn(['check-in', 'check-out'])
  action!: 'check-in' | 'check-out';

  @IsString()
  @MinLength(2)
  @MaxLength(40)
  plateNumber!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  logId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  token?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  vehicleType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  slotId?: string;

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
  @IsString()
  @MaxLength(100)
  driverName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  driverPhone?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  entryFeePaid?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  exitAmount?: number;

  @IsOptional()
  @IsIn(['Cash', 'bKash', 'Nagad', 'Rocket'], { message: 'paymentMethod must be Cash, bKash, Nagad or Rocket' })
  paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';
}
