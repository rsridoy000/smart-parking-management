import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { UsersRepository, type DbUserRow } from './users.repository';

export interface StaffMemberRecord {
  id: string;
  staffCode?: string;
  name: string;
  gmail: string;
  username: string;
  password?: string;
  phone: string;
  role: 'manager' | 'guard';
  status: 'active' | 'inactive';
  avatarColor: string;
  avatarUrl?: string;
  joinedDate: string;
}

export interface ParkingOwnerRecord {
  id: string;
  ownerCode?: string;
  serialNo: number;
  fullName: string;
  gmail: string;
  username: string;
  password?: string;
  phone: string;
  assignedBuilding: string;
  status: 'active' | 'inactive';
  avatarColor: string;
  avatarUrl?: string;
  createdAt: string;
  notes?: string;
  managers: StaffMemberRecord[];
  guards: StaffMemberRecord[];
}

@Injectable()
export class UserManagementService {
  private readonly AVATAR_COLORS = [
    '#0891b2',
    '#10b981',
    '#8b5cf6',
    '#f59e0b',
    '#ef4444',
    '#3b82f6',
    '#ec4899',
    '#14b8a6',
  ];

  constructor(
    private readonly usersRepo: UsersRepository,
    private readonly authService: AuthService
  ) {}

  private randomColor(): string {
    return this.AVATAR_COLORS[Math.floor(Math.random() * this.AVATAR_COLORS.length)];
  }

