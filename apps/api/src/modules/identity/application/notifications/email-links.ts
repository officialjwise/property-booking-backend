import { UserStatus } from '@officialjwise/property-booking-contracts';
import { OneTimeTokenPurpose } from '../../domain/tokens';
import { emailVerificationEmail, passwordResetEmail, type RenderedEmail } from './email-templates';
import { IdentityEvent } from './identity-events';

/**
 * Every kind of emailed one-time link, described once. The issuer reads it to
 * know which event to publish; the email handler reads it to know which
 * account state the link is for and how to render it.
 */
export interface EmailLink {
  readonly purpose: OneTimeTokenPurpose;
  readonly event: IdentityEvent;
  /** A link for an account that has since moved to another state is not sent. */
  readonly accountStatus: UserStatus;
  readonly render: (webAppUrl: string, token: string) => RenderedEmail;
}

export const EmailLinks = {
  EmailVerification: {
    purpose: OneTimeTokenPurpose.EmailVerification,
    event: IdentityEvent.EmailVerificationRequested,
    accountStatus: UserStatus.PendingVerification,
    render: emailVerificationEmail,
  },
  PasswordReset: {
    purpose: OneTimeTokenPurpose.PasswordReset,
    event: IdentityEvent.PasswordResetRequested,
    accountStatus: UserStatus.Active,
    render: passwordResetEmail,
  },
} as const satisfies Record<string, EmailLink>;

export const ALL_EMAIL_LINKS: readonly EmailLink[] = Object.values(EmailLinks);
