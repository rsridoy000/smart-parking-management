import { Controller, Get } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { Public } from '../common/decorators/public.decorator';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DatabaseService) {}

  @Public()
  @Get()
  async check() {
    const database = await this.db.ping();
    // Public health shows liveness only; DB name, table count and errors stay internal.
    return {
      status: database.connected ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
    };
  }
}
