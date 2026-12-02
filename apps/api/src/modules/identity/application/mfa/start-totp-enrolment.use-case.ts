import { randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { TOTP_SECRET_BYTES, base32Encode, otpauthUri } from '../../domain/totp';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';
import { lockOwnActiveAccount } from '../shared/account-locks';
import type { RequestOrigin } from '../shared/request-origin';
import { FactorSecrets } from './factor-secrets';
import { retireFactors } from './factors';
import { MfaChange, MfaChangeEffects } from './mfa-change-effects';

export interface TotpEnrolment {
  readonly factor: MfaFactorEntity;
  /** Base32, for typing into an authenticator. Shown once, never stored in the clear. */
  readonly secret: string;
  readonly otpauthUri: string;
}

/**
 * `POST /me/mfa-factors`. ACC-026, ACC-029.
 *
 * Creates a pending authenticator and shows its secret once. Nothing changes
 * for the account until the first code confirms it: a secret that was shown
 * but never made it into an app cannot lock anyone out. Starting again
 * supersedes an earlier pending one. With an authenticator already active,
 * this is how it is replaced: the new one takes over when it is confirmed.
 */
@Injectable()
export class StartTotpEnrolmentUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly secrets: FactorSecrets,
    private readonly effects: MfaChangeEffects,
  ) {}

  async execute(subject: UserSubject, origin: RequestOrigin): Promise<TotpEnrolment> {
    this.authorization.ensure(subject, Action.MfaEnrol, { type: 'user', id: subject.userId });

    return this.dataSource.transaction(async (manager) => {
      const user = await lockOwnActiveAccount(manager, subject.userId);
      const accountName = user.email ?? subject.userId;

      const now = this.clock.now();
      const superseded = await retireFactors(manager, subject.userId, 'pending', now);

      const secret = randomBytes(TOTP_SECRET_BYTES);
      const id = randomUUID();
      const factor: MfaFactorEntity = {
        id,
        userId: subject.userId,
        type: 'totp',
        status: 'pending',
        secretCiphertext: this.secrets.seal(secret, { id, userId: subject.userId }),
        lastUsedStep: null,
        createdAt: now,
        activatedAt: null,
        removedAt: null,
      };
      await manager.getRepository(MfaFactorEntity).insert(factor);
      await this.effects.apply(manager, {
        change: MfaChange.EnrolmentStarted,
        userId: subject.userId,
        sessionId: subject.sessionId,
        target: { type: 'mfa_factor', id },
        origin,
        metadata: { supersededFactorIds: superseded },
      });

      return {
        factor,
        secret: base32Encode(secret),
        otpauthUri: otpauthUri({ issuer: this.config.auth.mfaIssuer, accountName, secret }),
      };
    });
  }
}
