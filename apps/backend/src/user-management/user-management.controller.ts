import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  JwtAuthGuard,
  type AuthUser,
} from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { UserManagementService } from './user-management.service';
import { AuthService } from '../auth/auth.service';
import { UsersRepository } from './users.repository';
import {
  AddStaffDto,
  CreateOwnerDto,
  SyncProfileDto,
  UpdateOwnerDto,
  UpdateStaffDto,
} from './user-management.dto';

@Controller('user-management')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class UserManagementController {
  constructor(
    private readonly userManagementService: UserManagementService,
    private readonly authService: AuthService,
    private readonly usersRepo: UsersRepository,
  ) {}

  @Get()
  @Permissions('users.view')
  async findAll(@CurrentUser() user: AuthUser) {
    if (!user) {
      throw new ForbiddenException('Authentication required');
    }
    return {
      owners: await this.userManagementService.findAllForUser(user.sub, user.role),
    };
  }

  @Post()
  @Permissions('users.create')
  async create(
    @Body() body: CreateOwnerDto,
    @CurrentUser() user: AuthUser
  ) {
    const owner = await this.userManagementService.addOwner(
      { ...body, status: body.status ?? 'active', avatarColor: body.avatarColor ?? '' },
      user?.sub
    );
    return { owner };
  }

  // H-2: changing your own password needs the current password; super-admin changing someone else's does not.
  private async assertCurrentPasswordIfSelfChange(
    caller: AuthUser,
    targetId: string,
    body: { password?: string; currentPassword?: string },
  ): Promise<void> {
    if (!body.password?.trim()) return;
    if (!caller || caller.sub !== targetId) return;
    if (!body.currentPassword?.trim()) {
      throw new BadRequestException(
        'Current password is required to change your own password',
      );
    }
    await this.authService.assertCurrentPassword(targetId, body.currentPassword);
  }

  @Patch(':id')
  @Permissions('users.update')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateOwnerDto,
    @CurrentUser() user: AuthUser
  ) {
    if (user?.role === 'owner' && user.sub !== id) {
      throw new ForbiddenException('You can only update your own owner profile');
    }
    await this.assertCurrentPasswordIfSelfChange(user, id, body);
    const ownerChanges =
      user?.role === 'super-admin' ? body : { ...body, username: undefined };
    const owner = await this.userManagementService.updateOwner(id, ownerChanges, user?.sub);
    return { owner };
  }

  @Patch(':id/toggle-status')
  @Permissions('users.manage')
  async toggleStatus(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const owner = await this.userManagementService.toggleOwnerStatus(id, user?.sub);
    return { owner };
  }

  @Delete(':id')
  @Permissions('users.manage')
  async remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    await this.userManagementService.deleteOwner(id, user?.sub);
    return { success: true };
  }

  // Staff scope: an owner touches only their own staff, a manager only their own owner's staff.
  private assertStaffScope(caller: AuthUser, ownerId: string): void {
    if (!caller) {
      throw new ForbiddenException('Authentication required');
    }
    if (caller.role === 'super-admin') return;
    if (caller.role === 'owner' && caller.sub === ownerId) return;
    if (
      caller.role === 'manager' &&
      caller.ownerId &&
      caller.ownerId === ownerId
    ) {
      return;
    }
    throw new ForbiddenException('You can only manage staff of your own property');
  }

  // A manager may only create/edit/delete GUARDs; managers are created by super-admin + owner.
  private assertManagerMayTouchStaff(caller: AuthUser, newRole?: string): void {
    if (!caller || caller.role !== 'manager') return;
    if (newRole === 'manager') {
      throw new ForbiddenException('Managers can only add guards, not managers');
    }
  }

  private async assertManagerNotTouchingManager(
    caller: AuthUser,
    ownerId: string,
    staffId: string,
  ): Promise<void> {
    if (!caller || caller.role !== 'manager') return;
    const existing = await this.usersRepo.findStaffById(staffId, ownerId);
    if (existing && existing.role === 'manager') {
      throw new ForbiddenException(
        'Managers can only manage guards. Managers are managed by super-admin or owner.',
      );
    }
  }

  @Post(':ownerId/staff')
  @Permissions('staff.create')
  async addStaff(
    @Param('ownerId') ownerId: string,
    @Body() body: AddStaffDto,
    @CurrentUser() user: AuthUser
  ) {
    this.assertStaffScope(user, ownerId);
    this.assertManagerMayTouchStaff(user, body.role);
    const staff = await this.userManagementService.addStaff(ownerId, body, user?.sub);
    return { staff };
  }

  @Patch(':ownerId/staff/:staffId')
  @Permissions('staff.update')
  async updateStaff(
    @Param('ownerId') ownerId: string,
    @Param('staffId') staffId: string,
    @Body() body: UpdateStaffDto,
    @CurrentUser() user: AuthUser
  ) {
    this.assertStaffScope(user, ownerId);
    this.assertManagerMayTouchStaff(user, body.role);
    await this.assertManagerNotTouchingManager(user, ownerId, staffId);
    await this.assertCurrentPasswordIfSelfChange(user, staffId, body);
    if (body.ownerId && body.ownerId !== ownerId && user?.role !== 'super-admin') {
      throw new ForbiddenException('Only super-admin can transfer staff to another owner.');
    }
    const staffChanges =
      user?.role === 'super-admin' ? body : { ...body, username: undefined, ownerId: undefined };
    const staff = await this.userManagementService.updateStaff(ownerId, staffId, staffChanges, user?.sub);
    return { staff };
  }

  @Patch(':ownerId/staff/:staffId/toggle-status')
  @Permissions('staff.toggle-status')
  async toggleStaffStatus(
    @Param('ownerId') ownerId: string,
    @Param('staffId') staffId: string,
    @CurrentUser() user: AuthUser
  ) {
    this.assertStaffScope(user, ownerId);
    await this.assertManagerNotTouchingManager(user, ownerId, staffId);
    const staff = await this.userManagementService.toggleStaffStatus(ownerId, staffId, user?.sub);
    return { staff };
  }

  @Delete(':ownerId/staff/:staffId')
  @Permissions('staff.delete')
  async removeStaff(
    @Param('ownerId') ownerId: string,
    @Param('staffId') staffId: string,
    @CurrentUser() user: AuthUser
  ) {
    this.assertStaffScope(user, ownerId);
    await this.assertManagerNotTouchingManager(user, ownerId, staffId);
    await this.userManagementService.deleteStaff(ownerId, staffId, user?.sub);
    return { success: true };
  }

  @Post('sync-profile')
  @Permissions('profile.sync')
  async syncProfile(
    @Body() body: SyncProfileDto,
    @CurrentUser() caller: AuthUser
  ) {
    if (!caller) {
      throw new ForbiddenException('Authentication required');
    }

    // A password is NEVER accepted here: passwords change only via change-password or the role-gated update endpoints.
    if ((body as { password?: string }).password !== undefined) {
      throw new ForbiddenException(
        'Password cannot be changed here. Use change-password for your own password.'
      );
    }

    // Settings updates only the caller's own row and never the username, for every role including super-admin.
    const user = await this.userManagementService.syncProfileFromUser({
      id: caller.sub,
      role: caller.role,
      name: body.name,
      email: body.email,
      phone: body.phone,
      bio: body.bio,
      avatarUrl: body.avatarUrl,
    });
    return { success: true, user };
  }
}
