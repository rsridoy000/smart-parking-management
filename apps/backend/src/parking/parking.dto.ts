import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsUUID,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SlotRangeDto {
  @IsInt()
  @Min(1)
  @Max(60)
  fromSlot!: number;

  @IsInt()
  @Min(1)
  @Max(60)
  toSlot!: number;

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  vehicleType!: string;
}

export class CreateFloorZoneDto {
  // Name and code are optional: the backend assigns the smallest unused code and a matching name.
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  code?: string;

  @IsInt()
  @Min(5)
  @Max(60)
  totalUnits!: number;

  @IsArray()
  @IsString({ each: true })
  allowedVehicleTypes!: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SlotRangeDto)
  slotRanges?: SlotRangeDto[];

  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;
}

export class CreateFloorDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  floorName!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  buildingName?: string;

  // Super-admin names the owner explicitly; other roles write under their own owner.
  @IsOptional()
  @IsUUID()
  ownerId?: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateFloorZoneDto)
  zones!: CreateFloorZoneDto[];
}

export class RenameFloorDto {
  // Every edit field is optional; an omitted field keeps its current value.
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  levelOrder?: number;
}

export class UpdateZoneDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(10)
  code?: string;

  // Move the zone to another floor of the same owner; absent keeps its floor.
  @IsOptional()
  @IsUUID()
  floorId?: string;

  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(60)
  totalUnits?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedVehicleTypes?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SlotRangeDto)
  slotRanges?: SlotRangeDto[];

  @IsOptional()
  @IsBoolean()
  isMaintenance?: boolean;

  // Super-admin only: move the zone to this owner (its floor follows); absent keeps the owner.
  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class CreateAllocationDto {
  @IsUUID()
  zoneId!: string;

  // Zone size caps at 60 units, so no allocation field may exceed it.
  @IsInt()
  @Min(1)
  @Max(60)
  startUnit!: number;

  @IsInt()
  @Min(1)
  @Max(60)
  unitSpan!: number;

  @IsOptional()
  @IsIn(['A', 'B', 'C'])
  subSlot?: 'A' | 'B' | 'C';

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  vehicleNumber!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  vehicleType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  vehicleIcon?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  token?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  driverName?: string;

  @IsOptional()
  @IsBoolean()
  isMonthly?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string;

  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class ReleaseAllocationDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  key!: string;

  // Exact allocation to release, so a shared plate can never release another owner's slot.
  @IsOptional()
  @IsUUID()
  allocationId?: string;

  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class UpdateParkingSettingsDto {
  @IsObject()
  settings!: Record<string, unknown>;

  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class CreateZoneDto {
  @IsUUID()
  floorId!: string;

  // Name and code are optional: the backend assigns the smallest unused code and a matching name.
  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  code?: string;

  @IsInt()
  @Min(5)
  @Max(60)
  totalUnits!: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedVehicleTypes?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SlotRangeDto)
  slotRanges?: SlotRangeDto[];

  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class ParkVehicleDto {
  @IsUUID()
  zoneId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  vehicleNumber!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  vehicleType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  otherTypeDetail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  token?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  driverName?: string;

  @IsOptional()
  @IsBoolean()
  isMonthly?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  customerName?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  targetStartUnit?: number;

  @IsOptional()
  @IsIn(['A', 'B', 'C'])
  targetSubSlot?: 'A' | 'B' | 'C';

  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class ParkPreviewDto {
  @IsUUID()
  zoneId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(40)
  vehicleType!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  targetStartUnit?: number;

  @IsOptional()
  @IsBoolean()
  isMonthly?: boolean;

  @IsOptional()
  @IsUUID()
  ownerId?: string;
}

export class UpdatePublicOriginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(300)
  origin!: string;
}
