import {
  IsEmail,
  registerDecorator,
  type ValidationOptions,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { Transform } from 'class-transformer';

// Edit payloads: a blank field means "keep the saved value", so it is treated as absent.
const BlankToUndefined = () =>
  Transform(({ value }) =>
    typeof value === 'string' && value.trim() === '' ? undefined : value
  );

const PASSWORD_COMPLEXITY = /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[^A-Za-z0-9]).{8,}$/;
const PASSWORD_MESSAGE =
  'Password must be at least 8 characters and contain an uppercase letter, a lowercase letter, a number and a symbol';

const BD_PHONE_REGEX = /^01\d{9}$/;
// Create-time username shape; the service also blocks reserved names and phone/email lookalikes.
const USERNAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{2,29}$/;
const USERNAME_MESSAGE =
  'Username must be 3-30 characters using letters, numbers, dot, underscore or hyphen';


// Settings accepts +880/880/spaced numbers and stores the plain 01... form the database expects.
const NormalizeBdPhone = () =>
  Transform(({ value }) => {
    if (typeof value !== 'string' || value.trim() === '') return undefined;
    const digits = value.replace(/[\s\-()]/g, '');
    if (digits.startsWith('+880')) return `0${digits.slice(4)}`;
    if (digits.startsWith('880')) return `0${digits.slice(3)}`;
    return digits;
  });
const BD_PHONE_MESSAGE = 'Phone number must be a valid 11-digit BD mobile number (e.g. 01712345678)';

// Settings: profile photo must be an uploaded JPG, PNG, GIF, or WEBP image (base64 data URL).
const ALLOWED_AVATAR_REGEX = /^data:image\/(jpeg|jpg|png|gif|webp);base64,([A-Za-z0-9+/=]+)$/i;
export const MAX_AVATAR_BYTES = 6 * 1024 * 1024;

// Settings: check profile photo type and size (max 6MB); returns an error message or null.
export function validateAvatarDataUrl(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') return 'Profile photo must be a valid image';
  const match = ALLOWED_AVATAR_REGEX.exec(value.trim());
  if (!match) return 'Profile photo must be JPG, PNG, GIF, or WEBP format';
  const padding = match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0;
  const bytes = (match[2].length * 3) / 4 - padding;
  if (bytes <= 0 || bytes > MAX_AVATAR_BYTES) return 'Profile photo size must be less than 6MB';
  return null;
}

// Settings: DTO decorator that applies the profile photo check above to a field.
function IsAvatarDataUrl(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isAvatarDataUrl',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown) { return validateAvatarDataUrl(value) === null; },
        defaultMessage(args) { return validateAvatarDataUrl(args?.value) || 'Invalid profile photo'; },
      },
    });
  };
}

export class CreateOwnerDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName!: string;

  @IsEmail()
  @MaxLength(100)
  gmail!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(30)
  @Matches(USERNAME_REGEX, { message: USERNAME_MESSAGE })
  username!: string;

  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  password?: string;

  @IsString()
  @Matches(BD_PHONE_REGEX, { message: BD_PHONE_MESSAGE })
  phone!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(150)
  assignedBuilding!: string;

  @IsOptional()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @IsString()
  @MaxLength(20)
  avatarColor?: string;

  @IsOptional()
  @IsString()
  @IsAvatarDataUrl()
  avatarUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class UpdateOwnerDto {
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  fullName?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsEmail()
  @MaxLength(100)
  gmail?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(3)
  @MaxLength(30)
  username?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  password?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @Matches(BD_PHONE_REGEX, { message: BD_PHONE_MESSAGE })
  phone?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(150)
  assignedBuilding?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(20)
  avatarColor?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @IsAvatarDataUrl()
  avatarUrl?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class AddStaffDto {
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name!: string;

  @IsEmail()
  @MaxLength(100)
  gmail!: string;

  @IsString()
  @MinLength(3)
  @MaxLength(30)
  @Matches(USERNAME_REGEX, { message: USERNAME_MESSAGE })
  username!: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  password?: string;

  @IsString()
  @Matches(BD_PHONE_REGEX, { message: BD_PHONE_MESSAGE })
  phone!: string;

  @IsIn(['manager', 'guard'])
  role!: 'manager' | 'guard';

  @IsOptional()
  @BlankToUndefined()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @IsAvatarDataUrl()
  avatarUrl?: string;
}

export class UpdateStaffDto {
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsEmail()
  @MaxLength(100)
  gmail?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(3)
  @MaxLength(30)
  username?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  password?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @Matches(BD_PHONE_REGEX, { message: BD_PHONE_MESSAGE })
  phone?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsIn(['manager', 'guard'])
  role?: 'manager' | 'guard';

  @IsOptional()
  @BlankToUndefined()
  @IsIn(['active', 'inactive'])
  status?: 'active' | 'inactive';

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @IsAvatarDataUrl()
  avatarUrl?: string;

  // Super-admin only: move this staff member under another owner.
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(64)
  ownerId?: string;
}

export class SyncProfileDto {
  @IsOptional()
  @BlankToUndefined()
  @IsString()
  id?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(30)
  username?: string;

  @IsIn(['super-admin', 'owner', 'manager', 'guard'])
  role!: 'super-admin' | 'owner' | 'manager' | 'guard';

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsEmail()
  @MaxLength(100)
  email?: string;

  @IsOptional()
  @NormalizeBdPhone()
  @IsString()
  @Matches(BD_PHONE_REGEX, { message: BD_PHONE_MESSAGE })
  phone?: string;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @MaxLength(128)
  @Matches(PASSWORD_COMPLEXITY, { message: PASSWORD_MESSAGE })
  password?: string;

  // Explicit null clears the saved bio; absent keeps it.
  @IsOptional()
  @IsString()
  @MaxLength(500)
  bio?: string | null;

  @IsOptional()
  @BlankToUndefined()
  @IsString()
  @IsAvatarDataUrl()
  avatarUrl?: string | null;
}
