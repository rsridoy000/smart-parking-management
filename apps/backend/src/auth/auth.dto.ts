import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

const PASSWORD_COMPLEXITY = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const PASSWORD_MESSAGE =
  'Password must be at least 8 characters and contain an uppercase letter, a lowercase letter, a number and a symbol';

export class LoginDto {
  @trim()
  @IsString()
  @IsNotEmpty()
  @MinLength(3, { message: 'Identifier must be at least 3 characters' })
  @MaxLength(255)
  email!: string; // Accepts email, phone, or username

  @trim()
  @IsString()
  @IsNotEmpty()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  password!: string;

  @IsOptional()
  @IsBoolean()
  rememberMe?: boolean;
}

export class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  currentPassword!: string;

  @trim()
  @IsString()
  @IsNotEmpty()
  @MinLength(8, { message: 'New password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  newPassword!: string;
}

export class ForgotPasswordDto {
  // Accepts the account Gmail or username; the code always goes to the account Gmail.
  @trim()
  @IsString()
  @IsNotEmpty()
  @MinLength(3, { message: 'Gmail or username is required' })
  @MaxLength(255)
  email!: string;
}

export class ResetPasswordDto {
  // Same Gmail-or-username identifier used when the code was requested.
  @trim()
  @IsString()
  @IsNotEmpty()
  @MinLength(3, { message: 'Gmail or username is required' })
  @MaxLength(255)
  email!: string;

  @trim()
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{6}$/, { message: 'Reset code must be 6 digits' })
  otp!: string;

  @trim()
  @IsString()
  @IsNotEmpty()
  @MinLength(8, { message: 'New password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  newPassword!: string;
}
