import type { SecurityNotice } from './identity-events';

/**
 * Transactional email text. Plain text on purpose: no tracking pixels, no
 * remote images, nothing a mail client has to fetch.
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
}

const NOT_YOU =
  'If this was not you, change your password now and contact support. Nobody from the platform will ever ask for your password.';

export function emailVerificationEmail(webAppUrl: string, token: string): RenderedEmail {
  return {
    template: 'email_verification',
    subject: 'Confirm your email address',
    text: lines(
      'Hello,',
      '',
      'Use this link to confirm your email address and finish creating your account.',
      'It works once and expires in 15 minutes.',
      '',
      `${origin(webAppUrl)}/verify-email#token=${token}`,
      '',
      'If you did not ask for this, ignore this email. Nothing happens without the link.',
    ),
  };
}

export function passwordResetEmail(webAppUrl: string, token: string): RenderedEmail {
  return {
    template: 'password_reset',
    subject: 'Reset your password',
    text: lines(
      'Hello,',
      '',
      'Use this link to choose a new password. It works once and expires in 15 minutes.',
      'Choosing a new password signs you out on every device.',
      '',
      `${origin(webAppUrl)}/password-reset/confirm#token=${token}`,
      '',
      'If you did not ask for this, ignore this email. Your password has not changed.',
    ),
  };
}

export function existingAccountNoticeEmail(webAppUrl: string): RenderedEmail {
  return {
    template: 'existing_account_registration',
    subject: 'Someone tried to create an account with your email address',
    text: lines(
      'Hello,',
      '',
      'Someone tried to create a new account with this email address, which already has one.',
      `If it was you, sign in instead, or reset your password at ${origin(webAppUrl)}/password-reset.`,
      '',
      'If it was not you, there is nothing to do. Your account has not changed.',
    ),
  };
}

const ASK_SUPPORT = 'If you think this is a mistake, contact support.';

/**
 * Sent to the address the account had, after closure erased it. The account
 * cannot be reopened by the person, so the advice is to contact support, and
 * to secure the email account, since that is how a session is usually won.
 */
export function accountClosedEmail(): RenderedEmail {
  return {
    template: 'account_closed',
    subject: 'Your account was closed',
    text: lines(
      'Hello,',
      '',
      'The account registered to this email address was just closed from a signed-in device.',
      'Every device has been signed out and the personal details on the account have been erased.',
      'This address can now be used to create a new account.',
      '',
      'If this was not you, contact support straight away: someone may have had access to your',
      'account. Change the password of this email account too. Nobody from the platform will ever',
      'ask for your password.',
    ),
  };
}

interface NoticeText {
  readonly subject: string;
  readonly body: string;
  /** What to do if it was not expected. Defaults to securing the account. */
  readonly footer?: string;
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
};

export function securityNoticeEmail(notice: SecurityNotice): RenderedEmail {
  const { subject, body, footer = NOT_YOU } = SECURITY_NOTICES[notice];
  return {
    template: `security_notice.${notice}`,
    subject,
    text: lines('Hello,', '', body, '', footer),
  };
}

function origin(url: string): string {
  return url.replace(/\/+$/, '');
}

function lines(...parts: string[]): string {
  return parts.join('\n');
}
