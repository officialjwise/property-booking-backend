import { accountClosedEmail, securityNoticeEmail } from './email-templates';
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
