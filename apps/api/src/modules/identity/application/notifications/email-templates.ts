import type { ReportReason } from '@officialjwise/property-booking-contracts';
import { type EmailContent, renderEmailHtml, renderEmailText } from './email-html';
import type { SecurityNotice } from './identity-events';

/**
 * Transactional email. Each message is written once, as content, and sent as
 * both HTML and a plain-text alternative rendered from it (`email-html.ts`).
 * No tracking pixels, no remote images, nothing a mail client has to fetch.
 *
 * Links are built from the configured frontend origin, never from a request's
 * Host header, so a forged Host cannot point a reset link at an attacker
 * (OWASP Forgot Password cheat sheet). Tokens go in the URL fragment, which
 * browsers never send to a server, so a link opened in a browser does not put
 * the token in an access log or a `Referer` header.
 */
export interface RenderedEmail {
  readonly template: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

function render(template: string, content: EmailContent): RenderedEmail {
  return {
    template,
    subject: content.subject,
    text: renderEmailText(content),
    html: renderEmailHtml(content),
  };
}

const NOT_YOU =
  'If this was not you, change your password now and contact support. Nobody from the platform will ever ask for your password.';

export function emailVerificationEmail(webAppUrl: string, token: string): RenderedEmail {
  return render('email_verification', {
    subject: 'Confirm your email address',
    paragraphs: [
      'Use this link to confirm your email address and finish creating your account. It works once and expires in 15 minutes.',
    ],
    action: {
      label: 'Confirm your email address',
      url: `${origin(webAppUrl)}/verify-email#token=${token}`,
    },
    closing: ['If you did not ask for this, ignore this email. Nothing happens without the link.'],
  });
}

export function passwordResetEmail(webAppUrl: string, token: string): RenderedEmail {
  return render('password_reset', {
    subject: 'Reset your password',
    paragraphs: [
      'Use this link to choose a new password. It works once and expires in 15 minutes.',
      'Choosing a new password signs you out on every device.',
    ],
    action: {
      label: 'Choose a new password',
      url: `${origin(webAppUrl)}/password-reset/confirm#token=${token}`,
    },
    closing: ['If you did not ask for this, ignore this email. Your password has not changed.'],
  });
}

export function existingAccountNoticeEmail(webAppUrl: string): RenderedEmail {
  return render('existing_account_registration', {
    subject: 'Someone tried to create an account with your email address',
    paragraphs: [
      'Someone tried to create a new account with this email address, which already has one.',
      'If it was you, sign in instead, or reset your password here:',
    ],
    action: { label: 'Reset your password', url: `${origin(webAppUrl)}/password-reset` },
    closing: ['If it was not you, there is nothing to do. Your account has not changed.'],
  });
}

const ASK_SUPPORT = 'If you think this is a mistake, contact support.';

/**
 * Sent to the address the account had, after closure erased it. The account
 * cannot be reopened by the person, so the advice is to contact support, and
 * to secure the email account, since that is how a session is usually won.
 */
export function accountClosedEmail(): RenderedEmail {
  return render('account_closed', {
    subject: 'Your account was closed',
    paragraphs: [
      'The account registered to this email address was just closed from a signed-in device. Every device has been signed out and the personal details on the account have been erased. This address can now be used to create a new account.',
      'If this was not you, contact support straight away: someone may have had access to your account. Change the password of this email account too. Nobody from the platform will ever ask for your password.',
    ],
  });
}

interface NoticeText {
  readonly subject: string;
  readonly body: string;
  /** A paragraph built from the notice's details, after the body. */
  readonly detail?: (details: Readonly<Record<string, string>>) => string;
  /** What to do if it was not expected. Defaults to securing the account. */
  readonly footer?: string;
}

/** A warning's reason code, as its owner reads it (ADM-022). */
const WARNING_REASONS: Readonly<Record<ReportReason, string>> = {
  fraud: 'fraud or an attempt to deceive',
  illegal_content: 'illegal content',
  personal_data: "sharing someone's personal details",
  misleading: 'misleading information',
  offensive: 'offensive content or behaviour',
  spam: 'spam',
  other: 'breaking our rules',
};

function warningReason(details: Readonly<Record<string, string>>): string {
  const code = details['reasonCode'] as ReportReason | undefined;
  return `The reason: ${(code && WARNING_REASONS[code]) ?? WARNING_REASONS.other}. You can read the warning in your account.`;
}

const SECURITY_NOTICES: Readonly<Record<SecurityNotice, NoticeText>> = {
  refresh_token_reuse: {
    subject: 'We signed you out to protect your account',
    body:
      'A sign-in token for your account was used twice, which can mean it was copied. ' +
      'We ended that session on every device that shared it. Sign in again to continue.',
  },
  password_reset: {
    subject: 'Your password was reset',
    body:
      'The password for your account was just reset using a link sent to this address. ' +
      'Every device that was signed in has been signed out.',
  },
  password_changed: {
    subject: 'Your password was changed',
    body:
      'The password for your account was just changed from a signed-in device. ' +
      'Every other device that was signed in has been signed out.',
  },
  authenticator_added: {
    subject: 'Two-step verification was set up on your account',
    body:
      'An authenticator app was just set up for two-step verification on your account, replacing any earlier ' +
      'one, with a new set of recovery codes. Every other device that was signed in has been signed out.',
  },
  authenticator_removed: {
    subject: 'Two-step verification was turned off',
    body:
      'The authenticator app was removed from your account and two-step verification is now off. ' +
      'Every other device that was signed in has been signed out.',
  },
  recovery_codes_regenerated: {
    subject: 'New recovery codes were created',
    body: 'A new set of recovery codes was just created for your account. The earlier codes no longer work.',
  },
  recovery_code_used: {
    subject: 'A recovery code was used on your account',
    body:
      'One of your recovery codes was just used in place of your authenticator app. Each code works once. ' +
      'If you have lost the device with the authenticator, set up a new one and create new recovery codes.',
  },
  code_replayed: {
    subject: 'A used sign-in code was tried again',
    body:
      'A two-step verification code that had already been used on your account was presented again, and ' +
      'refused. If you did not just submit the same code twice, someone may know your password and have seen ' +
      'one of your codes.',
  },
  platform_role_granted: {
    subject: 'You were given a staff role',
    body:
      'A platform administrator gave your account a staff role. It takes effect when you sign in with ' +
      'two-step verification.',
    footer: ASK_SUPPORT,
  },
  platform_role_revoked: {
    subject: 'A staff role was removed from your account',
    body: 'A platform administrator removed a staff role from your account.',
    footer: ASK_SUPPORT,
  },
  account_suspended: {
    subject: 'Your account has been suspended',
    body: 'Your account has been suspended and every device that was signed in has been signed out.',
    footer: ASK_SUPPORT,
  },
  account_reinstated: {
    subject: 'Your account has been reinstated',
    body: 'Your account is active again. Sign in to continue.',
    footer: ASK_SUPPORT,
  },
  mfa_reset_requested: {
    subject: 'We were asked to turn off two-step verification on your account',
    body:
      'A member of our support team asked for two-step verification on your account to be turned off, usually ' +
      'because someone lost their authenticator and their recovery codes. Nothing has changed yet: a second ' +
      'administrator must first confirm who you are, by a route other than this account.',
    footer:
      'If you did not ask for this, contact support now, before it is completed. Nobody from our team will ever ask ' +
      'you for your password or a sign-in code.',
  },
  mfa_reset: {
    subject: 'Two-step verification was turned off by our support team',
    body:
      'After checking who you are, our support team turned off two-step verification on your account. Your ' +
      'authenticator and recovery codes no longer work, and every device that was signed in has been signed out. ' +
      'Sign in with your password and set up two-step verification again.',
    footer:
      'If you did not ask for this, contact support now: someone may have impersonated you. Nobody from our team ' +
      'will ever ask you for your password or a sign-in code.',
  },
  account_warned: {
    subject: 'A warning on your account',
    body:
      'Our team has given your account a warning. Nothing on your account is restricted, but a warning stays in ' +
      'its record, and we take it into account if we see the same thing again.',
    detail: warningReason,
    footer:
      'If you think this is wrong, you can appeal: open a support case about this warning from your account, ' +
      'choosing "appeal", and a member of our team will look at it again.',
  },
  impersonation_started: {
    subject: 'Our support team is viewing your account',
    body:
      'As you agreed on your support case, a member of our support team has begun viewing the site as you see ' +
      'it, for up to 30 minutes, to help with the case. They can only look: they cannot change anything, make ' +
      'or answer a booking, send a message, or change your password, your two-step verification or your ' +
      'consents. Everything they do is recorded.',
    footer:
      'You can stop it at any time by withdrawing your consent on the support case. If you did not agree to ' +
      'this, withdraw it and tell us on the case.',
  },
  warning_withdrawn: {
    subject: 'A warning on your account was withdrawn',
    body:
      'A warning on your account has been withdrawn, and no longer stands. Your account shows it as withdrawn, ' +
      'with the reason.',
    footer: ASK_SUPPORT,
  },
  mfa_reset_refused: {
    subject: 'Two-step verification on your account was not turned off',
    body:
      'The request to turn off two-step verification on your account was refused or withdrawn. Nothing changed: ' +
      'your authenticator and recovery codes work as before.',
    footer: ASK_SUPPORT,
  },
};

export function securityNoticeEmail(
  notice: SecurityNotice,
  details: Readonly<Record<string, string>> = {},
): RenderedEmail {
  const { subject, body, detail, footer = NOT_YOU } = SECURITY_NOTICES[notice];
  const paragraphs = detail ? [body, detail(details), footer] : [body, footer];
  return render(`security_notice.${notice}`, { subject, paragraphs });
}

/** The dormant guest-payment path (ADR-0010): a payment after the hold ended. */
export function latePaymentEmail(reference: string): RenderedEmail {
  return render('late_booking_payment', {
    subject: 'Your payment arrived after your hold ended',
    paragraphs: [
      `We received a payment for booking ${reference} after its hold ended. The stay is unconfirmed. Our finance team will review the payment.`,
    ],
  });
}

export function reservationRequestedEmail(reference: string, respondBy: string): RenderedEmail {
  return render('reservation_requested', {
    subject: 'A guest asked to reserve a stay',
    paragraphs: [
      `A guest asked to reserve stay ${reference}. Accept or decline it by ${respondBy} (UTC). ` +
        'If nobody answers by then, the request expires and the nights are released.',
    ],
  });
}

/** `respondBy` is null when the stay was already accepted and stays so. */
export function reservationAmendedEmail(
  reference: string,
  arrival: string,
  departure: string,
  respondBy: string | null,
): RenderedEmail {
  return render('reservation_amended', {
    subject: 'A guest changed the dates of a stay',
    paragraphs: [
      `The guest changed stay ${reference} to arrive on ${arrival} and leave on ${departure}. ` +
        (respondBy !== null
          ? `It still needs your answer on the new dates by ${respondBy} (UTC), or it expires and the nights are released.`
          : 'It stays confirmed, on the new dates.'),
    ],
  });
}

export function reservationAcceptedEmail(reference: string): RenderedEmail {
  return render('reservation_accepted', {
    subject: 'Your stay is confirmed',
    paragraphs: [
      `Your request for stay ${reference} was accepted. You settle payment directly with the host; nothing is charged through us.`,
    ],
  });
}

/** The reason is the host's own words, escaped in the HTML like everything else. */
export function reservationDeclinedEmail(reference: string, reason: string): RenderedEmail {
  return render('reservation_declined', {
    subject: 'Your stay request was declined',
    paragraphs: [`Your request for stay ${reference} was declined. The host said: ${reason}`],
  });
}

export function reservationExpiredEmail(reference: string): RenderedEmail {
  return render('reservation_expired', {
    subject: 'Your stay request expired',
    paragraphs: [
      `Nobody answered your request for stay ${reference} in time, so it has expired and the dates were released. You can ask for them again.`,
    ],
  });
}

/** The dormant payout path (ADR-0010): only the account's last digits are named. */
export function payoutDetailsChangedEmail(
  organizationName: string,
  accountEnding: string,
): RenderedEmail {
  return render('payout_details_changed', {
    subject: 'Your organization’s payout details were changed',
    paragraphs: [
      `The account that ${organizationName} is paid out to was changed to one ending ${accountEnding}. ` +
        'Payouts are paused until the new details are verified. If you did not expect this change, contact support at once.',
    ],
  });
}

function origin(url: string): string {
  return url.replace(/\/+$/, '');
}
