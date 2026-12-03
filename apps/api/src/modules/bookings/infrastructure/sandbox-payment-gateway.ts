import { Inject, Injectable } from '@nestjs/common';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import type { PaymentGateway } from '../domain/payment-gateway';

export const SANDBOX_PROVIDER = 'sandbox';

/** The header the sandbox signs its events in: HMAC-SHA256 of the raw body, hex. */
export const SANDBOX_SIGNATURE_HEADER = 'x-sandbox-signature';

/**
 * A deterministic, in-process stand-in for a payment provider. No network,
 * no credentials, no money: it hands out references and signs and verifies
 * events with the configured webhook secret. Production refuses it with
 * payments on, and refuses a placeholder secret.
 */
@Injectable()
export class SandboxPaymentGateway implements PaymentGateway {
  readonly provider = SANDBOX_PROVIDER;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  createIntent(): { readonly providerReference: string } {
    return { providerReference: `sbx_${randomBytes(12).toString('hex')}` };
  }

  /** What the sandbox's own checkout signs an event with. */
  sign(rawBody: Buffer): string {
    return createHmac('sha256', this.config.payments.webhookSecret).update(rawBody).digest('hex');
  }

  verify(rawBody: Buffer, signature: string | undefined): boolean {
    if (signature === undefined || !/^[0-9a-f]{64}$/.test(signature)) {
      return false;
    }
    const expected = Buffer.from(this.sign(rawBody), 'hex');
    return timingSafeEqual(expected, Buffer.from(signature, 'hex'));
  }
}
