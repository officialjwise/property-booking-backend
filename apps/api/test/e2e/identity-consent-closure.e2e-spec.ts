import {
  AccountClosureBlocker,
  ConsentDecision,
  ConsentPurpose,
  ErrorCode,
  PlatformRole,
  type ConsentRecordView,
  type ConsentStateResponse,
  type CursorPage,
} from '@officialjwise/property-booking-contracts';
import {
  api,
  bearer,
  bootHttp,
  enableTotpOverHttp,
  grantRoleDirectly,
  legalNotices,
  registerOverHttp,
  signInOverHttp,
  signInWithTotpOverHttp,
  userIdOf,
  type HttpHarness,
} from '../support/http-harness';
import { PASSWORD } from '../support/identity-flows';
import { latestLinkToken } from '../support/identity-harness';

/** Consent and closure over HTTP, as a client drives them. ACC-032 to ACC-037. */
describe('consent and closure (e2e)', () => {
  let harness: HttpHarness;
  const http = () => harness.http();

  beforeAll(async () => {
    harness = await bootHttp();
  });

  beforeEach(async () => {
    await harness.reset();
  });

  afterAll(async () => {
    await harness.close();
  });

  it('shows consent, grants and withdraws marketing, then closes the account', async () => {
    const email = 'consenting@example.test';
    await registerOverHttp(harness, email);
    const tokens = await signInOverHttp(harness, email);
    const auth = bearer(tokens);
    const notices = await legalNotices(harness);

    const before = (await http().get(api('/me/consents')).set('Authorization', auth).expect(200))
      .body as ConsentStateResponse;
    expect(before.termsOfService.decision).toBe(ConsentDecision.Granted);
    expect(before.marketingEmail.decision).toBeNull();

    const granted = await http()
      .post(api('/me/consent-records'))
      .set('Authorization', auth)
      .send({
        purpose: ConsentPurpose.MarketingEmail,
        decision: ConsentDecision.Granted,
        noticeVersion: notices.marketing.version,
      })
      .expect(201);
    expect(granted.body).toMatchObject({
      purpose: ConsentPurpose.MarketingEmail,
      decision: ConsentDecision.Granted,
      captureMechanism: 'account_settings',
    });
    await http()
      .post(api('/me/consent-records'))
      .set('Authorization', auth)
      .send({
        purpose: ConsentPurpose.MarketingEmail,
        decision: ConsentDecision.Withdrawn,
        noticeVersion: notices.marketing.version,
      })
      .expect(201);

    const history = (
      await http().get(api('/me/consent-records?limit=10')).set('Authorization', auth).expect(200)
    ).body as CursorPage<ConsentRecordView>;
    expect(history.items.map((record) => [record.purpose, record.decision])).toEqual([
      [ConsentPurpose.MarketingEmail, ConsentDecision.Withdrawn],
      [ConsentPurpose.MarketingEmail, ConsentDecision.Granted],
      [ConsentPurpose.PrivacyNotice, ConsentDecision.Granted],
      [ConsentPurpose.TermsOfService, ConsentDecision.Granted],
    ]);

    const refused = await http()
      .post(api('/me/consent-records'))
      .set('Authorization', auth)
      .send({
        purpose: ConsentPurpose.TermsOfService,
        decision: ConsentDecision.Withdrawn,
        noticeVersion: notices.termsOfService.version,
      })
      .expect(422);
    expect(refused.body.error.details).toEqual([
      expect.objectContaining({ field: 'decision', rule: 'consentDecision' }),
    ]);

    // Signing in a moment ago counts as the step-up closure needs.
    await http().delete(api('/me')).set('Authorization', auth).expect(204);
    await http().get(api('/me')).set('Authorization', auth).expect(401);
    const signIn = await http()
      .post(api('/auth/sessions'))
      .send({ email, password: 'tangerine osprey velvet harbour' })
      .expect(401);
    expect(signIn.body.error.code).toBe(ErrorCode.INVALID_CREDENTIALS);

    // The person is told, at the address the closure erased.
    await harness.deliverOutbox();
    expect(harness.mail.messagesTo(email).map((message) => message.template)).toContain(
      'account_closed',
    );

    // The address is free again.
    await registerOverHttp(harness, email);
    await signInOverHttp(harness, email);
  });

  it('refuses to close a staff account, saying why', async () => {
    const email = 'staffer@example.test';
    await registerOverHttp(harness, email);
    const passwordOnly = await signInOverHttp(harness, email);
    const { secret } = await enableTotpOverHttp(harness, passwordOnly);
    await grantRoleDirectly(await userIdOf(harness, passwordOnly), PlatformRole.Moderator);
    const tokens = await signInWithTotpOverHttp(harness, email, secret);

    const response = await http()
      .delete(api('/me'))
      .set('Authorization', bearer(tokens))
      .expect(409);

    expect(response.body.error).toMatchObject({
      code: ErrorCode.ACCOUNT_CLOSURE_BLOCKED,
      unmetConditions: [AccountClosureBlocker.StaffRole],
    });
    await http().get(api('/me')).set('Authorization', bearer(tokens)).expect(200);
    await harness.deliverOutbox();
    expect(harness.mail.messagesTo(email).map((message) => message.template)).not.toContain(
      'account_closed',
    );
  });

  it('rejects unknown fields and values in a consent decision', async () => {
    await registerOverHttp(harness, 'strict@example.test');
    const auth = bearer(await signInOverHttp(harness, 'strict@example.test'));
    const notices = await legalNotices(harness);
    const valid = {
      purpose: ConsentPurpose.MarketingEmail,
      decision: ConsentDecision.Granted,
      noticeVersion: notices.marketing.version,
    };

    for (const body of [
      { ...valid, purpose: 'everything' },
      { ...valid, purpose: 'marketing_sms' },
      { ...valid, decision: 'maybe' },
      { ...valid, userId: '00000000-0000-4000-8000-000000000001' },
      { purpose: valid.purpose, decision: valid.decision },
    ]) {
      await http()
        .post(api('/me/consent-records'))
        .set('Authorization', auth)
        .send(body)
        .expect(422);
    }
  });

  it('offers marketing by SMS nowhere, and keeps the phone field (CR-002)', async () => {
    const email = 'no-sms@example.test';
    await http().post(api('/auth/registrations')).send({ email }).expect(202);
    await harness.deliverOutbox();
    const notices = await legalNotices(harness);
    const verification = {
      token: latestLinkToken(harness.mail, email, 'email_verification'),
      password: PASSWORD,
      displayName: 'Test Person',
      phone: '+233201234567',
      acceptedTermsVersion: notices.termsOfService.version,
      acceptedPrivacyVersion: notices.privacyNotice.version,
    };

    const refused = await http()
      .post(api('/auth/email-verifications'))
      .send({ ...verification, marketingSmsConsent: true })
      .expect(422);
    expect(refused.body.error.code).toBe(ErrorCode.VALIDATION_FAILED);
    await http().post(api('/auth/email-verifications')).send(verification).expect(204);

    const auth = bearer(await signInOverHttp(harness, email));
    const me = await http().get(api('/me')).set('Authorization', auth).expect(200);
    expect(me.body.phone).toBe('+233201234567');
    const state = await http().get(api('/me/consents')).set('Authorization', auth).expect(200);
    expect(Object.keys(state.body as ConsentStateResponse)).toEqual([
      'termsOfService',
      'privacyNotice',
      'marketingEmail',
    ]);
    await http()
      .post(api('/me/consent-records'))
      .set('Authorization', auth)
      .send({
        purpose: 'marketing_sms',
        decision: ConsentDecision.Granted,
        noticeVersion: notices.marketing.version,
      })
      .expect(422);
  });

  it('never shows another person’s consent records', async () => {
    await registerOverHttp(harness, 'mine@example.test');
    await registerOverHttp(harness, 'theirs@example.test');
    const mine = await signInOverHttp(harness, 'mine@example.test');
    const theirs = await signInOverHttp(harness, 'theirs@example.test');
    const theirId = await userIdOf(harness, theirs);

    const page = (
      await http().get(api('/me/consent-records')).set('Authorization', bearer(mine)).expect(200)
    ).body as CursorPage<ConsentRecordView & { userId?: string }>;

    expect(page.items).toHaveLength(2);
    expect(JSON.stringify(page)).not.toContain(theirId);
    expect(page.items.every((item) => !('userId' in item))).toBe(true);
  });
});
