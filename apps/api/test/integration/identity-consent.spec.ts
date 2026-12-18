import type { Type } from '@nestjs/common';
import {
  AuditAction,
  ConsentDecision,
  ConsentPurpose,
  ErrorCode,
  LawfulBasis,
  RetiredConsentPurpose,
  type ConsentDecisionRequest,
} from '@officialjwise/property-booking-contracts';
import type { FindOptionsWhere } from 'typeorm';
import { AuditEventEntity } from '../../src/modules/audit/infrastructure/audit-event.entity';
import { userSubject } from '../../src/modules/authorization/domain/subject';
import { GetConsentStateUseCase } from '../../src/modules/identity/application/consent/get-consent-state.use-case';
import { ListConsentRecordsUseCase } from '../../src/modules/identity/application/consent/list-consent-records.use-case';
import { RecordConsentDecisionUseCase } from '../../src/modules/identity/application/consent/record-consent-decision.use-case';
import { presentConsentState } from '../../src/modules/identity/api/presenters';
import { ConsentRecordEntity } from '../../src/modules/identity/infrastructure/entities/consent-record.entity';
import { UserEntity } from '../../src/modules/identity/infrastructure/entities/user.entity';
import { truncateAll } from '../database-harness';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import {
  createActiveUser,
  grantSmsMarketingBeforeRetirement,
  signIn,
  subjectOf,
} from '../support/identity-flows';

