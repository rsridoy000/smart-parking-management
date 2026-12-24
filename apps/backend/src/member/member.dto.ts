import { IsIn, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

export class CreateMemberDto {
  @ValidateIf((o: CreateMemberDto) => !o.ownerName || o.customerName !== undefined)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  customerName?: string;

  @ValidateIf((o: CreateMemberDto) => !o.customerName)
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  ownerName?: string;

  @ValidateIf((o: CreateMemberDto) => !o.phone || o.mobileNumber !== undefined)
  @IsString()
  @Matches(/^01\d{9}$/, { message: 'Phone number must be a valid 11-digit BD mobile number (01XXXXXXXXX)' })
  mobileNumber?: string;

  @ValidateIf((o: CreateMemberDto) => !o.mobileNumber)
  @IsString()
  @Matches(/^01\d{9}$/, { message: 'Phone number must be a valid 11-digit BD mobile number (01XXXXXXXXX)' })
  phone?: string;

  @ValidateIf((o: CreateMemberDto) => !o.plateNumber || o.vehicleNumber !== undefined)
  @IsString()
  @MinLength(2)
  @MaxLength(20)
  vehicleNumber?: string;

  @ValidateIf((o: CreateMemberDto) => !o.vehicleNumber)
  @IsString()
  @MinLength(2)
  @MaxLength(20)
  plateNumber?: string;

  // TN token already allocated in the parking area; reused when well-formed and free.
  @IsOptional()
  @IsString()
  @Matches(/^(TN-\d{6}|(Cycle|cycle)-\d{3})$/, { message: 'customToken must be TN-6digit or cycle-3digit' })
  customToken?: string;

  @IsIn([
    'Car', 'Bike', 'Bus', 'Cycle', 'Other',
    'car', 'bike', 'bus', 'rickshaw', 'truck', 'cycle', 'pickup', 'minibus', 'Ambulance', 'CNG',
  ])
  vehicleType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  otherTypeDetail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleModel?: string;

  @ValidateIf((o: CreateMemberDto) => !o.planType || o.packageType !== undefined)
  @IsIn(['Daily', 'Monthly', 'daily', 'monthly'])
  packageType?: string;

  @ValidateIf((o: CreateMemberDto) => !o.packageType)
  @IsIn(['daily', 'monthly'])
  planType?: 'daily' | 'monthly';

  // The assigned_slot column is VARCHAR(30), so a longer slot is a clear 400 here, never a DB error.
  @IsOptional()
  @IsString()
  @MaxLength(30)
  slotId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  assignedSlot?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  startDate?: string;

  @IsOptional()
  @IsString()
  qrCodeUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  assignedFloorName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  assignedZoneName?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(120)
  durationMonths?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  amount?: number;

  @IsOptional()
  @IsIn(['Cash', 'bKash', 'Nagad', 'Rocket'], { message: 'paymentMethod must be Cash, bKash, Nagad or Rocket' })
  paymentMethod?: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  transactionId?: string;

  // Only super-admin uses this, to name the owner a registration belongs to.
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerId?: string;

  // Park-first allocation to link to this registration, with the server token.
  @IsOptional()
  @IsString()
  @MaxLength(64)
  allocationId?: string;
}

export class RenewMemberDto {
  @IsNumber()
  @Min(1)
  @Max(120)
  months!: number;

  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  amount!: number;

  @IsIn(['Cash', 'bKash', 'Nagad', 'Rocket'], { message: 'paymentMethod must be Cash, bKash, Nagad or Rocket' })
  paymentMethod!: 'Cash' | 'bKash' | 'Nagad' | 'Rocket';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  transactionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  assignedSlot?: string;

  @IsOptional()
  @IsString()
  qrCodeUrl?: string;

  // Omitted keeps the existing plan, so a Daily pass renews as Daily.
  @IsOptional()
  @IsIn(['Daily', 'Monthly', 'daily', 'monthly'])
  packageType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  allocationId?: string;
}

export class UpdateRegistrationSlotDto {
  // Empty string releases the slot; the column is VARCHAR(30).
  @IsString()
  @MaxLength(30)
  assignedSlot!: string;
}

export class CreateMemberInvoiceDto {
  // Only an existing registration can be invoiced; every other field is accepted for compatibility and ignored.
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  registrationId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  customerName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  mobileNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  vehicleNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  vehicleType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  otherTypeDetail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  packageType?: string;

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(120)
  durationMonths?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  amount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  paymentMethod?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  transactionId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  token?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  assignedSlot?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  startDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  endDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  approvedBy?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  ownerId?: string;
}
