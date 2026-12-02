import { Inject, Injectable } from '@nestjs/common';
import type { LegalNoticesResponse } from '@officialjwise/property-booking-contracts';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';

/** `GET /legal-notices`. The versions an acceptance must name. */
@Injectable()
export class GetLegalNoticesUseCase {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  execute(): LegalNoticesResponse {
    return {
      termsOfService: { version: this.config.legal.termsOfServiceVersion },
      privacyNotice: { version: this.config.legal.privacyNoticeVersion },
      marketing: { version: this.config.legal.marketingNoticeVersion },
    };
  }
}
