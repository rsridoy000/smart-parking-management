import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';

// Query only; auth rules (lockout, token expiry, revocation cache) live in AuthService.
@Injectable()
export class AuthRepository {
  constructor(private readonly db: DatabaseService) {}

  async deleteExpiredRevokedTokens(): Promise<void> {
    await this.db.query('DELETE FROM revoked_tokens WHERE expires_at < NOW()');
  }

  async insertRevokedToken(
    jti: string,
    tokenType: 'access' | 'refresh',
    userId: string | null,
    expiresAt: Date
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO revoked_tokens (jti, token_type, user_id, expires_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (jti) DO NOTHING`,
      [jti, tokenType, userId, expiresAt.toISOString()]
    );
  }

  async isTokenRevoked(jti: string): Promise<boolean> {
    const res = await this.db.query<{ found: number }>(
      'SELECT 1 AS found FROM revoked_tokens WHERE jti = $1 AND expires_at > NOW() LIMIT 1',
      [jti]
    );
    return res.rows.length > 0;
  }
}
