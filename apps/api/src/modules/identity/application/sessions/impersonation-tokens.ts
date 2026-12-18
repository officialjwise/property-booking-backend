import { Injectable } from '@nestjs/common';
import { buildImpersonationTokenClaims, type ImpersonationTokenInput } from '../../domain/tokens';
import { AccessTokenService } from './access-token.service';

/**
 * Signs the bearer token for viewing the site as a user (ADM-025). Only the
 * module that records the impersonation calls it, once, after recording it.
 */
@Injectable()
export class ImpersonationTokens {
  constructor(private readonly tokens: AccessTokenService) {}

  issue(input: ImpersonationTokenInput): string {
    return this.tokens.sign(buildImpersonationTokenClaims(input));
  }
}
