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

function createEmailSender(config: AppConfig): EmailSender {
  switch (config.notifications.mailDriver) {
    case 'memory':
      return new MemoryEmailSender();
    case 'log':
      return new LogEmailSender(
        config.isProduction ? null : resolve(process.cwd(), '.local', 'mail'),
      );
    default:
      // No adapter is claimed until one exists and is contracted. Refusing to
      // boot is better than silently dropping every email.
      throw new Error(
        `MAIL_DRIVER=${config.notifications.mailDriver} has no adapter yet; use log or memory`,
      );
  }
}

/** The adapters behind the identity module's ports, and its derived keys. */
export const INFRASTRUCTURE_PROVIDERS: Provider[] = [
  AuthKeys,
  { provide: PASSWORD_HASHER, useFactory: createPasswordHasher },
  { provide: BREACHED_PASSWORD_CHECKER, useFactory: () => new CorpusBreachedPasswordChecker() },
  { provide: EMAIL_SENDER, inject: [APP_CONFIG], useFactory: createEmailSender },
];
