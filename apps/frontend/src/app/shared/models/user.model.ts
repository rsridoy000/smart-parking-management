export type UserRole = 'super-admin' | 'owner' | 'manager' | 'guard';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarInitials: string;
  avatarColor?: string;
  avatarUrl?: string;
  username?: string;
  phone?: string;
  bio?: string;
  assignedBuilding?: string;
  ownerId?: string;
}

export const ROLE_LABELS: Record<UserRole, string> = {
  'super-admin': 'Super Admin',
  'owner': 'Owner',
  'manager': 'Manager',
  'guard': 'Security Guard',
};

export const ROLE_COLORS: Record<UserRole, string> = {
  'super-admin': '#3B82F6',
  'owner': '#10B981',
  'manager': '#F59E0B',
  'guard': '#EF4444',
};
