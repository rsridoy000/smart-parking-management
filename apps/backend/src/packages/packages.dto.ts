import {
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

// Edit payloads: a blank field means "keep the saved value", so it is treated as absent.
const BlankToUndefined = () =>
  Transform(({ value }) =>
    value === null || (typeof value === 'string' && value.trim() === '')
      ? undefined
      : value
  );

export class CreatePackageDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsString()
  @MinLength(2)
  @MaxLength(40)
  vehicleType!: string;

  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  dailyPrice!: number;

  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  monthlyPrice!: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  // Super-admin only: an owner id scopes the package to that owner; absent/null stays global.
  @IsOptional()
  @IsUUID()
  ownerId?: string | null;
}

export class UpdatePackageDto {
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  vehicleType?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  dailyPrice?: number;

  @IsOptional()
  @BlankToUndefined()
  @IsNumber()
  @Min(0)
  @Max(99999999.99)
  monthlyPrice?: number;

  @IsOptional()
  @BlankToUndefined()
  @IsNumber()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(500)
  description?: string;

  // Super-admin only scope change: an owner id scopes the package, explicit null makes it global, absent keeps scope.
  @IsOptional()
  @IsUUID()
  ownerId?: string | null;
}
