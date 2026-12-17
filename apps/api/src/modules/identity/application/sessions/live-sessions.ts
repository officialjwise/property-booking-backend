import { Injectable } from '@nestjs/common';
import type { UserSubject } from '@/modules/authorization/public';
import { AccessTokenService } from './access-token.service';
import { AuthenticateAccessTokenUseCase } from './authenticate-access-token.use-case';

export interface LiveSession {
  readonly subject: UserSubject;
  /** When the token itself stops being good, whatever else is still true. */
  readonly expiresAt: Date;
}

/**
 * Authenticates a connection that outlives a request, by the access token it
 * presented, exactly as `AccessTokenGuard` would a request arriving now. The
 * holder calls it again before each thing it delivers: a revoked session, a
 * suspension or a lost membership is then noticed there, not when the
 * connection happens to close.
 */
@Injectable()
export class LiveSessions {
  constructor(
    private readonly tokens: AccessTokenService,
    private readonly authenticate: AuthenticateAccessTokenUseCase,
  ) {}

  async open(token: string): Promise<LiveSession> {
    const { expiresAt } = this.tokens.verify(token);
    return { subject: await this.authenticate.execute(token), expiresAt };
  }
}
