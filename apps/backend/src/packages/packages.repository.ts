import { ConflictException, Injectable } from '@nestjs/common';
import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../database/database.service';
import type { CreatePackageDto, UpdatePackageDto } from './packages.dto';

export interface DbPackageRow extends QueryResultRow {
  id: string;
  owner_id: string | null;
  package_name: string;
  vehicle_type: string;
  daily_price: string;
  monthly_price: string;
  discount_percent: string;
  is_active: boolean;
  description: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const PACKAGE_COLUMNS = `
  id, owner_id, package_name, vehicle_type, daily_price, monthly_price,
  discount_percent, is_active, description, created_at, updated_at
`;

@Injectable()
export class PackagesRepository {
  constructor(private readonly db: DatabaseService) {}

  async findAllForViewer(ownerId: string | null): Promise<DbPackageRow[]> {
    if (ownerId === null) {
      const res = await this.db.query<DbPackageRow>(
        `SELECT ${PACKAGE_COLUMNS}
           FROM packages
          ORDER BY created_at ASC`
      );
      return res.rows;
    }

    const res = await this.db.query<DbPackageRow>(
      `SELECT ${PACKAGE_COLUMNS}
         FROM packages
        WHERE owner_id IS NULL OR owner_id = $1
        ORDER BY created_at ASC`,
      [ownerId]
    );
    return res.rows;
  }

  async findByIdForViewer(id: string, ownerId: string | null): Promise<DbPackageRow | null> {
    if (ownerId === null) {
      const res = await this.db.query<DbPackageRow>(
        `SELECT ${PACKAGE_COLUMNS}
           FROM packages
          WHERE id = $1`,
        [id]
      );
      return res.rows[0] ?? null;
    }

    const res = await this.db.query<DbPackageRow>(
      `SELECT ${PACKAGE_COLUMNS}
         FROM packages
        WHERE id = $1 AND (owner_id IS NULL OR owner_id = $2)`,
      [id, ownerId]
    );
    return res.rows[0] ?? null;
  }

  async isOwnerAccount(ownerId: string): Promise<boolean> {
    const res = await this.db.query(
      `SELECT id FROM users WHERE id = $1 AND role = 'owner' LIMIT 1`,
      [ownerId]
    );
    return !!res.rows[0];
  }

  async insert(dto: CreatePackageDto, ownerId: string | null): Promise<DbPackageRow> {
    const name = dto.name.trim();
    const vehicleType = dto.vehicleType.trim();
    // One active package per vehicle type in one scope, so pricing can never switch silently to a newer row.
    const existing = await this.db.query<DbPackageRow>(
      `SELECT ${PACKAGE_COLUMNS} FROM packages
        WHERE is_active = TRUE
          AND LOWER(BTRIM(vehicle_type)) = LOWER($1)
          AND owner_id IS NOT DISTINCT FROM $2
        ORDER BY created_at ASC`,
      [vehicleType, ownerId]
    );
    if (existing.rows[0]) {
      const row = existing.rows[0];
      const samePackage =
        row.package_name.trim().toLowerCase() === name.toLowerCase() &&
        Number(row.daily_price) === Number(dto.dailyPrice) &&
        Number(row.monthly_price) === Number(dto.monthlyPrice) &&
        Number(row.discount_percent) === Number(dto.discountPercent ?? 0);
      // Auto-seed of the identical package returns it; any other second package for the type is blocked.
      if (existing.rows.length === 1 && samePackage) return row;
      throw new ConflictException(
        `An active ${vehicleType} package already exists ("${row.package_name}"). Edit that package instead of creating another ${vehicleType} package.`,
      );
    }

    const res = await this.db.query<DbPackageRow>(
      `INSERT INTO packages
         (owner_id, package_name, vehicle_type, daily_price, monthly_price, discount_percent, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${PACKAGE_COLUMNS}`,
      [
        ownerId,
        name,
        vehicleType,
        dto.dailyPrice,
        dto.monthlyPrice,
        dto.discountPercent ?? 0,
        dto.description ?? null,
      ]
    );
    return res.rows[0];
  }