/** ACC-032 to ACC-035, PLT-002 for consent. */
describe('consent', () => {
  let harness: ApplicationHarness;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-06-01T09:00:00.000Z');
  });

  afterAll(async () => {
    await harness.close();
  });

  const use = <T>(type: Type<T>): T => harness.moduleRef.get(type);
  const count = <T extends object>(entity: Type<T>, where: FindOptionsWhere<T>) =>
    harness.dataSource.getRepository(entity).countBy(where);

  async function person(email: string, marketingEmailConsent = true) {
    const userId = await createActiveUser(harness, email, undefined, { marketingEmailConsent });
    const tokens = await signIn(harness, email);
    return { userId, subject: await subjectOf(harness, tokens.accessToken) };
  }

  const marketing = (decision: ConsentDecision): ConsentDecisionRequest => ({
    purpose: ConsentPurpose.MarketingEmail,
    decision,
    noticeVersion: harness.config.legal.marketingNoticeVersion,
  });
  const decide = (
    subject: Awaited<ReturnType<typeof person>>['subject'],
    request: ConsentDecisionRequest,
  ) => use(RecordConsentDecisionUseCase).execute(subject, request);
  const stateOf = async (subject: Awaited<ReturnType<typeof person>>['subject']) =>
    presentConsentState(await use(GetConsentStateUseCase).execute(subject));

  it('shows the decisions made at registration, against the versions in force (ACC-035)', async () => {
    const { subject } = await person('state@example.test');

    const state = await stateOf(subject);

    expect(state.termsOfService).toMatchObject({
      decision: ConsentDecision.Granted,
      noticeVersion: harness.config.legal.termsOfServiceVersion,
      currentNoticeVersion: harness.config.legal.termsOfServiceVersion,
      lawfulBasis: LawfulBasis.Contract,
      isWithdrawable: false,
    });
    expect(state.privacyNotice).toMatchObject({
      decision: ConsentDecision.Granted,
      lawfulBasis: LawfulBasis.LegalObligation,
      isWithdrawable: false,
    });
    expect(state.marketingEmail).toMatchObject({
      decision: ConsentDecision.Granted,
      lawfulBasis: LawfulBasis.Consent,
      isWithdrawable: true,
    });
    // Marketing by SMS is retired (CR-002): it is never asked for, so never shown.
    expect(Object.keys(state)).toEqual(['termsOfService', 'privacyNotice', 'marketingEmail']);
  });

  it('withdraws marketing as a new record, leaving the grant and the service untouched (ACC-033, ACC-034)', async () => {
    const { userId, subject } = await person('withdraw@example.test');
    const grant = await harness.dataSource
      .getRepository(ConsentRecordEntity)
      .findOneByOrFail({ userId, purpose: ConsentPurpose.MarketingEmail });

    harness.clock.advanceMinutes(5);
    const withdrawal = await decide(subject, marketing(ConsentDecision.Withdrawn));

    expect(withdrawal.id).not.toBe(grant.id);
    expect(
      await harness.dataSource.getRepository(ConsentRecordEntity).findOneByOrFail({ id: grant.id }),
    ).toEqual(grant);
    const state = await stateOf(subject);
    expect(state.marketingEmail.decision).toBe(ConsentDecision.Withdrawn);
    expect(state.termsOfService.decision).toBe(ConsentDecision.Granted);
    await expect(signIn(harness, 'withdraw@example.test')).resolves.toBeDefined();
    expect(await count(AuditEventEntity, { action: AuditAction.ConsentWithdrawn })).toBe(1);
  });

  it('takes marketing back after a withdrawal, as one more record', async () => {
    const { userId, subject } = await person('again@example.test');

    await decide(subject, marketing(ConsentDecision.Withdrawn));
    await decide(subject, marketing(ConsentDecision.Granted));

    expect((await stateOf(subject)).marketingEmail.decision).toBe(ConsentDecision.Granted);
    expect(
      await count(ConsentRecordEntity, { userId, purpose: ConsentPurpose.MarketingEmail }),
    ).toBe(3);
  });

  it('decides the current state by the order of recording, not the timestamp', async () => {
    const { subject } = await person('order@example.test');

    // The fixed clock gives both the same instant.
    await decide(subject, marketing(ConsentDecision.Withdrawn));
    await decide(subject, marketing(ConsentDecision.Granted));
    await decide(subject, marketing(ConsentDecision.Withdrawn));

    expect((await stateOf(subject)).marketingEmail.decision).toBe(ConsentDecision.Withdrawn);
  });

  it('records concurrent decisions one at a time, the last recorded being current', async () => {
    const { userId, subject } = await person('concurrent@example.test');

    await Promise.all([
      decide(subject, marketing(ConsentDecision.Withdrawn)),
      decide(subject, marketing(ConsentDecision.Granted)),
      decide(subject, marketing(ConsentDecision.Withdrawn)),
    ]);

    const [latest] = await harness.dataSource.getRepository(ConsentRecordEntity).find({
      where: { userId, purpose: ConsentPurpose.MarketingEmail },
      order: { sequence: 'DESC' },
      take: 1,
    });
    expect((await stateOf(subject)).marketingEmail.decision).toBe(latest?.decision);
  });

  it('refuses what cannot be decided here, adding no record', async () => {
    const { userId, subject } = await person('refused@example.test');
    const before = await count(ConsentRecordEntity, { userId });

    for (const request of [
      {
        purpose: ConsentPurpose.TermsOfService,
        decision: ConsentDecision.Withdrawn,
        noticeVersion: harness.config.legal.termsOfServiceVersion,
      },
      {
        purpose: ConsentPurpose.PrivacyNotice,
        decision: ConsentDecision.Withdrawn,
        noticeVersion: harness.config.legal.privacyNoticeVersion,
      },
      {
        purpose: ConsentPurpose.LocationSharing,
        decision: ConsentDecision.Granted,
        noticeVersion: harness.config.legal.marketingNoticeVersion,
      },
      { ...marketing(ConsentDecision.Granted), noticeVersion: '2020-01-01' },
    ]) {
      await expect(decide(subject, request)).rejects.toMatchObject({
        code: ErrorCode.VALIDATION_FAILED,
      });
    }
    expect(await count(ConsentRecordEntity, { userId })).toBe(before);
  });

  it('moves the accepted version on when the terms are accepted again', async () => {
    const { userId, subject } = await person('terms@example.test');
    harness.clock.advanceDays(30);

    await decide(subject, {
      purpose: ConsentPurpose.TermsOfService,
      decision: ConsentDecision.Granted,
      noticeVersion: harness.config.legal.termsOfServiceVersion,
    });

    const user = await harness.dataSource.getRepository(UserEntity).findOneByOrFail({ id: userId });
    expect(user.acceptedTermsAt).toEqual(harness.clock.now());
  });

  it('shows the history newest first, a page at a time, and never another person’s', async () => {
    const { subject } = await person('history@example.test');
    await person('other@example.test');
    await decide(subject, marketing(ConsentDecision.Withdrawn));

    const list = use(ListConsentRecordsUseCase);
    const first = await list.execute(subject, { limit: 2 });
    const second = await list.execute(subject, {
      limit: 2,
      cursor: first.pageInfo.nextCursor ?? '',
    });

    const all = [...first.items, ...second.items];
    expect(all.map((record) => [record.purpose, record.decision])).toEqual([
      [ConsentPurpose.MarketingEmail, ConsentDecision.Withdrawn],
      [ConsentPurpose.MarketingEmail, ConsentDecision.Granted],
      [ConsentPurpose.PrivacyNotice, ConsentDecision.Granted],
      [ConsentPurpose.TermsOfService, ConsentDecision.Granted],
    ]);
    expect(new Set(all.map((record) => record.userId))).toEqual(new Set([subject.userId]));
    expect(second.pageInfo.hasNextPage).toBe(false);
    await expect(list.execute(subject, { cursor: 'bm90LWEtY3Vyc29y' })).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('keeps a grant of marketing by SMS from before its retirement as history, never as a choice, and takes no new one (CR-002)', async () => {
    const { userId, subject } = await person('sms@example.test');
    await grantSmsMarketingBeforeRetirement(harness.dataSource, userId);

    const history = await use(ListConsentRecordsUseCase).execute(subject, { limit: 10 });
    expect(history.items.map((item) => [item.purpose, item.decision])).toContainEqual([
      RetiredConsentPurpose.MarketingSms,
      ConsentDecision.Granted,
    ]);
    expect(Object.keys(await stateOf(subject))).not.toContain('marketingSms');

    const before = await count(ConsentRecordEntity, { userId });
    await expect(
      decide(subject, {
        ...marketing(ConsentDecision.Granted),
        purpose: RetiredConsentPurpose.MarketingSms as unknown as ConsentPurpose,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(await count(ConsentRecordEntity, { userId })).toBe(before);
  });

  it('lets an impersonating support agent look, never decide', async () => {
    const { subject } = await person('looked@example.test');
    const impersonated = userSubject({
      ...subject,
      impersonatorId: '00000000-0000-4000-8000-000000000999',
    });

    await expect(stateOf(impersonated)).resolves.toBeDefined();
    await expect(decide(impersonated, marketing(ConsentDecision.Withdrawn))).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });
  });
});
