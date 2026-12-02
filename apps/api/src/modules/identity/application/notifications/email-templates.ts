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

const SECURITY_NOTICES: Readonly<Record<SecurityNotice, { subject: string; body: string }>> = {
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
};

export function securityNoticeEmail(notice: SecurityNotice): RenderedEmail {
  const { subject, body } = SECURITY_NOTICES[notice];
  return {
    template: `security_notice.${notice}`,
    subject,
    text: lines('Hello,', '', body, '', NOT_YOU),
  };
}

function origin(url: string): string {
  return url.replace(/\/+$/, '');
}

function lines(...parts: string[]): string {
  return parts.join('\n');
}