  // No owner filter: any owner or manager may edit any package, global (owner_id NULL) ones included.
  async update(id: string, dto: UpdatePackageDto): Promise<DbPackageRow | null> {
    const currentRes = await this.db.query<DbPackageRow>(
      `SELECT ${PACKAGE_COLUMNS} FROM packages WHERE id = $1 LIMIT 1`,
      [id]
    );
    const current = currentRes.rows[0];
    if (!current) return null;
    const nextType = (dto.vehicleType ?? current.vehicle_type).trim();
    const nextOwnerId = dto.ownerId !== undefined ? dto.ownerId : current.owner_id;
    if (current.is_active) {
      const clash = await this.db.query<{ package_name: string }>(
        `SELECT package_name FROM packages
          WHERE is_active = TRUE AND id <> $1
            AND LOWER(BTRIM(vehicle_type)) = LOWER($2)
            AND owner_id IS NOT DISTINCT FROM $3
          LIMIT 1`,
        [id, nextType, nextOwnerId]
      );
      if (clash.rows[0]) {
        throw new ConflictException(
          `An active ${nextType} package already exists ("${clash.rows[0].package_name}"). Edit that package instead of changing this one to ${nextType}.`,
        );
      }
    }
    dto = {
      ...dto,
      name: dto.name?.trim(),
      vehicleType: dto.vehicleType?.trim(),
    };
    const fields: string[] = [];
    const values: unknown[] = [];

    const add = (column: string, value: unknown) => {
      if (value !== undefined) {
        values.push(value);
        fields.push(`${column} = $${values.length}`);
      }
    };

    add('package_name', dto.name);
    add('vehicle_type', dto.vehicleType);
    add('daily_price', dto.dailyPrice);
    add('monthly_price', dto.monthlyPrice);
    add('discount_percent', dto.discountPercent);
    add('description', dto.description);
    add('owner_id', dto.ownerId);

    fields.push('updated_at = NOW()');
    values.push(id);
    const idParam = `$${values.length}`;

    const res = await this.db.query<DbPackageRow>(
      `UPDATE packages
          SET ${fields.join(', ')}
        WHERE id = ${idParam}
        RETURNING ${PACKAGE_COLUMNS}`,
      values
    );
    return res.rows[0] ?? null;
  }

  // Delete is assigned-owner only: ownerId null (super-admin) deletes any, otherwise owner_id must match exactly.
  async deactivate(id: string, ownerId: string | null): Promise<DbPackageRow | null> {
    // In-use package delete needs a replacement, or renewals would lose their price without warning.
    const currentRes = await this.db.query<DbPackageRow>(
      `SELECT ${PACKAGE_COLUMNS} FROM packages
        WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2) LIMIT 1`,
      [id, ownerId]
    );
    const current = currentRes.rows[0];
    if (!current) return null;
    if (current.is_active) {
      const inUse = await this.db.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM registrations
          WHERE package_id = $1 AND status = 'Active' AND end_date >= NOW()`,
        [id]
      );
      if (Number(inUse.rows[0]?.n || 0) > 0) {
        const replacement = await this.db.query<{ id: string }>(
          `SELECT id FROM packages
            WHERE is_active = TRUE AND id <> $1
              AND LOWER(BTRIM(vehicle_type)) = LOWER(BTRIM($2))
              AND owner_id IS NOT DISTINCT FROM $3
            LIMIT 1`,
          [id, current.vehicle_type, current.owner_id]
        );
        if (!replacement.rows[0]) {
          throw new ConflictException(
            `Package "${current.package_name}" is used by ${inUse.rows[0].n} active pass(es) and no other active ${current.vehicle_type.trim()} package can replace it. Edit its price instead, or wait until those passes expire.`,
          );
        }
      }
    }
    const res = await this.db.query<DbPackageRow>(
      `UPDATE packages
          SET is_active = FALSE, updated_at = NOW()
        WHERE id = $1 AND ($2::uuid IS NULL OR owner_id = $2)
        RETURNING ${PACKAGE_COLUMNS}`,
      [id, ownerId]
    );
    return res.rows[0] ?? null;
  }
}
