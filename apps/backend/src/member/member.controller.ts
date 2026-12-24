import { Body, Controller, Delete, Get, HttpException, HttpStatus, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard, type AuthUser } from '../common/guards/jwt-auth.guard';
import { Permissions, PermissionsAny, PermissionsGuard } from '../common/permissions';
import { CreateMemberDto, CreateMemberInvoiceDto, RenewMemberDto, UpdateRegistrationSlotDto } from './member.dto';
import { parsePageQuery } from '../common/pagination';
import { MemberService } from './member.service';

// No route prefix: registration (/registrations) and invoice (/member/invoice) URLs stay unchanged.
@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MemberController {
  constructor(private readonly memberService: MemberService) {}

  // Public pass guessing guard: per-IP hit timestamps inside a one-minute window.
  private readonly passHits = new Map<string, number[]>();
  private readonly passFails = new Map<string, number[]>();

  // Either code opens the list so a guard (subscriptions.view) can load it and renew an expired pass.
  @Get('registrations')
  @PermissionsAny('registrations.view', 'subscriptions.view')
  async findAllRegistrations(
    @CurrentUser() user: AuthUser,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('search') search?: string,
    @Query('packageType') packageType?: string,
    @Query('vehicleType') vehicleType?: string,
    @Query('status') status?: string,
  ) {
    // List filters run in the database; only known values reach the query.
    return this.memberService.findAllRegistrations(user, parsePageQuery(limit, offset), {
      search: search?.trim().slice(0, 80) || undefined,
      packageType:
        packageType === 'Daily' || packageType === 'Monthly' ? packageType : undefined,
      vehicleType: vehicleType?.trim().slice(0, 40) || undefined,
      status: status === 'Active' || status === 'Expired' ? status : undefined,
    });
  }

  // Refund search sees exited/expired passes too, exact token/plate first.
  @Get('registrations/search')
  @Permissions('refunds.request')
  async searchRegistrations(@CurrentUser() user: AuthUser, @Query('q') q?: string) {
    return this.memberService.searchRegistrations(user, q || '');
  }

  @Post('registrations')
  @Permissions('registrations.create')
  async createRegistration(@Body() dto: CreateMemberDto, @CurrentUser() user: AuthUser) {
    const registration = await this.memberService.createRegistration(dto, user);
    return { registration };
  }

  // Renew is for every role: super-admin, owner, manager and guard.
  @Post('registrations/:id/renew')
  @Permissions('subscriptions.renew')
  async renewRegistration(
    @Param('id') id: string,
    @Body() dto: RenewMemberDto,
    @CurrentUser() user: AuthUser
  ) {
    const registration = await this.memberService.renewRegistration(id, dto, user);
    return { registration };
  }

  @Patch('registrations/:id/renew')
  @Permissions('subscriptions.renew')
  async renewRegistrationPatch(
    @Param('id') id: string,
    @Body() dto: RenewMemberDto,
    @CurrentUser() user: AuthUser
  ) {
    return this.renewRegistration(id, dto, user);
  }

  @Patch('registrations/:id/slot')
  @Permissions('parking.slots.manage')
  async updateRegistrationSlot(
    @Param('id') id: string,
    @Body() dto: UpdateRegistrationSlotDto,
    @CurrentUser() user: AuthUser
  ) {
    const registration = await this.memberService.updateRegistrationSlot(id, dto, user);
    return { registration };
  }

  // Permanent subscription exit is manage-only; gate check-out stays on entry-exit.process.
  @Patch('registrations/:id/exit')
  @Permissions('subscriptions.manage')
  async exitRegistration(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    const registration = await this.memberService.exitRegistration(id, user);
    return { registration };
  }

  @Delete('registrations/:id')
  @Permissions('subscriptions.manage')
  async deleteRegistration(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.memberService.deleteRegistration(id, user);
  }

  @Post('member/invoice')
  @Permissions('member.invoice.create')
  async createInvoice(@Body() dto: CreateMemberInvoiceDto, @CurrentUser() user: AuthUser) {
    const invoice = await this.memberService.createInvoice(dto, user);
    return { invoice };
  }

  // Sliding one-minute window check; stale IPs are dropped so the maps stay small.
  private passRateLimited(map: Map<string, number[]>, ip: string, limit: number): boolean {
    const now = Date.now();
    const recent = (map.get(ip) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) {
      map.set(ip, recent);
      return true;
    }
    recent.push(now);
    map.set(ip, recent);
    if (map.size > 5000) {
      for (const [key, hits] of map) {
        if (hits.every((t) => now - t >= 60_000)) map.delete(key);
      }
    }
    return false;
  }

  @Public()
  @Get('public/pass/:token')
  async getPublicPass(@Param('token') token: string, @Req() req: Request) {
    // req.ip is the real phone IP behind the loopback tunnel proxy (main.ts trust proxy), so each scanner gets its own bucket.
    const ip = (req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
    // Strict limits slow token guessing: 20 hits/min/IP and only 10 failed lookups/min/IP.
    const failCount = (this.passFails.get(ip) ?? []).filter(
      (t) => Date.now() - t < 60_000,
    ).length;
    if (failCount >= 10 || this.passRateLimited(this.passHits, ip, 20)) {
      throw new HttpException(
        'Too many pass checks. Please try again after 1 minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    try {
      const pass = await this.memberService.getPublicPassByToken(token);
      return { pass };
    } catch (err) {
      this.passRateLimited(this.passFails, ip, Number.MAX_SAFE_INTEGER);
      throw err;
    }
  }
}
