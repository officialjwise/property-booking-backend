import type { Provider } from '@nestjs/common';
import { EmailLinkIssuer } from './email-link-issuer';
import { IdentityEmailNotifications } from './identity-email-notifications';
import { SecurityNotifications } from './security-notifications';

/** Emailed links and notices, sent from the outbox after commit. */
export const NOTIFICATION_PROVIDERS: Provider[] = [
  EmailLinkIssuer,
  IdentityEmailNotifications,
  SecurityNotifications,
];
