import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import { PackagesService } from './packages.service';
import { CreatePackageDto, UpdatePackageDto } from './packages.dto';

@Controller('packages')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class PackagesController {
  constructor(private readonly packagesService: PackagesService) {}

  @Get()
  @Permissions('packages.view')
  async findAll(@CurrentUser() user: AuthUser) {
    const packages = await this.packagesService.findAll(user);
    return { packages };
  }

  @Get(':id')
  @Permissions('packages.view')
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const pkg = await this.packagesService.findOne(id, user);
    return { package: pkg };
  }

  @Post()
  @Permissions('packages.manage')
  async create(@Body() dto: CreatePackageDto, @CurrentUser() user: AuthUser) {
    const pkg = await this.packagesService.create(dto, user);
    return { package: pkg };
  }

  @Patch(':id')
  @Permissions('packages.manage')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdatePackageDto,
    @CurrentUser() user: AuthUser
  ) {
    const pkg = await this.packagesService.update(id, dto, user);
    return { package: pkg };
  }

  @Delete(':id')
  @Permissions('packages.manage')
  async remove(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const pkg = await this.packagesService.remove(id, user);
    return { package: pkg };
  }
}
