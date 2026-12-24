import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Put,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { isDirectLoopbackRequest } from '../common/local-request';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard, type AuthUser } from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsGuard } from '../common/permissions';
import {
  CreateAllocationDto,
  CreateFloorDto,
  ReleaseAllocationDto,
  CreateZoneDto,
  ParkVehicleDto,
  UpdateParkingSettingsDto,
  UpdatePublicOriginDto,
  RenameFloorDto,
  UpdateZoneDto,
  ParkPreviewDto,
} from './parking.dto';
import { ParkingService } from './parking.service';

@Controller('parking')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ParkingController {
  constructor(private readonly parkingService: ParkingService) {}

  @Get('floors')
  @Permissions('parking.zones.view')
  async findAllFloors(@CurrentUser() user: AuthUser) {
    return this.parkingService.findAllFloors(user);
  }

  @Post('floors')
  @Permissions('parking.zones.manage')
  async createFloor(@Body() dto: CreateFloorDto, @CurrentUser() user: AuthUser) {
    return this.parkingService.createFloorWithZones(dto, user);
  }

  @Patch('floors/:id')
  @Permissions('parking.zones.manage')
  async renameFloor(
    @Param('id') id: string,
    @Body() dto: RenameFloorDto,
    @CurrentUser() user: AuthUser,
  ) {
    const floor = await this.parkingService.renameFloor(id, dto, user);
    return { floor };
  }

  @Delete('floors/:id')
  @Permissions('parking.zones.manage')
  async deleteFloor(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.parkingService.deleteFloor(id, user);
  }

  @Get('zones')
  @Permissions('parking.zones.view')
  async findAllZones(@CurrentUser() user: AuthUser) {
    return this.parkingService.findAllZones(user);
  }

  @Patch('zones/:id')
  @Permissions('parking.zones.manage')
  async updateZone(
    @Param('id') id: string,
    @Body() dto: UpdateZoneDto,
    @CurrentUser() user: AuthUser,
  ) {
    const zone = await this.parkingService.updateZone(id, dto, user);
    return { zone };
  }

  @Get('allocations')
  @Permissions('parking.slots.view')
  async findAllAllocations(@CurrentUser() user: AuthUser) {
    const allocations = await this.parkingService.findAllAllocations(user);
    return { allocations };
  }

  @Post('allocations')
  @Permissions('parking.slots.manage')
  async createAllocation(
    @Body() dto: CreateAllocationDto,
    @CurrentUser() user: AuthUser,
  ) {
    const allocation = await this.parkingService.createAllocation(dto, user);
    return { allocation };
  }

  @Post('allocations/release')
  @Permissions('parking.slots.manage')
  async releaseAllocationByKey(
    @Body() dto: ReleaseAllocationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.parkingService.releaseAllocationByKey(dto, user);
  }

  @Get('settings')
  @Permissions('parking.zones.view')
  async findSettings(
    @CurrentUser() user: AuthUser,
    @Query('ownerId') ownerId?: string,
  ) {
    const settings = await this.parkingService.findSettings(user, ownerId);
    return { settings };
  }

  @Put('settings')
  @Permissions('parking.zones.manage')
  async updateSettings(
    @Body() dto: UpdateParkingSettingsDto,
    @CurrentUser() user: AuthUser,
  ) {
    const settings = await this.parkingService.updateSettings(dto, user);
    return { settings };
  }

  // Every logged-in device reads the saved QR origin from here; no browser localStorage, no manual URL entry.
  @Get('public-origin')
  @Permissions('parking.zones.view')
  async getPublicOrigin(@CurrentUser() user: AuthUser) {
    return this.parkingService.getPublicOrigin(user);
  }

  @Put('public-origin')
  @Permissions('parking.zones.manage')
  async setPublicOrigin(@Body() dto: UpdatePublicOriginDto, @CurrentUser() user: AuthUser) {
    return this.parkingService.setPublicOrigin(dto, user);
  }

  // The tunnel script on this PC saves its URL here; direct loopback only, so LAN or tunnel visitors through a proxy can never overwrite it.
  @Public()
  @Post('public-origin/local')
  async setPublicOriginLocal(
    @Body() dto: UpdatePublicOriginDto,
    @Req() req: Request,
  ) {
    if (!isDirectLoopbackRequest(req)) {
      throw new ForbiddenException('Local tunnel save is allowed from this PC only.');
    }
    return this.parkingService.setPublicOrigin(dto);
  }

  @Post('zones')
  @Permissions('parking.zones.manage')
  async createZone(@Body() dto: CreateZoneDto, @CurrentUser() user: AuthUser) {
    const zone = await this.parkingService.createZone(dto, user);
    return { zone };
  }

  @Delete('zones/:id')
  @Permissions('parking.zones.manage')
  async deleteZone(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.parkingService.deleteZone(id, user);
  }

  // The park modal asks the backend whether the picked slot fits; the page only shows the answer.
  @Post('park-preview')
  @Permissions('parking.slots.view')
  async parkPreview(@Body() dto: ParkPreviewDto, @CurrentUser() user: AuthUser) {
    return this.parkingService.parkPreview(dto, user);
  }

  @Post('park')
  @Permissions('parking.slots.manage')
  async parkVehicle(@Body() dto: ParkVehicleDto, @CurrentUser() user: AuthUser) {
    return this.parkingService.parkVehicle(dto, user);
  }

  @Get('summary')
  @Permissions('parking.zones.view')
  async findSummary(@CurrentUser() user: AuthUser) {
    return this.parkingService.findSummary(user);
  }
}
