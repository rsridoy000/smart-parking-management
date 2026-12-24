import { Global, Module } from '@nestjs/common';
import { DatabaseService } from './database.service';
import { UsersRepository } from '../user-management/users.repository';

@Global()
@Module({
  providers: [DatabaseService, UsersRepository],
  exports: [DatabaseService, UsersRepository],
})
export class DatabaseModule {}
