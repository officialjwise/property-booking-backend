import {
  accountClosedEmail,
  emailVerificationEmail,
  existingAccountNoticeEmail,
  latePaymentEmail,
  passwordResetEmail,
  payoutDetailsChangedEmail,
  reservationAcceptedEmail,
  reservationAmendedEmail,
  reservationDeclinedEmail,
  reservationExpiredEmail,
  reservationRequestedEmail,
  securityNoticeEmail,
  type RenderedEmail,
} from './email-templates';
import { SecurityNotice } from './identity-events';

describe('security notice emails', () => {
  it.each(Object.values(SecurityNotice))(
    'renders %s as plain text with no link or secret',
    (notice) => {
      const email = securityNoticeEmail(notice);

      expect(email.template).toBe(`security_notice.${notice}`);
      expect(email.subject.length).toBeGreaterThan(0);
      expect(email.text).not.toMatch(/https?:\/\/|#token=|secret=/i);
    },
  );

  it('tells the person to secure their account when they may not have made the change', () => {
    for (const notice of [
      SecurityNotice.PasswordChanged,
      SecurityNotice.AuthenticatorAdded,
      SecurityNotice.AuthenticatorRemoved,
      SecurityNotice.RecoveryCodeUsed,
    ]) {
      expect(securityNoticeEmail(notice).text).toContain('change your password now');
    }
  });

  it('points to support, not to the password, when staff made the change', () => {
    for (const notice of [
      SecurityNotice.AccountSuspended,
      SecurityNotice.AccountReinstated,
      SecurityNotice.PlatformRoleGranted,
      SecurityNotice.PlatformRoleRevoked,
    ]) {
      const { text } = securityNoticeEmail(notice);
      expect(text).toContain('contact support');
      expect(text).not.toContain('change your password now');
    }
  });
});

describe('the account closed email', () => {
  it('says what happened and what to do if it was not them, with no link', () => {
    const email = accountClosedEmail();

    expect(email.template).toBe('account_closed');
    expect(email.subject).toBe('Your account was closed');
    expect(email.text).toContain('If this was not you, contact support straight away');
    expect(email.text).not.toMatch(/https?:\/\/|#token=|secret=/i);
  });
});

const WEB_APP = 'https://app.example.com/';
const TOKEN = 'one-time-token_value-1';

/** Every email the platform sends today, each rendered once. */
const EVERY_EMAIL: readonly RenderedEmail[] = [
  emailVerificationEmail(WEB_APP, TOKEN),
  passwordResetEmail(WEB_APP, TOKEN),
  existingAccountNoticeEmail(WEB_APP),
  accountClosedEmail(),
  ...Object.values(SecurityNotice).map((notice) =>
    securityNoticeEmail(notice, { reasonCode: 'fraud' }),
  ),
  latePaymentEmail('PMTP-0001'),
  reservationRequestedEmail('PMTP-0001', '2027-01-02T10:00:00.000Z'),
  reservationAmendedEmail('PMTP-0001', '2027-01-10', '2027-01-12', '2027-01-03T10:00:00.000Z'),
  reservationAmendedEmail('PMTP-0001', '2027-01-10', '2027-01-12', null),
  reservationAcceptedEmail('PMTP-0001'),
  reservationDeclinedEmail('PMTP-0001', 'The house is being repainted.'),
  reservationExpiredEmail('PMTP-0001'),
  payoutDetailsChangedEmail('Harbour Lettings', '4321'),
];

describe('every email, as HTML for mail clients', () => {
  it.each(EVERY_EMAIL.map((email) => [email.template, email] as const))(
    '%s has an HTML part and a plain-text alternative',
    (_template, email) => {
      expect(email.html.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(email.html).toContain(`<title>${email.subject}</title>`);
      expect(email.text.startsWith('Hello,')).toBe(true);
      expect(email.text.length).toBeGreaterThan(email.subject.length);
    },
  );

  it.each(EVERY_EMAIL.map((email) => [email.template, email] as const))(
    '%s uses inline styles and tables, with nothing to fetch',
    (_template, email) => {
      // No stylesheet, class, web font, image, script or remote resource.
      expect(email.html).not.toMatch(
        /<style|<link|<img|<script|<svg|@import|@font-face|url\(|class=|src=/i,
      );
      expect(email.html).toContain('role="presentation"');
      expect(email.html).toMatch(/<td style="[^"]*font-family:/);
    },
  );

  it.each(EVERY_EMAIL.map((email) => [email.template, email] as const))(
    '%s links only to its own action, and prints that link as text too',
    (_template, email) => {
      const hrefs = [...email.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
      const urls = email.text.match(/https?:\/\/\S+/g) ?? [];
      expect(new Set(hrefs).size).toBeLessThanOrEqual(1);
      expect(urls.length).toBeLessThanOrEqual(1);
      if (urls.length === 1) {
        expect(hrefs).toEqual([urls[0], urls[0]]);
        expect(urls[0].startsWith('https://app.example.com/')).toBe(true);
      } else {
        expect(hrefs).toEqual([]);
      }
    },
  );

  it('puts the one-time link in both parts, built from the frontend address, token in the fragment', () => {
    for (const [email, path] of [
      [emailVerificationEmail(WEB_APP, TOKEN), '/verify-email'],
      [passwordResetEmail(WEB_APP, TOKEN), '/password-reset/confirm'],
    ] as const) {
      const link = `https://app.example.com${path}#token=${TOKEN}`;
      expect(email.text).toContain(link);
      expect(email.html).toContain(`href="${link}"`);
    }
  });

  it('previews the first paragraph alone, padded so the preview does not run on into the body', () => {
    const email = passwordResetEmail(WEB_APP, TOKEN);
    const preview = /<div style="display:none;[^"]*">([^<]*)<\/div>/.exec(email.html)?.[1] ?? '';

    expect(preview.startsWith('Use this link to choose a new password.')).toBe(true);
    expect(preview).toContain('&zwnj;&nbsp;&zwnj;&nbsp;');
  });

  it('escapes what a person wrote, so a host’s decline reason cannot become markup', () => {
    const email = reservationDeclinedEmail(
      'PMTP-0001',
      '<a href="https://evil.example">Click</a> & <script>alert("x")</script>',
    );

    expect(email.html).not.toContain('<script>');
    expect(email.html).not.toContain('https://evil.example"');
    expect(email.html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(email.html).toContain('&amp;');
    // The text part is plain text, and says exactly what the host wrote.
    expect(email.text).toContain('<script>alert("x")</script>');
  });

  it('keeps every sentence of the text in the HTML, so neither part says less', () => {
    for (const email of EVERY_EMAIL) {
      for (const block of email.text.split('\n\n')) {
        const escaped = block
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
        expect(email.html).toContain(escaped);
      }
    }
  });
});
