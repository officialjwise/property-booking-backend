import {
  ErrorCode,
  Header,
  ReferralConversionKind,
  ReferralExclusion,
  ReferralTargetKind,
  type PartnerReferralReport,
  type ReferralArrivalView,
  type ReferralLinkView,
  type ReferralTermsView,
} from '@officialjwise/property-booking-contracts';
import { truncateAll } from '../database-harness';
import { feeAdministrator } from '../support/fee-flows';
import { api } from '../support/http-harness';
import { bootHttpApplication, type HttpApplicationHarness } from '../support/identity-harness';
import { leadWorld, type LeadWorld } from '../support/lead-flows';
import { contractedPartner, type Partner } from '../support/partner-flows';
import { BROWSER } from '../support/referral-flows';

const START = '2027-05-03T09:00:00.000Z';

/**
 * Referrals over HTTP (PRT-015 to PRT-022): a platform administrator
 * records a partner's terms and issues it signed links; anyone arriving by
 * one is recorded, counted or excluded; a signed-out arrival is bound to
 * whoever signs in with its token, once; and the partner reads its own
 * report with its key. Referral tracking is behind [GATE-DPIA].
 */
describe('referrals over HTTP (PRT-015 to PRT-022)', () => {
  let harness: HttpApplicationHarness;
  let world: LeadWorld;
  let partner: Partner;

  const http = () => harness.http();
  const arrivals = () =>
    harness.dataSource.query<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM referral_arrivals`,
    );

  beforeAll(async () => {
    harness = await bootHttpApplication(START);
  });

  afterAll(async () => {
    await harness.close();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set(START);
    world = await leadWorld(harness);
    partner = await contractedPartner(harness);
  });

  it('issues a signed link, records an arrival by it for anyone, binds a signed-out arrival to whoever signs in, once, and reports it to the partner alone', async () => {
    const administrator = `Bearer ${(await feeAdministrator(harness)).accessToken}`;
    const seeker = `Bearer ${world.seeker.accessToken}`;
    const links = api(`/admin/partners/${partner.id}/referral-links`);
    const issue = { targetKind: ReferralTargetKind.Listing, target: world.rentListingId };

    // No terms, no link: a partner's conversions are counted under terms it agreed.
    const early = await http()
      .post(links)
      .set('Authorization', administrator)
      .send(issue)
      .expect(409);
    expect(early.body.error.code).toBe(ErrorCode.REFERRAL_TERMS_REQUIRED);
    const terms = await http()
      .post(api(`/admin/partners/${partner.id}/referral-terms`))
      .set('Authorization', administrator)
      .send({ conversionKind: ReferralConversionKind.Enquiry })
      .expect(201);
    expect(terms.body as ReferralTermsView).toMatchObject({
      partnerId: partner.id,
      version: 1,
      conversionKind: ReferralConversionKind.Enquiry,
    });
    // Signed in, but not a platform administrator: refused.
    await http().post(links).set('Authorization', seeker).send(issue).expect(403);
    const link = (
      await http()
        .post(links)
        .set('Authorization', administrator)
        .send({ ...issue, campaign: 'spring-2027' })
        .expect(201)
    ).body as ReferralLinkView;
    expect(link.query).toContain(`sig=${link.signature}`);

    const arrival = {
      partnerId: link.partnerId,
      targetKind: link.targetKind,
      target: link.target,
      campaign: link.campaign,
      signature: link.signature,
    };
    // Unknown fields are refused at the edge, and an altered link is not this
    // API's: neither records anything.
    await http()
      .post(api('/referral-arrivals'))
      .set('User-Agent', BROWSER)
      .send({ ...arrival, userId: world.seeker.userId })
      .expect(422);
    const forged = await http()
      .post(api('/referral-arrivals'))
      .set('User-Agent', BROWSER)
      .send({ ...arrival, target: world.saleListingId })
      .expect(422);
    expect(forged.body.error.code).toBe(ErrorCode.REFERRAL_LINK_INVALID);
    expect(await arrivals()).toEqual([{ n: 0 }]);

    // Anyone may arrive. Signed out, the answer carries a token to claim it with.
    const anonymous = (
      await http()
        .post(api('/referral-arrivals'))
        .set('User-Agent', BROWSER)
        .send(arrival)
        .expect(201)
    ).body as ReferralArrivalView;
    expect(anonymous).toMatchObject({ counted: true, exclusion: null });
    expect(anonymous.attributionToken).toEqual(expect.any(String));
    // An automated client is recorded, and counted for nobody: nothing to claim.
    const bot = (
      await http()
        .post(api('/referral-arrivals'))
        .set('User-Agent', 'curl/8.4.0')
        .send(arrival)
        .expect(201)
    ).body as ReferralArrivalView;
    expect(bot).toMatchObject({
      counted: false,
      exclusion: ReferralExclusion.Bot,
      attributionToken: null,
    });

    // A claim needs a session, and spends the token.
    const claim = { attributionToken: anonymous.attributionToken };
    await http().post(api('/referral-arrivals/claims')).send(claim).expect(401);
    await http()
      .post(api('/referral-arrivals/claims'))
      .set('Authorization', seeker)
      .send(claim)
      .expect(201);
    const spent = await http()
      .post(api('/referral-arrivals/claims'))
      .set('Authorization', seeker)
      .send(claim)
      .expect(422);
    expect(spent.body.error.code).toBe(ErrorCode.REFERRAL_TOKEN_INVALID);

    // The partner reads its own report with its key. A session is no key.
    const report = (
      await http()
        .get(api('/partner/referral-report?from=2027-05-01&until=2027-06-01'))
        .set(Header.PartnerKey, partner.key)
        .expect(200)
    ).body as PartnerReferralReport;
    expect(report).toEqual({
      partnerId: partner.id,
      from: '2027-05-01T00:00:00.000Z',
      until: '2027-06-01T00:00:00.000Z',
      arrivalsCounted: 1,
      arrivalsExcluded: { bot: 1, internal: 0, self_referral: 0 },
      conversions: { enquiry: 0, viewing: 0, booking: 0 },
      earnedCommission: null,
      attributionModel: 'last_touch',
      attributionWindowDays: 30,
    });
    await http().get(api('/partner/referral-report')).set('Authorization', seeker).expect(401);
    // Without a period: the thirty days to today.
    const recent = (
      await http()
        .get(api('/partner/referral-report'))
        .set(Header.PartnerKey, partner.key)
        .expect(200)
    ).body as PartnerReferralReport;
    expect(recent).toMatchObject({
      from: '2027-04-04T00:00:00.000Z',
      until: '2027-05-04T00:00:00.000Z',
      arrivalsCounted: 1,
    });
  });
});
