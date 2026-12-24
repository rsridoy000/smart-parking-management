import { Module } from '@nestjs/common';
import { MemberController } from './member.controller';
import { MemberRepository } from './member.repository';
import { MemberService } from './member.service';

// Member section: registration lives inside member; route paths stay /member/invoice and /registrations.
@Module({
  controllers: [MemberController],
  providers: [MemberService, MemberRepository],
})
export class MemberModule {}
