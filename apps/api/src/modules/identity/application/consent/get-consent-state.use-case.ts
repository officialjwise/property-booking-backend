import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { RecordedConsentPurpose } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { ACCOUNT_CONSENT_PURPOSES, type AccountConsentPurpose } from '../../domain/account';
import type { ConsentRecordEntity } from '../../infrastructure/entities/consent-record.entity';
import { latestDecisions } from './consent-state';
import { currentNoticeVersion } from './notice-versions';

export interface PurposeState {
  readonly purpose: AccountConsentPurpose;
  readonly latest: ConsentRecordEntity | null;
  readonly currentNoticeVersion: string;
}

/** `GET /me/consents`. ACC-035: where the person stands on each account purpose. */
@Injectable()
export class GetConsentStateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject): Promise<readonly PurposeState[]> {
    this.authorization.ensure(subject, Action.ConsentRead, { type: 'user', id: subject.userId });

    const latest: ReadonlyMap<RecordedConsentPurpose, ConsentRecordEntity> = await latestDecisions(
      this.dataSource.manager,
      subject.userId,
    );
    return ACCOUNT_CONSENT_PURPOSES.map((purpose) => ({
      purpose,
      latest: latest.get(purpose) ?? null,
      currentNoticeVersion: currentNoticeVersion(this.config.legal, purpose),
    }));
  }
}
