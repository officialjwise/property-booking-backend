import { Inject, Injectable } from '@nestjs/common';
import type { PaymentProviderModeView } from '@officialjwise/property-booking-contracts';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';

@Injectable()
export class GetPaymentProviderModeUseCase {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly auth: AuthorizationService,
  ) {}
  execute(subject: UserSubject): PaymentProviderModeView {
    this.auth.ensure(subject, Action.ReconciliationRead, { type: 'platform_setting' });
    return {
      provider: this.config.payments.provider,
      mode: 'sandbox',
      enabled: this.config.features.payments,
    };
  }
}
