import { resolve } from 'node:path';
import type { Provider } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import {
  BREACHED_PASSWORD_CHECKER,
  EMAIL_SENDER,
  PASSWORD_HASHER,
  type EmailSender,
} from '../domain/ports';
import { AuthKeys } from './auth-keys';
import { CorpusBreachedPasswordChecker } from './corpus-breached-password-checker';
import { LogEmailSender, MemoryEmailSender } from './email-senders';
import { createPasswordHasher } from './password-hashers';
import { ResendEmailSender } from './resend-email-sender';

/** Long enough for a slow provider, short enough not to stall the relay. */
const MAIL_PROVIDER_TIMEOUT_MS = 10_000;

function createEmailSender(config: AppConfig): EmailSender {
  const { mailDriver, mailFrom, resend } = config.notifications;
  switch (mailDriver) {
    case 'memory':
      return new MemoryEmailSender();
    case 'log':
      return new LogEmailSender(
        config.isProduction ? null : resolve(process.cwd(), '.local', 'mail'),
      );
    case 'resend':
      return new ResendEmailSender({
        apiKey: resend.apiKey,
        from: mailFrom,
        apiUrl: resend.apiUrl,
        timeoutMs: MAIL_PROVIDER_TIMEOUT_MS,
      });
  }
}

/** The adapters behind the identity module's ports, and its derived keys. */
export const INFRASTRUCTURE_PROVIDERS: Provider[] = [
  AuthKeys,
  { provide: PASSWORD_HASHER, useFactory: createPasswordHasher },
  { provide: BREACHED_PASSWORD_CHECKER, useFactory: () => new CorpusBreachedPasswordChecker() },
  { provide: EMAIL_SENDER, inject: [APP_CONFIG], useFactory: createEmailSender },
];
