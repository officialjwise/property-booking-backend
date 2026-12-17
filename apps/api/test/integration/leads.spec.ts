import {
  ContactTextPolicy,
  ErrorCode,
  LeadLostReason,
  LeadRoutingMode,
  LeadStatus,
  OfferResponse,
  OfferStatus,
  OrganizationNoticeKind,
  OrganizationRole,
  asCurrencyCode,
} from '@officialjwise/property-booking-contracts';
import {
  GetConversationUseCase,
  ListConversationMessagesUseCase,
  ListMyConversationsUseCase,
  MarkConversationReadUseCase,
  SendMessageUseCase,
} from '../../src/modules/leads/application/conversation.use-cases';
import { DiscloseContactUseCase } from '../../src/modules/leads/application/disclosure.use-cases';
import { LeadSweepJob } from '../../src/modules/leads/application/lead-jobs';
import {
  AssignLeadUseCase,
  GetLeadStatisticsUseCase,
  GetLeadUseCase,
  UpdateLeadSettingsUseCase,
  UpdateLeadUseCase,
} from '../../src/modules/leads/application/lead.use-cases';
import {
  CounterOfferUseCase,
  CreateOfferUseCase,
  GetOfferUseCase,
  ListOffersUseCase,
  RespondToOfferUseCase,
  WithdrawOfferUseCase,
} from '../../src/modules/leads/application/offer.use-cases';
import { truncateAll } from '../database-harness';
import { createPendingUser } from '../support/identity-flows';
import { bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { enquire, leadOf, leadWorld, type LeadWorld } from '../support/lead-flows';
import { addMember, person } from '../support/organization-flows';

const DAY_MS = 86_400_000;

/**
 * LEAD-001 to LEAD-026 and MSG-001 to MSG-011 through the use-cases, against
 * the real schema: enquiries and the leads they open, routing and who may be
 * given a lead, the first-response target, offers and the notice they are
 * accepted under, conversations, and contact disclosure.
 */
describe('leads, conversations and offers (LEAD-001 to LEAD-026, MSG-001 to MSG-011)', () => {
  let harness: ApplicationHarness;
  let world: LeadWorld;

  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const query = <T>(sql: string, parameters: unknown[] = []): Promise<T> =>
    harness.dataSource.query<T>(sql, parameters);
  const failure = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return error as { code: string; unmetConditions?: string[]; status?: number };
    }
    throw new Error('Expected the call to be refused');
  };
  const offerIn = (days: number) => new Date(harness.clock.nowMs() + days * DAY_MS);
  const ghs = (amountMinor: number) => ({ amountMinor, currency: asCurrencyCode('GHS') });

  beforeAll(async () => {
    harness = await bootApplication('2026-12-01T09:00:00.000Z');
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
    harness.clock.set('2026-12-01T09:00:00.000Z');
    world = await leadWorld(harness);
  });

  afterAll(async () => {
    await harness.close();
  });

  describe('enquiries and the leads they open', () => {
    it('opens a lead and its conversation, recording the listing version, channel and message (LEAD-001 to LEAD-003)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      const leadId = await leadOf(harness, record);

      const [lead] = await query<
        Array<{
          status: string;
          seeker_user_id: string;
          organization_id: string;
          enquiry_count: number;
        }>
      >(`SELECT status, seeker_user_id, organization_id, enquiry_count FROM leads WHERE id = $1`, [
        leadId,
      ]);
      expect(lead).toEqual({
        status: LeadStatus.New,
        seeker_user_id: world.seeker.userId,
        organization_id: world.agency,
        enquiry_count: 1,
      });
      expect(record.enquiry.listingVersion).toBeGreaterThan(0);
      expect(record.joinedEarlierEnquiry).toBe(false);

      const conversation = await use(GetConversationUseCase).execute(
        await world.seeker.subject(),
        record.conversationId,
      );
      expect(conversation.conversation.messageCount).toBe(1);
      // The seeker's own message is read by its author.
      expect(conversation.unreadCount).toBe(0);
    });

    it('refuses an enquiry about a listing that is not published (LEAD-001)', async () => {
      const draft = await failure(
        enquire(harness, world.seeker, '00000000-0000-4000-8000-000000000000'),
      );
      expect(draft.code).toBe(ErrorCode.LISTING_NOT_PUBLISHED);
    });

    it('refuses an enquiry from an account with no verified email, whatever subject it arrives with (LEAD-002)', async () => {
      const pendingUserId = await createPendingUser(harness, 'pending@public.test');
      const unverified = { ...(await world.seeker.subject()), userId: pendingUserId };
      const refused = await failure(enquire(harness, unverified, world.rentListingId));
      expect(refused.code).toBe(ErrorCode.ACCOUNT_NOT_VERIFIED);
      const [row] = await query<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM enquiries`);
      expect(row!.n).toBe(0);
    });

    it('a member of the listing organization cannot enquire about its own listing', async () => {
      const refused = await failure(enquire(harness, world.agent, world.rentListingId));
      expect(refused.code).toBe(ErrorCode.FORBIDDEN);
    });

    it('a repeat enquiry joins the open lead rather than opening another (LEAD-004)', async () => {
      const first = await enquire(harness, world.seeker, world.rentListingId);
      harness.clock.advanceMs(60_000);
      const second = await enquire(harness, world.seeker, world.rentListingId, 'Any news?');

      expect(second.joinedEarlierEnquiry).toBe(true);
      expect(await leadOf(harness, second)).toBe(await leadOf(harness, first));
      expect(second.conversationId).toBe(first.conversationId);
      const [counts] = await query<Array<{ leads: number; enquiries: number; messages: number }>>(
        `SELECT (SELECT count(*)::int FROM leads) AS leads,
                (SELECT count(*)::int FROM enquiries) AS enquiries,
                (SELECT count(*)::int FROM conversation_messages) AS messages`,
      );
      expect(counts).toEqual({ leads: 1, enquiries: 2, messages: 2 });
    });

    it('two enquiries at once by the same person open one lead, never two (LEAD-004)', async () => {
      const results = await Promise.all([
        enquire(harness, world.seeker, world.rentListingId, 'First question about the house.'),
        enquire(harness, world.seeker, world.rentListingId, 'Second question about the house.'),
      ]);
      expect(results.filter((result) => result.joinedEarlierEnquiry)).toHaveLength(1);
      const [counts] = await query<Array<{ leads: number; enquiries: number }>>(
        `SELECT (SELECT count(*)::int FROM leads) AS leads,
                (SELECT count(*)::int FROM enquiries) AS enquiries`,
      );
      expect(counts).toEqual({ leads: 1, enquiries: 2 });
    });

    it('after a closed lead leaves the repeat window, a new enquiry opens a new lead (LEAD-004)', async () => {
      // Read before the clock moves past the access token.
      const seeker = await world.seeker.subject();
      const first = await enquire(harness, seeker, world.rentListingId);
      const leadId = await leadOf(harness, first);
      await use(UpdateLeadUseCase).execute(await world.agent.subject(), leadId, {
        status: LeadStatus.Lost,
        lostReason: LeadLostReason.NoResponse,
        version: 1,
      });

      harness.clock.advanceMs(5 * DAY_MS);
      const inside = await enquire(harness, seeker, world.rentListingId);
      expect(inside.joinedEarlierEnquiry).toBe(true);
      expect(await leadOf(harness, inside)).toBe(leadId);

      harness.clock.advanceMs((harness.config.leads.repeatWindowDays + 1) * DAY_MS);
      const after = await enquire(harness, seeker, world.rentListingId);
      expect(after.joinedEarlierEnquiry).toBe(false);
      expect(await leadOf(harness, after)).not.toBe(leadId);
    });

    it('the database allows one open lead per person per listing (LEAD-004)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      const leadId = await leadOf(harness, record);
      await expect(
        query(
          `INSERT INTO leads (id, organization_id, listing_id, seeker_user_id, intent, status,
                              channel, enquiry_count, first_enquired_at, last_enquired_at,
                              first_response_due_at, created_at, updated_at, version)
           SELECT gen_random_uuid(), organization_id, listing_id, seeker_user_id, intent, 'new',
                  channel, 1, now(), now(), now(), now(), now(), 1
             FROM leads WHERE id = $1`,
          [leadId],
        ),
      ).rejects.toMatchObject({ driverError: { code: '23505' } });
    });
  });

  describe('working a lead', () => {
    it('moves through the stages, needs a reason to be lost, and refuses a stale write (LEAD-006, LEAD-007)', async () => {
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.rentListingId),
      );
      const agent = await world.agent.subject();

      const invalid = await failure(
        use(UpdateLeadUseCase).execute(agent, leadId, {
          status: LeadStatus.Won,
          lostReason: null,
          version: 1,
        }),
      );
      expect(invalid.code).toBe(ErrorCode.LEAD_STATE_INVALID);

      const contacted = await use(UpdateLeadUseCase).execute(agent, leadId, {
        status: LeadStatus.Contacted,
        lostReason: null,
        version: 1,
      });
      expect(contacted.lead.status).toBe(LeadStatus.Contacted);
      // Contacting the person is a first response (LEAD-012).
      expect(contacted.lead.firstRespondedAt).not.toBeNull();

      const stale = await failure(
        use(UpdateLeadUseCase).execute(agent, leadId, {
          status: LeadStatus.Qualified,
          lostReason: null,
          version: 1,
        }),
      );
      expect(stale.code).toBe(ErrorCode.STALE_VERSION);

      const noReason = await failure(
        use(UpdateLeadUseCase).execute(agent, leadId, {
          status: LeadStatus.Lost,
          lostReason: null,
          version: contacted.lead.version,
        }),
      );
      expect(noReason.code).toBe(ErrorCode.VALIDATION_FAILED);

      const lost = await use(UpdateLeadUseCase).execute(agent, leadId, {
        status: LeadStatus.Lost,
        lostReason: LeadLostReason.ChoseAnotherProperty,
        version: contacted.lead.version,
      });
      expect(lost.lead).toMatchObject({
        status: LeadStatus.Lost,
        lostReason: LeadLostReason.ChoseAnotherProperty,
      });
      const history = await query<Array<{ type: string; to_status: string | null }>>(
        `SELECT type, to_status FROM lead_events WHERE lead_id = $1 ORDER BY occurred_at, id`,
        [leadId],
      );
      expect(history.map((event) => event.to_status)).toEqual(
        expect.arrayContaining([LeadStatus.New, LeadStatus.Contacted, LeadStatus.Lost]),
      );
    });

    it('the seeker cannot read the lead, and another organization cannot find it (LEAD-008)', async () => {
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.rentListingId),
      );
      const seeker = await failure(
        use(GetLeadUseCase).execute(await world.seeker.subject(), leadId),
      );
      expect(seeker.code).toBe(ErrorCode.NOT_FOUND);
      const owner = await failure(use(GetLeadUseCase).execute(await world.owner.subject(), leadId));
      expect(owner.code).toBe(ErrorCode.NOT_FOUND);
    });

    it('routes a new lead to the listing agent when the organization says so (LEAD-009)', async () => {
      await use(UpdateLeadSettingsUseCase).execute(await world.agent.subject(), world.agency, {
        routingMode: LeadRoutingMode.ListingAgent,
        firstResponseMinutes: 60,
      });
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.rentListingId),
      );
      const { lead } = await use(GetLeadUseCase).execute(await world.agent.subject(), leadId);
      expect(lead).toMatchObject({
        status: LeadStatus.Assigned,
        assigneeUserId: world.agent.userId,
      });
      expect(lead.firstResponseDueAt.getTime() - lead.firstEnquiredAt.getTime()).toBe(60 * 60_000);
    });

    it('assigns only an eligible member, naming every unmet condition (LEAD-010, LEAD-011)', async () => {
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.rentListingId),
      );
      const finance = await person(harness, 'finance@agency.test');
      await addMember(harness, world.agent, world.agency, finance, OrganizationRole.Finance);
      const outsider = await person(harness, 'outsider@elsewhere.test');
      const unlicensed = await person(harness, 'junior@agency.test');
      await addMember(harness, world.agent, world.agency, unlicensed, OrganizationRole.Agent);

      const byRole = await failure(
        use(AssignLeadUseCase).execute(await world.agent.subject(), leadId, finance.userId),
      );
      expect(byRole.code).toBe(ErrorCode.ASSIGNEE_NOT_ELIGIBLE);
      expect(byRole.unmetConditions).toEqual(
        expect.arrayContaining(['role_permits_lead_work', 'licence_valid']),
      );
      const byMembership = await failure(
        use(AssignLeadUseCase).execute(await world.agent.subject(), leadId, outsider.userId),
      );
      expect(byMembership.unmetConditions).toEqual(
        expect.arrayContaining(['membership_active', 'licence_valid']),
      );
      // Ghana licenses agents: an agent with no verified licence is not eligible.
      const byLicence = await failure(
        use(AssignLeadUseCase).execute(await world.agent.subject(), leadId, unlicensed.userId),
      );
      expect(byLicence.unmetConditions).toEqual(['licence_valid']);

      const assigned = await use(AssignLeadUseCase).execute(
        await world.agent.subject(),
        leadId,
        world.agent.userId,
      );
      expect(assigned.lead).toMatchObject({
        status: LeadStatus.Assigned,
        assigneeUserId: world.agent.userId,
      });
    });

    it('escalates a lead left unanswered past its target, once, to the administrators (LEAD-012)', async () => {
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.rentListingId),
      );
      harness.clock.advanceMs((harness.config.leads.firstResponseMinutes - 1) * 60_000);
      await use(LeadSweepJob).run();
      const before = await query<Array<{ escalated_at: Date | null }>>(
        `SELECT escalated_at FROM leads WHERE id = $1`,
        [leadId],
      );
      expect(before[0]!.escalated_at).toBeNull();

      harness.clock.advanceMs(2 * 60_000);
      await use(LeadSweepJob).run();
      await use(LeadSweepJob).run();
      await harness.deliverOutbox();
      const notices = await query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM organization_notices
          WHERE organization_id = $1 AND kind = $2`,
        [world.agency, OrganizationNoticeKind.LeadFirstResponseOverdue],
      );
      expect(notices[0]!.count).toBe(1);
      const escalated = await query<Array<{ count: number }>>(
        `SELECT count(*)::int AS count FROM lead_events WHERE lead_id = $1 AND type = 'escalated'`,
        [leadId],
      );
      expect(escalated[0]!.count).toBe(1);
    });

    it('an answer from the organization in the conversation stops the escalation (LEAD-012, MSG-006)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      const leadId = await leadOf(harness, record);
      harness.clock.advanceMs(10 * 60_000);
      await use(SendMessageUseCase).execute(
        await world.agent.subject(),
        record.conversationId,
        'Yes, it is available. Which day suits you?',
      );
      harness.clock.advanceMs(harness.config.leads.firstResponseMinutes * 60_000);
      await use(LeadSweepJob).run();
      const [lead] = await query<
        Array<{ first_responded_at: Date | null; escalated_at: Date | null }>
      >(`SELECT first_responded_at, escalated_at FROM leads WHERE id = $1`, [leadId]);
      expect(lead!.first_responded_at).not.toBeNull();
      expect(lead!.escalated_at).toBeNull();
    });

    it('reports counts by status and response, and nothing about people (LEAD-013, LEAD-014)', async () => {
      await enquire(harness, world.seeker, world.rentListingId);
      const other = await person(harness, 'second@public.test');
      await enquire(harness, other, world.saleListingId);
      const statistics = await use(GetLeadStatisticsUseCase).execute(
        await world.agent.subject(),
        world.agency,
        {
          from: new Date(harness.clock.nowMs() - DAY_MS),
          to: new Date(harness.clock.nowMs() + DAY_MS),
        },
      );
      expect(statistics.leads.created).toBe(2);
      expect(statistics.enquiries.received).toBe(2);
      expect(JSON.stringify(statistics)).not.toContain(world.seeker.userId);
      // LEAD-014: lead figures only. No booking or payment count shares a figure with them.
      expect(Object.keys(statistics).sort()).toEqual(['enquiries', 'firstResponse', 'leads']);
      expect(JSON.stringify(statistics)).not.toMatch(/book|reserv|pay|revenue/i);
    });

    it('a lead history, an enquiry, a message and a conversation cannot be rewritten or removed (LEAD-008, MSG-003, MSG-010)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      await expect(query(`UPDATE lead_events SET actor_user_id = NULL`)).rejects.toThrow(
        /append-only/,
      );
      await expect(
        query(`UPDATE enquiries SET message = 'rewritten' WHERE id = $1`, [record.enquiry.id]),
      ).rejects.toThrow(/append-only/);
      await expect(query(`DELETE FROM conversation_messages`)).rejects.toThrow(/append-only/);
      // The conversation stays with its lead (MSG-010).
      await expect(query(`DELETE FROM conversations`)).rejects.toThrow(/not permitted/);
    });
  });

  describe('conversations', () => {
    it('counts unread messages for each side, moves the read marker, and pages the messages (MSG-002, MSG-004, MSG-005, MSG-011)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      const agent = await world.agent.subject();
      const seeker = await world.seeker.subject();

      expect(
        (await use(GetConversationUseCase).execute(agent, record.conversationId)).unreadCount,
      ).toBe(1);
      harness.clock.advanceMs(1_000);
      const { message: reply } = await use(SendMessageUseCase).execute(
        agent,
        record.conversationId,
        'Viewings are possible on weekdays.',
      );
      // Sending marks everything up to it as read for the sender's side.
      expect(
        (await use(GetConversationUseCase).execute(agent, record.conversationId)).unreadCount,
      ).toBe(0);
      expect(
        (await use(GetConversationUseCase).execute(seeker, record.conversationId)).unreadCount,
      ).toBe(1);

      const after = await use(MarkConversationReadUseCase).execute(
        seeker,
        record.conversationId,
        reply.id,
      );
      expect(after.unreadCount).toBe(0);
      const page = await use(ListConversationMessagesUseCase).execute(
        seeker,
        record.conversationId,
        {},
      );
      expect(page.items.map((message) => message.body)).toEqual([
        record.enquiry.message,
        'Viewings are possible on weekdays.',
      ]);

      // Each side's list carries its own unread count (MSG-002).
      harness.clock.advanceMs(1_000);
      await use(SendMessageUseCase).execute(agent, record.conversationId, 'Tuesday at ten?');
      const mine = await use(ListMyConversationsUseCase).execute(seeker, {});
      expect(mine.items.map((item) => [item.conversation.id, item.unreadCount])).toEqual([
        [record.conversationId, 1],
      ]);
      // Paged, oldest first, one at a time if asked (MSG-004, MSG-011).
      const first = await use(ListConversationMessagesUseCase).execute(
        seeker,
        record.conversationId,
        {
          limit: 1,
        },
      );
      expect(first.items.map((message) => message.body)).toEqual([record.enquiry.message]);
      expect(first.pageInfo.hasNextPage).toBe(true);
      const second = await use(ListConversationMessagesUseCase).execute(
        seeker,
        record.conversationId,
        {
          limit: 1,
          cursor: first.pageInfo.nextCursor!,
        },
      );
      expect(second.items.map((message) => message.body)).toEqual([
        'Viewings are possible on weekdays.',
      ]);
    });

    it('masks contact details written into a message, by the market policy (LEAD-025, MSG-007)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      const { message, contactCheck } = await use(SendMessageUseCase).execute(
        await world.seeker.subject(),
        record.conversationId,
        'Call me on +233 24 123 4567 or write to kofi@example.com',
      );
      expect(contactCheck).toMatchObject({ policy: ContactTextPolicy.Mask, detected: true });
      expect(message.body).not.toContain('4567');
      expect(message.body).not.toContain('kofi@example.com');
    });

    it('nobody else reads a conversation: another seeker and another organization get not found (MSG-001)', async () => {
      const record = await enquire(harness, world.seeker, world.rentListingId);
      const stranger = await person(harness, 'stranger@public.test');
      const strangerRead = await failure(
        use(GetConversationUseCase).execute(await stranger.subject(), record.conversationId),
      );
      expect(strangerRead.code).toBe(ErrorCode.NOT_FOUND);
      const ownerRead = await failure(
        use(GetConversationUseCase).execute(await world.owner.subject(), record.conversationId),
      );
      expect(ownerRead.code).toBe(ErrorCode.NOT_FOUND);
    });
  });

  describe('offers', () => {
    it('needs an enquiry first, and only on a sale or commercial lease (LEAD-015, LEAD-020)', async () => {
      const seeker = await world.seeker.subject();
      const noLead = await failure(
        use(CreateOfferUseCase).execute(seeker, {
          listingId: world.saleListingId,
          amount: ghs(2_300_000_00),
          conditions: null,
          expiresAt: offerIn(7),
        }),
      );
      expect(noLead.code).toBe(ErrorCode.ENQUIRY_REQUIRED);

      await enquire(harness, world.seeker, world.rentListingId);
      const onRent = await failure(
        use(CreateOfferUseCase).execute(seeker, {
          listingId: world.rentListingId,
          amount: ghs(8_000_00),
          conditions: null,
          expiresAt: offerIn(7),
        }),
      );
      expect(onRent.code).toBe(ErrorCode.VALIDATION_FAILED);
    });

    it('accepting records the notice it was accepted under, and the offer is never a sale (LEAD-016 to LEAD-019, INV-D6)', async () => {
      const leadId = await leadOf(
        harness,
        await enquire(harness, world.seeker, world.saleListingId),
      );
      const made = await use(CreateOfferUseCase).execute(await world.seeker.subject(), {
        listingId: world.saleListingId,
        amount: ghs(2_300_000_00),
        conditions: 'Subject to a satisfactory survey.',
        expiresAt: offerIn(7),
      });
      expect(made.status).toBe(OfferStatus.Submitted);
      const [lead] = await query<Array<{ status: string }>>(
        `SELECT status FROM leads WHERE id = $1`,
        [leadId],
      );
      expect(lead!.status).toBe(LeadStatus.OfferInProgress);

      // The person who made it cannot answer it.
      const ownSide = await failure(
        use(RespondToOfferUseCase).execute(
          await world.seeker.subject(),
          made.offer.id,
          OfferResponse.Accepted,
        ),
      );
      expect(ownSide.code).toBe(ErrorCode.OFFER_STATE_INVALID);

      const accepted = await use(RespondToOfferUseCase).execute(
        await world.agent.subject(),
        made.offer.id,
        OfferResponse.Accepted,
      );
      expect(accepted.status).toBe(OfferStatus.Accepted);
      expect(accepted.notice).toMatchObject({
        version: harness.config.leads.acceptanceNoticeVersion,
        isPlaceholder: true,
      });
      expect(accepted.notice!.text).toMatch(/PLACEHOLDER/);
      expect(accepted.notice!.text).toMatch(/subject to contract/i);
      // LEAD-019: nothing the platform shows passes for legal advice.
      expect(accepted.notice!.text).toMatch(/does not give legal advice/);

      // An accepted offer is final; it cannot be answered again.
      const again = await failure(
        use(RespondToOfferUseCase).execute(
          await world.agent.subject(),
          made.offer.id,
          OfferResponse.Declined,
        ),
      );
      expect(again.code).toBe(ErrorCode.OFFER_STATE_INVALID);
      // Nor can the database be told otherwise: accepted names its notice.
      await expect(
        query(`UPDATE offers SET acceptance_notice_version = NULL WHERE id = $1`, [made.offer.id]),
      ).rejects.toMatchObject({ driverError: { code: '23514' } });
    });

    it('a counter-offer answers an offer once, and the chain cannot fork (LEAD-017)', async () => {
      await enquire(harness, world.seeker, world.saleListingId);
      const made = await use(CreateOfferUseCase).execute(await world.seeker.subject(), {
        listingId: world.saleListingId,
        amount: ghs(2_200_000_00),
        conditions: null,
        expiresAt: offerIn(5),
      });
      const counter = await use(CounterOfferUseCase).execute(
        await world.agent.subject(),
        made.offer.id,
        {
          amount: ghs(2_400_000_00),
          conditions: null,
          expiresAt: offerIn(5),
        },
      );
      expect(counter.offer.previousOfferId).toBe(made.offer.id);
      const original = await use(GetOfferUseCase).execute(
        await world.seeker.subject(),
        made.offer.id,
      );
      expect(original).toMatchObject({
        status: OfferStatus.Countered,
        counteredByOfferId: counter.offer.id,
      });

      const twice = await failure(
        use(CounterOfferUseCase).execute(await world.agent.subject(), made.offer.id, {
          amount: ghs(2_350_000_00),
          conditions: null,
          expiresAt: offerIn(5),
        }),
      );
      expect(twice.code).toBe(ErrorCode.OFFER_STATE_INVALID);

      // The seeker answers the counter.
      const accepted = await use(RespondToOfferUseCase).execute(
        await world.seeker.subject(),
        counter.offer.id,
        OfferResponse.Accepted,
      );
      expect(accepted.status).toBe(OfferStatus.Accepted);
    });

    it('only the maker withdraws, and an unanswered offer lapses at its expiry (LEAD-016)', async () => {
      // Read before the clock moves past the access tokens.
      const seeker = await world.seeker.subject();
      const agent = await world.agent.subject();
      await enquire(harness, seeker, world.saleListingId);
      const made = await use(CreateOfferUseCase).execute(seeker, {
        listingId: world.saleListingId,
        amount: ghs(2_300_000_00),
        conditions: null,
        expiresAt: offerIn(2),
      });
      const notMaker = await failure(use(WithdrawOfferUseCase).execute(agent, made.offer.id));
      expect(notMaker.code).toBe(ErrorCode.OFFER_STATE_INVALID);

      harness.clock.advanceMs(3 * DAY_MS);
      expect((await use(GetOfferUseCase).execute(seeker, made.offer.id)).status).toBe(
        OfferStatus.Lapsed,
      );
      await use(LeadSweepJob).run();
      const [row] = await query<Array<{ status: string }>>(
        `SELECT status FROM offers WHERE id = $1`,
        [made.offer.id],
      );
      expect(row!.status).toBe(OfferStatus.Lapsed);
      const late = await failure(
        use(RespondToOfferUseCase).execute(agent, made.offer.id, OfferResponse.Accepted),
      );
      expect(late.code).toBe(ErrorCode.OFFER_STATE_INVALID);
    });

    it('the owner organization sees an offer on its property; a stranger does not (LEAD-022)', async () => {
      await enquire(harness, world.seeker, world.saleListingId);
      const made = await use(CreateOfferUseCase).execute(await world.seeker.subject(), {
        listingId: world.saleListingId,
        amount: ghs(2_300_000_00),
        conditions: null,
        expiresAt: offerIn(7),
      });
      const seen = await use(GetOfferUseCase).execute(await world.owner.subject(), made.offer.id);
      expect(seen.offer.ownerOrganizationId).toBe(world.ownerOrganization);
      const stranger = await person(harness, 'stranger@public.test');
      const refused = await failure(
        use(GetOfferUseCase).execute(await stranger.subject(), made.offer.id),
      );
      expect(refused.code).toBe(ErrorCode.NOT_FOUND);
    });
  });

  describe('offer lists', () => {
    it('each side lists its offers: the person their own, the agency and the owner those on their listing and property (LEAD-021)', async () => {
      await enquire(harness, world.seeker, world.saleListingId);
      const made = await use(CreateOfferUseCase).execute(await world.seeker.subject(), {
        listingId: world.saleListingId,
        amount: ghs(2_300_000_00),
        conditions: null,
        expiresAt: offerIn(7),
      });
      const ids = (page: { items: ReadonlyArray<{ offer: { id: string } }> }) =>
        page.items.map((record) => record.offer.id);
      const offers = use(ListOffersUseCase);
      expect(ids(await offers.mine(await world.seeker.subject(), {}))).toEqual([made.offer.id]);
      expect(
        ids(await offers.forOrganization(await world.agent.subject(), world.agency, {})),
      ).toEqual([made.offer.id]);
      expect(
        ids(await offers.forOrganization(await world.owner.subject(), world.ownerOrganization, {})),
      ).toEqual([made.offer.id]);
      const stranger = await person(harness, 'stranger@public.test');
      expect(ids(await offers.mine(await stranger.subject(), {}))).toEqual([]);
    });
  });

  describe('contact disclosure', () => {
    it('gives the agent contact only after an enquiry, and records who saw whose details (LEAD-023, LEAD-024)', async () => {
      const before = await failure(
        use(DiscloseContactUseCase).execute(await world.seeker.subject(), world.rentListingId),
      );
      expect(before.code).toBe(ErrorCode.ENQUIRY_REQUIRED);

      await enquire(harness, world.seeker, world.rentListingId);
      const disclosed = await use(DiscloseContactUseCase).execute(
        await world.seeker.subject(),
        world.rentListingId,
      );
      expect(disclosed.email).toBe(world.agent.email);
      const rows = await query<Array<{ recipient_user_id: string; disclosed_user_id: string }>>(
        `SELECT recipient_user_id, disclosed_user_id FROM contact_disclosures`,
      );
      expect(rows).toEqual([
        { recipient_user_id: world.seeker.userId, disclosed_user_id: world.agent.userId },
      ]);
      await expect(query(`DELETE FROM contact_disclosures`)).rejects.toThrow(/append-only/);
    });
  });

  it('nothing an enquiry, a lead or an offer writes speaks of a reservation (LEAD-005)', async () => {
    await enquire(harness, world.seeker, world.saleListingId);
    const columns = await query<Array<{ table_name: string; column_name: string }>>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN ('leads', 'enquiries', 'conversations', 'conversation_messages',
                             'offers', 'lead_events', 'contact_disclosures', 'lead_settings')`,
    );
    const words = /reserv|hold|book|secur|guarant/i;
    // A conversation may be about a booking instead of an enquiry (MSG-001),
    // and that is the one column that names one.
    expect(columns.filter((column) => words.test(column.column_name))).toEqual([
      { table_name: 'conversations', column_name: 'booking_id' },
    ]);
    // The conversation an enquiry opens has none, and can never be given one.
    expect(await query(`SELECT booking_id FROM conversations`)).toEqual([{ booking_id: null }]);
    await expect(query(`UPDATE conversations SET booking_id = gen_random_uuid()`)).rejects.toThrow(
      'conversations_one_context',
    );
  });
});
