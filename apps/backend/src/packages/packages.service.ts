import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../common/guards/jwt-auth.guard';
import type { CreatePackageDto, UpdatePackageDto } from './packages.dto';
import { PackagesRepository, type DbPackageRow } from './packages.repository';

export interface PackageRecord {
  id: string;
  ownerId?: string;
  name: string;
  vehicleType: string;
  dailyPrice: number;
  monthlyPrice: number;
  discountPercent: number;
  effectiveMonthlyPrice: number;
  isActive: boolean;
  description?: string;
  createdAt: string;
  updatedAt: string;
}

// Business logic only; every query lives in PackagesRepository.
@Injectable()
export class PackagesService {
  constructor(private readonly packagesRepo: PackagesRepository) {}

  // Viewer scope: super-admin sees all packages, others see global plus own-owner packages.
  private resolveViewerOwnerId(caller?: AuthUser): string | null {
    if (!caller || caller.role === 'super-admin') return null;
    if (caller.role === 'owner') return caller.sub;
    return caller.ownerId || caller.sub;
  }

  private mapRow(row: DbPackageRow): PackageRecord {
    const monthlyPrice = Number(row.monthly_price) || 0;
    const discountPercent = Number(row.discount_percent) || 0;
    const effectiveMonthlyPrice = Math.max(
      0,
      Math.round(monthlyPrice * (1 - discountPercent / 100))
    );

    return {
      id: row.id,
      ownerId: row.owner_id ?? undefined,
      name: row.package_name,
      vehicleType: row.vehicle_type,
      dailyPrice: Number(row.daily_price) || 0,
      monthlyPrice,
      discountPercent,
      effectiveMonthlyPrice,
      isActive: row.is_active,
      description: row.description ?? undefined,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    };
  }

  async findAll(caller?: AuthUser): Promise<PackageRecord[]> {
    const ownerId = this.resolveViewerOwnerId(caller);
    const rows = await this.packagesRepo.findAllForViewer(ownerId);
    return rows.map((row) => this.mapRow(row));
  }

  async findOne(id: string, caller?: AuthUser): Promise<PackageRecord> {
    const ownerId = this.resolveViewerOwnerId(caller);
    const row = await this.packagesRepo.findByIdForViewer(id, ownerId);
    if (!row) {
      throw new NotFoundException('Package not found');
    }
    return this.mapRow(row);
  }

  async create(dto: CreatePackageDto, caller?: AuthUser): Promise<PackageRecord> {
    // Staff without an owner cannot create orphan packages under their own id.
    if (caller && caller.role !== 'super-admin' && caller.role !== 'owner' && !caller.ownerId) {
      throw new ForbiddenException('Your account has no owner assigned, so packages are blocked.');
    }
    let ownerId: string | null;
    if (!caller || caller.role === 'super-admin') {
      // Global is an explicit choice: no ownerId means every owner sees the package.
      ownerId = dto.ownerId?.trim() || null;
      if (ownerId && !(await this.packagesRepo.isOwnerAccount(ownerId))) {
        throw new BadRequestException('ownerId does not match an existing owner account.');
      }
    } else {
      ownerId = this.resolveViewerOwnerId(caller);
      if (dto.ownerId && dto.ownerId !== ownerId) {
        throw new ForbiddenException('You can only create packages for your own owner account.');
      }
    }
    const row = await this.packagesRepo.insert(dto, ownerId);
    return this.mapRow(row);
  }

  // Edit is unscoped by owner: the packages.manage permission already limits who may call this.
  async update(id: string, dto: UpdatePackageDto, caller?: AuthUser): Promise<PackageRecord> {
    // Scope change is super-admin only; other editors keep the saved scope by omitting ownerId.
    if (dto.ownerId !== undefined) {
      if (!caller || caller.role !== 'super-admin') {
        throw new ForbiddenException('Only super-admin can change a package owner scope.');
      }
      if (dto.ownerId && !(await this.packagesRepo.isOwnerAccount(dto.ownerId))) {
        throw new BadRequestException('ownerId does not match an existing owner account.');
      }
    }
    const row = await this.packagesRepo.update(id, dto);
    if (!row) {
      throw new NotFoundException('Package not found');
    }
    return this.mapRow(row);
  }

  // Delete is narrower than edit: only the assigned owner, or a manager of that owner, may delete; super-admin any.
  async remove(id: string, caller?: AuthUser): Promise<PackageRecord> {
    if (!caller || caller.role === 'guard') {
      throw new ForbiddenException('You do not have permission to delete packages.');
    }
    if (caller.role === 'manager' && !caller.ownerId) {
      throw new ForbiddenException('Your account has no owner assigned, so package delete is blocked.');
    }
    const ownerId =
      caller.role === 'super-admin'
        ? null
        : caller.role === 'owner'
          ? caller.sub
          : caller.ownerId!;
    const row = await this.packagesRepo.deactivate(id, ownerId);
    if (!row) {
      throw new NotFoundException('Package not found or access denied');
    }
    return this.mapRow(row);
  }
}
