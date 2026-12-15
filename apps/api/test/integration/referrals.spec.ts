import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  OrganizationRole,
  PartnerState,
  PlatformRole,
  ReferralConversionKind,
  ReferralExclusion,
  ReferralTargetKind,
  asUuid,
} from '@officialjwise/property-booking-contracts';
import type { UserSubject } from '../../src/modules/authorization/public';
import { ANONYMOUS } from '../../src/modules/authorization/domain/subject';
import { ReferralAttribution } from '../../src/modules/partners/application/referral-attribution';
import {
  GetPartnerReferralReportUseCase,
  IssueReferralLinkUseCase,
} from '../../src/modules/partners/application/referral.use-cases';
import { UpdatePartnerUseCase } from '../../src/modules/partners/application/partner-registry.use-cases';
import { PARTNER_ROUTES } from '../../src/modules/partners/application/partner-support';
import { truncateAll } from '../database-harness';
import { feeAdministrator } from '../support/fee-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire, leadWorld, type LeadWorld } from '../support/lead-flows';
import { person, staffPerson } from '../support/organization-flows';
import { contractedPartner, type Partner } from '../support/partner-flows';
import { BROWSER, arrive, claim, listingLink, referralTerms } from '../support/referral-flows';
import { confirmedViewing, localIn } from '../support/viewing-flows';
import {
  AcceptInvitationUseCase,
  InviteMemberUseCase,
} from '../../src/modules/organizations/application/invitations/invitation.use-cases';
import {
  AssignViewingUseCase,
  ConfirmViewingUseCase,
  RequestViewingUseCase,
} from '../../src/modules/viewings/application/viewing.use-cases';

interface Refusal {
  readonly code?: string;
  readonly constraint?: string;
  readonly details?: ReadonlyArray<{ field: string; rule: string }>;
}

const START = '2027-05-03T09:00:00.000Z';
const DAY_MS = 86_400_000;
const REFERRAL_TABLES = [
  'partner_referral_terms',
  'referral_arrivals',
  'referral_attributions',
] as const;

/**
 * Phase 8 slice 5: referrals (PRT-015 to PRT-022, INV-E6). Signed links,
 * arrivals counted or excluded, claims, last-touch attribution within the
 * window, one credit per conversion whatever races, and the partner's own
 * report. Referral tracking is behind [GATE-DPIA]: on in tests, refused in
 * production at boot.
 */