  private formatDate(value?: Date | string): string {
    const d = value ? new Date(value) : new Date();
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}`;
  }

  private mapStaffRow(row: DbUserRow): StaffMemberRecord {
    return {
      id: row.id,
      staffCode: row.staff_code || undefined,
      name: row.full_name,
      gmail: row.email,
      username: row.username,
      phone: row.phone,
      role: row.role === 'manager' ? 'manager' : 'guard',
      status: row.status,
      avatarColor: row.avatar_color || '#0891b2',
      avatarUrl: row.avatar_url || undefined,
      joinedDate: this.formatDate(row.created_at),
    };
  }

  private mapOwnerRow(
    row: DbUserRow,
    serialNo: number,
    staffRows: DbUserRow[]
  ): ParkingOwnerRecord {
    const ownerStaff = staffRows.filter((s) => s.owner_id === row.id);
    return {
      id: row.id,
      ownerCode: row.owner_code || undefined,
      serialNo,
      fullName: row.full_name,
      gmail: row.email,
      username: row.username,
      phone: row.phone,
      assignedBuilding: row.building_name || '',
      status: row.status,
      avatarColor: row.avatar_color || '#0891b2',
      avatarUrl: row.avatar_url || undefined,
      createdAt: this.formatDate(row.created_at),
      notes: row.note || undefined,
      managers: ownerStaff.filter((s) => s.role === 'manager').map((s) => this.mapStaffRow(s)),
      guards: ownerStaff.filter((s) => s.role === 'guard').map((s) => this.mapStaffRow(s)),
    };
  }

  private async getOwnerRecordById(ownerId: string, serialNo = 1): Promise<ParkingOwnerRecord | null> {
    const ownerRow = await this.usersRepo.findOwnerById(ownerId);
    if (!ownerRow) return null;

    const staffRows = await this.usersRepo.findStaffByOwnerIds([ownerId]);
    return this.mapOwnerRow(ownerRow, serialNo, staffRows);
  }

  // User list scope: the viewer sees only the owners and staff allowed for their role.
  async findAllForUser(userId: string, role: string): Promise<ParkingOwnerRecord[]> {
    const ownerRows = await this.usersRepo.findOwnersForViewer(userId, role);
    if (ownerRows.length === 0) return [];

    const staffRows = await this.usersRepo.findStaffByOwnerIds(ownerRows.map((o) => o.id));
    return ownerRows.map((row, index) =>
      this.mapOwnerRow(row, index + 1, staffRows)
    );
  }

  async addOwner(
    data: Omit<ParkingOwnerRecord, 'id' | 'serialNo' | 'createdAt' | 'managers' | 'guards'>,
    createdBy?: string
  ): Promise<ParkingOwnerRecord> {
    const avatarColor = data.avatarColor || this.randomColor();
    const user = await this.authService.upsertUserAccount({
      name: data.fullName,
      email: data.gmail,
      username: data.username,
      phone: data.phone,
      password: data.password,
      role: 'owner',
      status: data.status || 'active',
      assignedBuilding: data.assignedBuilding,
      avatarColor,
      avatarUrl: data.avatarUrl ?? null,
      note: data.notes,
      bio: `Owner of ${data.assignedBuilding}`,
      createdBy,
      createOnly: true,
    });

    const created = await this.getOwnerRecordById(user.id, 1);
    if (!created) {
      throw new NotFoundException('Created owner could not be loaded');
    }
    return created;
  }

  // Owner edit is partial: blank fields keep saved values, and a building change moves staff too.
  async updateOwner(
    id: string,
    changes: Partial<ParkingOwnerRecord>,
    callerId?: string
  ): Promise<ParkingOwnerRecord | null> {
    const existing = await this.getOwnerRecordById(id);
    if (!existing) return null;

    await this.authService.upsertUserAccount({
      id,
      name: changes.fullName,
      email: changes.gmail,
      username: changes.username,
      phone: changes.phone,
      password: changes.password,
      role: 'owner',
      status: changes.status,
      assignedBuilding: changes.assignedBuilding,
      avatarUrl: changes.avatarUrl,
      note: changes.notes,
      callerId,
    });

    if (changes.assignedBuilding?.trim()) {
      await this.usersRepo.updateStaffBuildingByOwner(id, changes.assignedBuilding);
    }

    return this.getOwnerRecordById(id, existing.serialNo);
  }

  async toggleOwnerStatus(id: string, callerId?: string): Promise<ParkingOwnerRecord | null> {
    const existing = await this.getOwnerRecordById(id);
    if (!existing) return null;

    const nextStatus = existing.status === 'active' ? 'inactive' : 'active';
    // An owner toggling themselves inactive would lock their whole property out.
    if (callerId && callerId === id && nextStatus === 'inactive') {
      throw new ForbiddenException('You cannot deactivate your own account');
    }
    await this.authService.upsertUserAccount({
      id,
      role: 'owner',
      status: nextStatus,
      callerId,
    });

    return this.getOwnerRecordById(id, existing.serialNo);
  }

  // Linked records block hard delete; setting the owner inactive is the safe alternative.
  async deleteOwner(id: string, callerId?: string): Promise<void> {
    if (callerId && callerId === id) {
      throw new ForbiddenException('You cannot delete your own account');
    }
    if (!this.usersRepo.isValidUuid(id)) {
      throw new NotFoundException('Owner not found');
    }
    try {
      // One transaction: staff are never deleted when the owner delete itself fails.
      const result = await this.usersRepo.deleteOwnerWithStaff(id, callerId);
      if (result === 'not-found') {
        throw new NotFoundException('Owner not found');
      }
      if (result === 'not-owner') {
        throw new BadRequestException(
          'Only owner accounts can be deleted here; super-admin and staff accounts are blocked.'
        );
      }
    } catch (err: unknown) {
      const pgCode = (err as { code?: string })?.code;
      if (pgCode === '23503') {
        throw new BadRequestException(
          'Cannot delete owner because linked parking floors, registrations, or payments exist. Set status to inactive instead.'
        );
      }
      throw err;
    }
  }

  async addStaff(
    ownerId: string,
    data: {
      name: string;
      gmail: string;
      username: string;
      password?: string;
      phone: string;
      role: 'manager' | 'guard';
      status?: 'active' | 'inactive';
      avatarUrl?: string;
    },
    createdBy?: string
  ): Promise<StaffMemberRecord> {
    const parentOwner = await this.getOwnerRecordById(ownerId);
    if (!parentOwner) {
      throw new NotFoundException(`Owner ${ownerId} not found`);
    }

    // No staff cap: an owner may have any number of managers and guards.
    const user = await this.authService.upsertUserAccount({
      name: data.name,
      email: data.gmail,
      username: data.username,
      phone: data.phone,
      password: data.password,
      role: data.role,
      status: data.status || 'active',
      ownerId,
      assignedBuilding: parentOwner.assignedBuilding,
      avatarColor: this.randomColor(),
      avatarUrl: data.avatarUrl ?? null,
      bio: `${data.role === 'manager' ? 'Parking Operations Manager' : 'Security Guard'} at ${parentOwner.assignedBuilding}`,
      createdBy,
      createOnly: true,
    });

    // The plaintext password is NEVER returned; the caller must tell the new user their password out of band.
    return {
      id: user.id,
      staffCode: user.staffCode,
      name: user.name,
      gmail: user.email,
      username: user.username,
      phone: user.phone,
      role: data.role,
      status: user.status,
      avatarColor: user.avatarColor,
      avatarUrl: user.avatarUrl,
      joinedDate: this.formatDate(user.createdAt),
    };
  }

  // Staff edit is partial too, and the password is optional: blank keeps the old password.
  async updateStaff(
    ownerId: string,
    staffId: string,
    changes: Partial<StaffMemberRecord> & { ownerId?: string },
    callerId?: string
  ): Promise<StaffMemberRecord | null> {
    const existing = await this.usersRepo.findStaffById(staffId, ownerId);
    if (!existing) return null;
    // Owner transfer validates the target owner and moves the building with the staff member.
    const targetOwnerId = changes.ownerId?.trim() || existing.owner_id || ownerId;
    const targetOwner =
      targetOwnerId !== existing.owner_id
        ? await this.getOwnerRecordById(targetOwnerId)
        : null;
    if (targetOwnerId !== existing.owner_id && !targetOwner) {
      throw new BadRequestException('Assigned owner does not match an existing owner account.');
    }

    const updated = await this.authService.upsertUserAccount({
      id: existing.id,
      name: changes.name,
      email: changes.gmail,
      username: changes.username,
      phone: changes.phone,
      password: changes.password,
      role: changes.role || existing.role,
      allowRoleChange: true,
      avatarUrl: changes.avatarUrl,
      status: changes.status,
      ownerId: targetOwnerId,
      allowOwnerTransfer: true,
      assignedBuilding: targetOwner?.assignedBuilding,
      callerId,
    });

    return {
      id: updated.id,
      staffCode: updated.staffCode,
      name: updated.name,
      gmail: updated.email,
      username: updated.username,
      phone: updated.phone,
      role: updated.role === 'manager' ? 'manager' : 'guard',
      status: updated.status,
      avatarColor: updated.avatarColor,
      avatarUrl: updated.avatarUrl,
      joinedDate: this.formatDate(updated.createdAt),
    };
  }

  async toggleStaffStatus(
    ownerId: string,
    staffId: string,
    callerId?: string
  ): Promise<StaffMemberRecord | null> {
    const existing = await this.usersRepo.findStaffById(staffId, ownerId);
    if (!existing) return null;

    const nextStatus = existing.status === 'active' ? 'inactive' : 'active';
    if (callerId && callerId === staffId && nextStatus === 'inactive') {
      throw new ForbiddenException('You cannot deactivate your own account');
    }
    return this.updateStaff(ownerId, staffId, { status: nextStatus }, callerId);
  }

  async deleteStaff(ownerId: string, staffId: string, callerId?: string): Promise<void> {
    if (callerId && callerId === staffId) {
      throw new ForbiddenException('You cannot delete your own account');
    }
    if (!this.usersRepo.isValidUuid(staffId) || !this.usersRepo.isValidUuid(ownerId)) return;
    await this.usersRepo.deleteStaffMember(ownerId, staffId);
    await this.authService.logAudit(null, 'STAFF_DELETED', 'users', staffId, { ownerId });
  }

  async syncProfileFromUser(payload: {
    id?: string;
    username?: string;
    role: 'super-admin' | 'owner' | 'manager' | 'guard';
    name?: string;
    email?: string;
    phone?: string;
    password?: string;
    bio?: string | null;
    avatarUrl?: string | null;
  }) {
    // A profile sync never changes a password, even if a caller passes one.
    const { password: _ignoredPassword, ...profile } = payload;
    // Return the saved database row so the settings page shows stored values, not guesses.
    return this.authService.upsertUserAccount(profile);
  }
}
