
export type UserRole = 'super-admin' | 'owner' | 'manager' | 'guard';

export type { PermissionCode, PermissionDefinition } from './permissions';
export {
  ALL_PERMISSION_CODES,
  PERMISSION_DEFINITIONS,
  getPermissionsForRole,
} from './permissions';
export {
  PASSWORD_COMPLEXITY_REGEX,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
  getPasswordPolicyError,
} from './password-policy';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  username?: string;
  phone?: string;
  bio?: string;
  assignedBuilding?: string;
  avatar?: string;
  avatarInitials?: string;
  avatarColor?: string;
  createdAt?: string | Date;
}

export type SlotStatus = 'available' | 'occupied' | 'reserved' | 'maintenance';

export type VehicleType = 'car' | 'bike' | 'cycle' | 'suv' | 'microbus' | 'truck' | 'cng' | 'ambulance';

export interface Vehicle {
  id: string;
  plateNumber: string;
  ownerName: string;
  phone: string;
  vehicleType: VehicleType;
  planType: 'daily' | 'monthly';
  slotId?: string;
  entryTime?: string | Date;
  exitTime?: string | Date;
  status: 'parked' | 'exited';
}