describe('referrals: signed links, arrivals and last-touch attribution (PRT-015 to PRT-022, INV-E6)', () => {
  let harness: ApplicationHarness;
  let world: LeadWorld;
  let seeker: UserSubject;
  let first: Partner;
  let second: Partner;

  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const refusalOf = async (work: () => Promise<unknown>): Promise<Refusal> => {
    try {
      await work();
    } catch (error) {
      return (error as { driverError?: Refusal }).driverError ?? (error as Refusal);
    }
    throw new Error('expected a refusal, and the work succeeded');
  };
  const snapshot = async () => {
    const rows: Record<string, unknown> = {};
    for (const table of REFERRAL_TABLES) {
      rows[table] = await query(`SELECT to_jsonb(t)::text AS row FROM ${table} t ORDER BY 1`);
    }
    return rows;
  };
  const credits = () =>
    query<Array<{ conversion_kind: string; partner_id: string; terms_version: number }>>(
      `SELECT conversion_kind, partner_id, terms_version FROM referral_attributions
        ORDER BY converted_at, conversion_kind`,
    );
  const advanceDays = (days: number) => harness.clock.advanceMs(days * DAY_MS);

  beforeAll(async () => {
    harness = await bootApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await leadWorld(harness);
    await harness.deliverOutbox();
    seeker = await world.seeker.subject();
    first = await contractedPartner(harness, { legalName: 'First Referrer Ltd' });
    second = await contractedPartner(harness, { legalName: 'Second Referrer Ltd' });
  });

  /* ================================================================ links */

  it('issues a signed link to a partner with its contract in force and terms recorded, and audits both (PRT-015, PRT-016, PRT-019)', async () => {
    expect(
      await refusalOf(() => listingLink(harness, first.id, world.rentListingId)),
    ).toMatchObject({ code: ErrorCode.REFERRAL_TERMS_REQUIRED });
    expect(await referralTerms(harness, first.id)).toBe(1);
    expect(await referralTerms(harness, first.id, ReferralConversionKind.Viewing)).toBe(2);
    const link = await listingLink(harness, first.id, world.rentListingId, 'spring-2027');
    expect(link).toMatchObject({
      partnerId: first.id,
      targetKind: ReferralTargetKind.Listing,
      target: world.rentListingId,
      campaign: 'spring-2027',
    });
    expect(link.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(link.query).toContain(`sig=${link.signature}`);
    // A search and a storefront are targets too, from day one.
    const administrator = await (await feeAdministrator(harness)).subject();
    for (const [targetKind, target] of [
      [ReferralTargetKind.Search, 'intent=long_term_rent&locality=Osu'],
      [ReferralTargetKind.Storefront, world.agency],
    ] as const) {
      const issued = await harness.moduleRef
        .get(IssueReferralLinkUseCase)
        .execute(administrator, first.id, { targetKind, target });
      expect(issued.signature).toMatch(/^[0-9a-f]{64}$/);
    }
    const audits = await query<Array<{ action: string }>>(
      `SELECT action FROM audit_events WHERE target_id = $1 AND action LIKE 'partner.referral%'
        ORDER BY occurred_at, action`,
      [first.id],
    );
    expect(audits.map((row) => row.action)).toEqual([
      AuditAction.PartnerReferralTermsApproved,
      AuditAction.PartnerReferralTermsApproved,
      AuditAction.PartnerReferralLinkIssued,
      AuditAction.PartnerReferralLinkIssued,
      AuditAction.PartnerReferralLinkIssued,
    ]);
  });

  it('records nothing for a forged or altered link, or for a partner whose contract is not in force (PRT-016)', async () => {
    await referralTerms(harness, first.id);
    const link = await listingLink(harness, first.id, world.rentListingId, 'spring-2027');
    const before = await snapshot();
    for (const altered of [
      { ...link, signature: '0'.repeat(64) },
      { ...link, signature: link.signature.slice(0, 63) },
      { ...link, partnerId: asUuid(second.id) },
      { ...link, target: world.saleListingId },
      { ...link, targetKind: ReferralTargetKind.Storefront },
      { ...link, campaign: 'summer-2027' },
      { ...link, campaign: null },
    ]) {
      expect(await refusalOf(() => arrive(harness, altered, seeker))).toMatchObject({
        code: ErrorCode.REFERRAL_LINK_INVALID,
        details: [{ rule: 'signature' }],
      });
    }
    // The contract ends: the same, correctly signed link records nothing either.
    const administrator = await (await feeAdministrator(harness)).subject();
    const [partner] = await query<Array<{ version: number }>>(
      `SELECT version FROM partners WHERE id = $1`,
      [first.id],
    );
    await harness.moduleRef.get(UpdatePartnerUseCase).execute(administrator, first.id, {
      state: PartnerState.Suspended,
      version: partner!.version,
    });
    expect(await refusalOf(() => arrive(harness, link, seeker))).toMatchObject({
      code: ErrorCode.REFERRAL_LINK_INVALID,
      details: [{ rule: 'partner' }],
    });
    expect(await snapshot()).toEqual(before);
  });

  /* ============================================================= arrivals */

  it('records an arrival with its partner, campaign, target and instant for the window, and an anonymous visitor claims it once, after signing in (PRT-017)', async () => {
    await referralTerms(harness, first.id);
    const link = await listingLink(harness, first.id, world.rentListingId, 'spring-2027');
    const arrivedAt = harness.clock.now();
    const arrival = await arrive(harness, link, ANONYMOUS);
    expect(arrival).toMatchObject({
      counted: true,
      exclusion: null,
      expiresAt: new Date(arrivedAt.getTime() + 30 * DAY_MS).toISOString(),
    });
    expect(arrival.attributionToken).toMatch(/^rat_/);
    const [row] = await query<Array<Record<string, unknown>>>(`SELECT * FROM referral_arrivals`);
    expect(row).toMatchObject({
      partner_id: first.id,
      campaign: 'spring-2027',
      target_kind: 'listing',
      target: world.rentListingId,
      arrived_at: arrivedAt,
      window_days: 30,
      user_id: null,
    });
    // Only the token's hash is kept.
    expect(JSON.stringify(row)).not.toContain(arrival.attributionToken!);

    harness.clock.advanceMinutes(5);
    expect(await claim(harness, seeker, arrival.attributionToken!)).toMatchObject({
      claimed: true,
    });
    const [claimed] = await query<Array<{ user_id: string; claimed_at: Date }>>(
      `SELECT user_id, claimed_at FROM referral_arrivals`,
    );
    expect(claimed).toEqual({ user_id: world.seeker.userId, claimed_at: harness.clock.now() });
    // Once: the token is spent.
    expect(await refusalOf(() => claim(harness, seeker, arrival.attributionToken!))).toMatchObject({
      code: ErrorCode.REFERRAL_TOKEN_INVALID,
    });

    // A signed-in visitor's arrival is theirs at once, with no token.
    const signedIn = await arrive(harness, link, seeker);
    expect(signedIn).toMatchObject({ counted: true, attributionToken: null });

    // Past the window, a token claims nothing.
    const late = await arrive(harness, link, ANONYMOUS);
    advanceDays(30);
    expect(await refusalOf(() => claim(harness, seeker, late.attributionToken!))).toMatchObject({
      code: ErrorCode.REFERRAL_TOKEN_INVALID,
    });
    for (const malformed of ['', 'rat_', 'not-a-token', `rat_${'x'.repeat(200)}`]) {
      expect(await refusalOf(() => claim(harness, seeker, malformed))).toMatchObject({
        code: ErrorCode.REFERRAL_TOKEN_INVALID,
      });
    }
  });

  it('records known bots, staff and the linked organization’s own members as excluded, with the rule and no token, and none of them is credited (PRT-022)', async () => {
    await referralTerms(harness, first.id);
    const link = await listingLink(harness, first.id, world.rentListingId);
    const support = await (
      await staffPerson(harness, 'support@platform.test', [PlatformRole.SupportAgent])
    ).subject();
    const agent = await world.agent.subject();
    const cases = [
      { subject: ANONYMOUS, agent: 'Mozilla/5.0 (compatible; Googlebot/2.1)', rule: 'bot' },
      { subject: ANONYMOUS, agent: 'curl/8.4.0', rule: 'bot' },
      { subject: ANONYMOUS, agent: null, rule: 'bot' },
      { subject: ANONYMOUS, agent: '   ', rule: 'bot' },
      { subject: support, agent: BROWSER, rule: 'internal' },
      { subject: agent, agent: BROWSER, rule: 'self_referral' },
    ] as const;
    for (const each of cases) {
      expect(await arrive(harness, link, each.subject, each.agent)).toMatchObject({
        counted: false,
        exclusion: each.rule,
        attributionToken: null,
      });
    }
    const rows = await query<Array<{ exclusion: string; token_hash: string | null }>>(
      `SELECT exclusion, token_hash FROM referral_arrivals ORDER BY arrived_at, id`,
    );
    expect(rows.map((row) => row.exclusion).sort()).toEqual(
      cases.map((each) => each.rule as string).sort(),
    );
    expect(rows.every((row) => row.token_hash === null)).toBe(true);

    // Nor may staff or the organization's own members claim a signed-out
    // visitor's arrival: the token is refused to them, and stays the visitor's.
    const visit = await arrive(harness, link, ANONYMOUS);
    for (const claimant of [support, agent]) {
      expect(
        await refusalOf(() => claim(harness, claimant, visit.attributionToken!)),
      ).toMatchObject({ code: ErrorCode.REFERRAL_TOKEN_INVALID });
    }
    expect(await claim(harness, seeker, visit.attributionToken!)).toMatchObject({ claimed: true });

    // At the conversion the rules are applied again, to who the converter is
    // by then. An organization's members may neither enquire about nor ask to
    // view its own listings, so a self-referral at conversion is someone who
    // joined after asking: the seeker's viewing, confirmed once they are the
    // agency's member, credits nobody. 'credits a confirmed viewing' below is
    // the same path without the join, credited.
    expect(await referralTerms(harness, first.id, ReferralConversionKind.Viewing)).toBe(2);
    harness.clock.advanceMinutes(1);
    expect(await arrive(harness, link, seeker)).toMatchObject({ counted: true });
    harness.clock.advanceMinutes(1);
    await enquire(harness, seeker, world.rentListingId);
    const { viewing } = await harness.moduleRef.get(RequestViewingUseCase).execute(seeker, {
      listingId: world.rentListingId,
      localStart: localIn(harness, 60),
      durationMinutes: 60,
    });
    await harness.moduleRef.get(AssignViewingUseCase).execute(agent, viewing.id, {
      assigneeUserId: world.agent.userId,
      secondAttendeeUserId: null,
    });
    const { invitation } = await harness.moduleRef
      .get(InviteMemberUseCase)
      .execute(agent, world.agency, { email: world.seeker.email, role: OrganizationRole.Agent });
    await harness.moduleRef.get(AcceptInvitationUseCase).execute(seeker, invitation.id);
    harness.clock.advanceMinutes(1);
    await harness.moduleRef.get(ConfirmViewingUseCase).execute(agent, viewing.id);
    await harness.deliverOutbox();
    expect(await credits()).toEqual([]);

    // Someone granted a platform role after arriving is internal by the time
    // they enquire; their control, arriving and enquiring alike, is credited.
    expect(await referralTerms(harness, first.id, ReferralConversionKind.Enquiry)).toBe(3);
    // Enrolled in a second factor, as any platform role needs, and holding no role yet.
    const visitor = await staffPerson(harness, 'later-staff@public.test', []);
    const control = await person(harness, 'control@public.test');
    const visitors = [await visitor.subject(), await control.subject()];
    for (const each of visitors) {
      expect(await arrive(harness, link, each)).toMatchObject({ counted: true });
    }
    // As the fixtures grant a role: the grant's own flow is identity's, and proven there.
    await query(
      `INSERT INTO user_platform_roles (user_id, role, granted_at, granted_by)
       VALUES ($1, $2, now(), NULL)`,
      [visitor.userId, PlatformRole.SupportAgent],
    );
    harness.clock.advanceMinutes(1);
    const enquiries: string[] = [];
    for (const each of visitors) {
      enquiries.push((await enquire(harness, each, world.saleListingId)).enquiry.id);
    }
    await harness.deliverOutbox();
    expect(
      await query<Array<{ conversion_id: string; partner_id: string; terms_version: number }>>(
        `SELECT conversion_id, partner_id, terms_version FROM referral_attributions`,
      ),
    ).toEqual([{ conversion_id: enquiries[1], partner_id: first.id, terms_version: 3 }]);
  });

  /* ========================================================== attribution */

  it('credits a conversion to the last touch within the window, once, under the terms in force, which it records (PRT-017, PRT-018, PRT-019)', async () => {
    const firstTerms = await referralTerms(harness, first.id);
    const secondTerms = await referralTerms(harness, second.id);
    await arrive(harness, await listingLink(harness, first.id, world.rentListingId), seeker);
    advanceDays(3);
    await arrive(harness, await listingLink(harness, second.id, world.saleListingId), seeker);
    advanceDays(2);
    await enquire(harness, seeker, world.rentListingId);
    await harness.deliverOutbox();
    expect(await credits()).toEqual([
      { conversion_kind: 'enquiry', partner_id: second.id, terms_version: secondTerms },
    ]);

    // The first partner's touch comes last now; its next enquiry is its own.
    advanceDays(1);
    await arrive(harness, await listingLink(harness, first.id, world.saleListingId), seeker);
    harness.clock.advanceMinutes(1);
    await enquire(harness, seeker, world.saleListingId);
    await harness.deliverOutbox();
    // Delivered again, as at-least-once delivery may: nothing new.
    await query(`UPDATE outbox_events SET status = 'pending', attempts = 0`);
    await harness.deliverOutbox();
    expect(await credits()).toEqual([
      { conversion_kind: 'enquiry', partner_id: second.id, terms_version: secondTerms },
      { conversion_kind: 'enquiry', partner_id: first.id, terms_version: firstTerms },
    ]);
  });

  it('credits nobody when the last touch’s terms do not count the kind, never promoting an earlier partner, and nobody past the window or before the claim (PRT-018, PRT-019)', async () => {
    await referralTerms(harness, first.id, ReferralConversionKind.Enquiry);
    await referralTerms(harness, second.id, ReferralConversionKind.Viewing);
    await arrive(harness, await listingLink(harness, first.id, world.rentListingId), seeker);
    harness.clock.advanceMinutes(10);
    await arrive(harness, await listingLink(harness, second.id, world.rentListingId), seeker);
    harness.clock.advanceMinutes(10);
    await enquire(harness, seeker, world.rentListingId);
    await harness.deliverOutbox();
    // The second partner touched last and counts viewings: the first never inherits it.
    expect(await credits()).toEqual([]);

    // Past the window: an arrival 30 days and a moment old credits nothing.
    await truncateReferrals();
    await arrive(harness, await listingLink(harness, first.id, world.saleListingId), seeker);
    harness.clock.advanceMs(30 * DAY_MS + 1);
    await enquire(harness, seeker, world.saleListingId);
    await harness.deliverOutbox();
    expect(await credits()).toEqual([]);

    // Before the claim: an anonymous arrival claimed after the enquiry credits nothing for it.
    await truncateReferrals();
    const arrival = await arrive(
      harness,
      await listingLink(harness, first.id, world.saleListingId),
      ANONYMOUS,
    );
    harness.clock.advanceMinutes(1);
    const enquiry = await enquire(harness, seeker, world.saleListingId);
    harness.clock.advanceMinutes(1);
    await claim(harness, seeker, arrival.attributionToken!);
    await harness.deliverOutbox();
    expect(await credits()).toEqual([]);
    expect(enquiry.enquiry.id).toBeDefined();
  });

  it('credits a confirmed viewing to a partner whose terms count viewings (PRT-019)', async () => {
    const terms = await referralTerms(harness, first.id, ReferralConversionKind.Viewing);
    await arrive(harness, await listingLink(harness, first.id, world.rentListingId), seeker);
    harness.clock.advanceMinutes(1);
    await confirmedViewing(harness, world);
    await harness.deliverOutbox();
    // The enquiry before it is not a conversion under these terms; the viewing is.
    expect(await credits()).toEqual([
      { conversion_kind: 'viewing', partner_id: first.id, terms_version: terms },
    ]);
  });

  /* =============================================================== INV-E6 */

  it('credits one conversion once, when its deliveries race on separate connections, in rounds (INV-E6)', async () => {
    await referralTerms(harness, first.id);
    await referralTerms(harness, second.id);
    const attribution = harness.moduleRef.get(ReferralAttribution);
    for (let round = 0; round < 8; round += 1) {
      await arrive(harness, await listingLink(harness, first.id, world.rentListingId), seeker);
      harness.clock.advanceMinutes(1);
      await arrive(harness, await listingLink(harness, second.id, world.rentListingId), seeker);
      harness.clock.advanceMinutes(1);
      const conversion = {
        kind: ReferralConversionKind.Enquiry,
        id: randomUUID(),
        userId: world.seeker.userId,
        organizationId: world.agency,
        at: harness.clock.now(),
      };
      await Promise.all(Array.from({ length: 8 }, () => attribution.attribute(conversion)));
      const rows = await query<Array<{ partner_id: string }>>(
        `SELECT partner_id FROM referral_attributions WHERE conversion_id = $1`,
        [conversion.id],
      );
      expect(rows).toEqual([{ partner_id: second.id }]);
      harness.clock.advanceMinutes(1);
    }
  });

  it('refuses a second partner for a conversion already credited, in the database, whatever the order of commits (INV-E6)', async () => {
    await referralTerms(harness, first.id);
    await referralTerms(harness, second.id);
    await arrive(harness, await listingLink(harness, first.id, world.rentListingId), seeker);
    await arrive(harness, await listingLink(harness, second.id, world.rentListingId), seeker);
    const arrivals = await query<Array<{ id: string; partner_id: string }>>(
      `SELECT id, partner_id FROM referral_arrivals`,
    );
    harness.clock.advanceMinutes(1);
    for (let round = 0; round < 6; round += 1) {
      const conversionId = randomUUID();
      const results = await Promise.allSettled(
        arrivals.map((arrival) =>
          harness.dataSource.transaction((manager) =>
            manager.query(
              `INSERT INTO referral_attributions
                 (id, conversion_kind, conversion_id, converted_at, arrival_id, partner_id,
                  terms_version, attributed_at)
               VALUES ($1, 'enquiry', $2, $3, $4, $5, 1, $3)`,
              [randomUUID(), conversionId, harness.clock.now(), arrival.id, arrival.partner_id],
            ),
          ),
        ),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const refused = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected',
      );
      expect((refused?.reason as { driverError?: Refusal } | undefined)?.driverError).toMatchObject(
        { code: '23505', constraint: 'referral_attributions_once' },
      );
      harness.clock.advanceSeconds(1);
    }
  });

  /* ============================================================== guards */

  describe('the database holds the referral rules', () => {
    let arrivalId: string;
    let arrivedAtMs: number;

    beforeEach(async () => {
      await referralTerms(harness, first.id);
      await arrive(harness, await listingLink(harness, first.id, world.rentListingId), seeker);
      const [arrival] = await query<Array<{ id: string; arrived_at: Date }>>(
        `SELECT id, arrived_at FROM referral_arrivals`,
      );
      arrivalId = arrival!.id;
      arrivedAtMs = arrival!.arrived_at.getTime();
      harness.clock.advanceMinutes(1);
    });

    const credit = (overrides: Record<string, unknown> = {}) => {
      const row = {
        id: randomUUID(),
        conversion_kind: 'enquiry',
        conversion_id: randomUUID(),
        converted_at: harness.clock.now(),
        arrival_id: arrivalId,
        partner_id: first.id,
        terms_version: 1,
        attributed_at: harness.clock.now(),
        ...overrides,
      };
      const columns = Object.keys(row);
      return query(
        `INSERT INTO referral_attributions (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
    };

    const arrivalRow = async (overrides: Record<string, unknown> = {}): Promise<string> => {
      const arrivedAt = (overrides.arrived_at as Date | undefined) ?? harness.clock.now();
      const row: Record<string, unknown> = {
        id: randomUUID(),
        partner_id: first.id,
        target_kind: 'listing',
        target: world.rentListingId,
        arrived_at: arrivedAt,
        window_days: 30,
        expires_at: new Date(arrivedAt.getTime() + 30 * DAY_MS),
        exclusion: null,
        token_hash: null,
        user_id: null,
        claimed_at: null,
        ...overrides,
      };
      const columns = Object.keys(row);
      await query(
        `INSERT INTO referral_arrivals (${columns.join(', ')})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
        Object.values(row),
      );
      return row.id as string;
    };

    it('an arrival is never deleted, and changes only by its one claim', async () => {
      expect(await refusalOf(() => query(`DELETE FROM referral_arrivals`))).toMatchObject({
        code: '23514',
        constraint: 'referral_arrivals_append_only',
      });
      for (const statement of [
        `UPDATE referral_arrivals SET target = 'x'`,
        `UPDATE referral_arrivals SET arrived_at = arrived_at - interval '1 day'`,
        `UPDATE referral_arrivals SET exclusion = 'bot'`,
        `UPDATE referral_arrivals SET user_id = NULL, claimed_at = NULL`,
        `UPDATE referral_arrivals SET claimed_at = claimed_at + interval '1 minute'`,
      ]) {
        expect(await refusalOf(() => query(statement))).toMatchObject({
          code: '23514',
          constraint: 'referral_arrivals_claimed_once',
        });
      }
      // An unclaimed arrival is claimed once, by setting who and when and nothing else.
      const unclaimed = await arrivalRow({ token_hash: 'b'.repeat(64) });
      const claimIt = (extra = '') =>
        query(`UPDATE referral_arrivals SET user_id = $2, claimed_at = $3${extra} WHERE id = $1`, [
          unclaimed,
          seeker.userId,
          harness.clock.now(),
        ]);
      expect(await refusalOf(() => claimIt(`, campaign = 'moved'`))).toMatchObject({
        code: '23514',
        constraint: 'referral_arrivals_claimed_once',
      });
      await claimIt();
      expect(await refusalOf(() => claimIt())).toMatchObject({
        code: '23514',
        constraint: 'referral_arrivals_claimed_once',
      });
      expect(
        await refusalOf(() =>
          arrivalRow({ expires_at: new Date(harness.clock.nowMs() + 29 * DAY_MS) }),
        ),
      ).toMatchObject({ code: '23514', constraint: 'referral_arrivals_window_valid' });
      expect(
        await refusalOf(() => arrivalRow({ exclusion: 'bot', token_hash: 'a'.repeat(64) })),
      ).toMatchObject({ code: '23514', constraint: 'referral_arrivals_token_valid' });
    });

    it('an arrival is well formed: its target, campaign, rule, claim and token', async () => {
      const before = await snapshot();
      const now = harness.clock.nowMs();
      for (const [overrides, rule] of [
        [{ target_kind: 'payment' }, 'referral_arrivals_target_valid'],
        [{ target: '' }, 'referral_arrivals_target_valid'],
        [{ target: 'x'.repeat(501) }, 'referral_arrivals_target_valid'],
        [{ campaign: 'Spring 2027' }, 'referral_arrivals_campaign_valid'],
        [{ campaign: `c${'x'.repeat(40)}` }, 'referral_arrivals_campaign_valid'],
        [{ exclusion: 'partner' }, 'referral_arrivals_exclusion_valid'],
        [{ token_hash: 'not-a-hash' }, 'referral_arrivals_token_valid'],
        [{ user_id: seeker.userId }, 'referral_arrivals_claim_complete'],
        [{ claimed_at: new Date(now) }, 'referral_arrivals_claim_complete'],
        [
          { user_id: seeker.userId, claimed_at: new Date(now - 1) },
          'referral_arrivals_claim_complete',
        ],
      ] as const) {
        expect(await refusalOf(() => arrivalRow(overrides))).toMatchObject({
          code: '23514',
          constraint: rule,
        });
      }
      expect(await snapshot()).toEqual(before);
      // A token is one arrival's.
      await arrivalRow({ token_hash: 'd'.repeat(64) });
      expect(await refusalOf(() => arrivalRow({ token_hash: 'd'.repeat(64) }))).toMatchObject({
        code: '23505',
        constraint: 'referral_arrivals_token_once',
      });
    });

    it('a credit comes only from a counted, claimed arrival of that partner, within its window, under terms counting its kind, and never changes', async () => {
      await referralTerms(harness, second.id, ReferralConversionKind.Viewing);
      const excluded = await arrivalRow({
        exclusion: 'internal',
        user_id: seeker.userId,
        claimed_at: harness.clock.now(),
      });
      const unclaimed = await arrivalRow({ token_hash: 'c'.repeat(64) });
      const claimedLater = await arrivalRow({
        user_id: seeker.userId,
        claimed_at: new Date(harness.clock.nowMs() + 10 * 60_000),
      });
      const converted = new Date(harness.clock.nowMs() + 5 * 60_000);
      for (const [overrides, rule] of [
        [{ partner_id: second.id }, 'referral_attributions_from_arrival'],
        [{ converted_at: new Date(arrivedAtMs - 1) }, 'referral_attributions_from_arrival'],
        [{ converted_at: new Date(arrivedAtMs) }, 'referral_attributions_from_arrival'],
        [
          { converted_at: new Date(arrivedAtMs + 30 * DAY_MS + 1) },
          'referral_attributions_from_arrival',
        ],
        [{ arrival_id: excluded, converted_at: converted }, 'referral_attributions_from_arrival'],
        [{ arrival_id: unclaimed, converted_at: converted }, 'referral_attributions_from_arrival'],
        [
          { arrival_id: claimedLater, converted_at: converted },
          'referral_attributions_from_arrival',
        ],
        [{ conversion_kind: 'viewing' }, 'referral_attributions_terms_count'],
      ] as const) {
        expect(await refusalOf(() => credit(overrides))).toMatchObject({
          code: '23514',
          constraint: rule,
        });
      }
      // The window's last instant still counts, and so does a claim made before the conversion.
      await credit({ converted_at: new Date(arrivedAtMs + 30 * DAY_MS) });
      await credit({
        arrival_id: claimedLater,
        converted_at: new Date(converted.getTime() + 10 * 60_000),
      });
      for (const statement of [
        `DELETE FROM referral_attributions`,
        `UPDATE referral_attributions SET partner_id = partner_id`,
      ]) {
        expect(await refusalOf(() => query(statement))).toMatchObject({
          code: '23514',
          constraint: 'referral_attributions_append_only',
        });
      }
    });

    it('terms are numbered in order, count a kind of conversion, and never change', async () => {
      const administrator = (
        await query<Array<{ approved_by: string }>>(
          `SELECT approved_by FROM partner_referral_terms LIMIT 1`,
        )
      )[0]!.approved_by;
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO partner_referral_terms (partner_id, version, conversion_kind, approved_by, approved_at)
             VALUES ($1, 2, 'payment', $2, $3)`,
            [first.id, administrator, harness.clock.now()],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_referral_terms_kind_valid' });
      expect(
        await refusalOf(() =>
          query(
            `INSERT INTO partner_referral_terms (partner_id, version, conversion_kind, approved_by, approved_at)
             VALUES ($1, 3, 'enquiry', $2, $3)`,
            [first.id, administrator, harness.clock.now()],
          ),
        ),
      ).toMatchObject({ code: '23514', constraint: 'partner_referral_terms_in_order' });
      for (const statement of [
        `UPDATE partner_referral_terms SET conversion_kind = 'booking'`,
        `DELETE FROM partner_referral_terms`,
      ]) {
        expect(await refusalOf(() => query(statement))).toMatchObject({
          code: '23514',
          constraint: 'partner_referral_terms_immutable',
        });
      }
    });
  });

  /* ============================================================== report */

  it('reports to each partner its own arrivals and credits alone, logged, and refuses a partner not in force (PRT-021, ANL-016)', async () => {
    await referralTerms(harness, first.id);
    await referralTerms(harness, second.id);
    const firstLink = await listingLink(harness, first.id, world.rentListingId);
    await arrive(harness, firstLink, ANONYMOUS, 'curl/8.4.0');
    await arrive(harness, firstLink, seeker);
    harness.clock.advanceMinutes(1);
    await arrive(harness, await listingLink(harness, second.id, world.rentListingId), seeker);
    harness.clock.advanceMinutes(1);
    await enquire(harness, seeker, world.rentListingId);
    await harness.deliverOutbox();

    const report = harness.moduleRef.get(GetPartnerReferralReportUseCase);
    const request = (key: string) => ({
      key,
      method: 'GET',
      route: PARTNER_ROUTES.referralReport,
    });
    const period = { from: '2027-05-01', until: '2027-06-01' };
    expect(await report.execute(request(first.key), period)).toEqual({
      partnerId: first.id,
      from: '2027-05-01T00:00:00.000Z',
      until: '2027-06-01T00:00:00.000Z',
      arrivalsCounted: 1,
      arrivalsExcluded: { bot: 1, internal: 0, self_referral: 0 },
      conversions: { enquiry: 0, viewing: 0, booking: 0 },
      earnedCommission: null,
      attributionModel: 'last_touch',
      attributionWindowDays: 30,
    });
    expect(await report.execute(request(second.key), period)).toMatchObject({
      partnerId: second.id,
      arrivalsCounted: 1,
      conversions: { enquiry: 1, viewing: 0, booking: 0 },
    });
    const logged = await query<Array<{ route: string; status_code: number }>>(
      `SELECT route, status_code FROM partner_access_log WHERE partner_id = $1`,
      [first.id],
    );
    expect(logged).toEqual([{ route: PARTNER_ROUTES.referralReport, status_code: 200 }]);

    // The contract ends: the report is refused, with the reason.
    harness.clock.advanceMs(366 * DAY_MS);
    expect(await refusalOf(() => report.execute(request(first.key), period))).toMatchObject({
      code: ErrorCode.PARTNER_ACCESS_REFUSED,
      details: [{ rule: 'contract_ended' }],
    });
  });

  /** Clears referral rows between the parts of one test; the triggers refuse a DELETE. */
  async function truncateReferrals(): Promise<void> {
    await query(`TRUNCATE referral_attributions, referral_arrivals`);
    harness.clock.advanceMinutes(1);
  }
});

describe('referral tracking switched off ([GATE-DPIA], PRT-020)', () => {
  let harness: ApplicationHarness;

  beforeAll(async () => {
    harness = await bootApplication(START, { referralTracking: false });
  });

  afterAll(async () => {
    await harness.close();
  });

  it('records no arrival, issues no link, and credits no conversion', async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    const world = await leadWorld(harness);
    const seeker = await world.seeker.subject();
    const partner = await contractedPartner(harness);
    expect(
      await (async () => {
        try {
          await referralTerms(harness, partner.id);
        } catch (error) {
          return (error as { code?: string }).code;
        }
        return 'issued';
      })(),
    ).toBe(ErrorCode.FEATURE_DISABLED);
    expect(
      await (async () => {
        try {
          await arrive(
            harness,
            {
              partnerId: partner.id as never,
              targetKind: ReferralTargetKind.Listing,
              target: world.rentListingId,
              campaign: null,
              signature: '0'.repeat(64),
              query: '',
            },
            seeker,
          );
        } catch (error) {
          return (error as { code?: string }).code;
        }
        return 'recorded';
      })(),
    ).toBe(ErrorCode.FEATURE_DISABLED);
    await enquire(harness, seeker, world.rentListingId);
    await harness.deliverOutbox();
    for (const table of REFERRAL_TABLES) {
      const [row] = await harness.dataSource.query<Array<{ n: number }>>(
        `SELECT count(*)::int AS n FROM ${table}`,
      );
      expect(row!.n).toBe(0);
    }
    expect(ReferralExclusion.Bot).toBe('bot');
  });
});
