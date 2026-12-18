import {
  ConsentPurpose,
  LawfulBasis,
  RetiredConsentPurpose,
  UserStatus,
} from '@officialjwise/property-booking-contracts';
import {
  LAWFUL_BASIS_BY_PURPOSE,
  canTransition,
  isAccountConsentPurpose,
  isRetiredConsentPurpose,
  isWithdrawable,
} from './account';
import { emailLocalPart, normaliseEmail } from './email';

describe('account lifecycle', () => {
  const allowed: ReadonlyArray<[UserStatus, UserStatus]> = [
    [UserStatus.PendingVerification, UserStatus.Active],
    [UserStatus.PendingVerification, UserStatus.Closed],
    [UserStatus.Active, UserStatus.Suspended],
    [UserStatus.Active, UserStatus.Closed],
    [UserStatus.Suspended, UserStatus.Active],
    [UserStatus.Suspended, UserStatus.Closed],
  ];

  const statuses = Object.values(UserStatus);
  const every = statuses.flatMap((from) => statuses.map((to) => [from, to] as const));

  it.each(every)('%s -> %s is allowed only where the lifecycle says so', (from, to) => {
    const expected = allowed.some(([a, b]) => a === from && b === to);

    expect(canTransition(from, to)).toBe(expected);
  });

  it('treats closed as final', () => {
    for (const to of statuses) {
      expect(canTransition(UserStatus.Closed, to)).toBe(false);
    }
  });
});

describe('consent lawful bases (ACC-032, ACC-033)', () => {
  it('rests marketing on consent alone, which is what makes it withdrawable', () => {
    expect(LAWFUL_BASIS_BY_PURPOSE[ConsentPurpose.MarketingEmail]).toBe(LawfulBasis.Consent);
    expect(LAWFUL_BASIS_BY_PURPOSE[RetiredConsentPurpose.MarketingSms]).toBe(LawfulBasis.Consent);
  });

  it('keeps the service relationship on a different basis from marketing', () => {
    expect(LAWFUL_BASIS_BY_PURPOSE[ConsentPurpose.TermsOfService]).toBe(LawfulBasis.Contract);
    expect(LAWFUL_BASIS_BY_PURPOSE[ConsentPurpose.PrivacyNotice]).toBe(LawfulBasis.LegalObligation);
  });

  it('names a basis for every purpose, a retired one included', () => {
    for (const purpose of [
      ...Object.values(ConsentPurpose),
      ...Object.values(RetiredConsentPurpose),
    ]) {
      expect(LAWFUL_BASIS_BY_PURPOSE[purpose]).toBeDefined();
    }
  });

  it('lets marketing alone be withdrawn on the account', () => {
    expect(Object.values(ConsentPurpose).filter(isWithdrawable)).toEqual([
      ConsentPurpose.MarketingEmail,
      ConsentPurpose.LocationSharing,
    ]);
    expect(Object.values(ConsentPurpose).filter(isAccountConsentPurpose)).toEqual([
      ConsentPurpose.TermsOfService,
      ConsentPurpose.PrivacyNotice,
      ConsentPurpose.MarketingEmail,
    ]);
  });

  it('never offers marketing by SMS, which CR-002 withdrew, but still ends a grant of it', () => {
    expect(Object.values(ConsentPurpose)).not.toContain('marketing_sms');
    expect(isAccountConsentPurpose(RetiredConsentPurpose.MarketingSms)).toBe(false);
    expect(isRetiredConsentPurpose(RetiredConsentPurpose.MarketingSms)).toBe(true);
    expect(isWithdrawable(RetiredConsentPurpose.MarketingSms)).toBe(true);
    for (const purpose of Object.values(ConsentPurpose)) {
      expect(isRetiredConsentPurpose(purpose)).toBe(false);
    }
  });
});

describe('email normalisation (ACC-003)', () => {
  it('compares addresses case-insensitively and trimmed', () => {
    expect(normaliseEmail('  Ama.Mensah@Example.TEST ')).toBe('ama.mensah@example.test');
  });

  it('folds compatibility characters so look-alikes cannot become two accounts', () => {
    expect(normaliseEmail('ａｍａ＠example.test')).toBe('ama@example.test');
  });

  it('takes the local part from the last @', () => {
    expect(emailLocalPart('ama@example.test')).toBe('ama');
    expect(emailLocalPart('no-at-sign')).toBe('no-at-sign');
  });
});
