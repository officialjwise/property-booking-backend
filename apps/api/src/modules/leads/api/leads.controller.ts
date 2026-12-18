import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  asCurrencyCode,
  asIsoDateTime,
  type ContactDisclosureView,
  type ConversationMessageView,
  type ConversationView,
  type CursorPage,
  type EnquiryView,
  type LeadEnquiryView,
  type LeadEventView,
  type LeadSettingsView,
  type LeadStatisticsView,
  type LeadView,
  type MyEnquiryView,
  type OfferAcceptanceNoticeView,
  type OfferView,
  type SentMessageView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, type UserSubject } from '@/modules/authorization/public';
import {
  GetConversationUseCase,
  ListConversationMessagesUseCase,
  ListMyConversationsUseCase,
  ListOrganizationConversationsUseCase,
  MarkConversationReadUseCase,
  OpenBookingConversationUseCase,
  SendMessageUseCase,
} from '../application/conversation.use-cases';
import { DiscloseContactUseCase } from '../application/disclosure.use-cases';
import { CreateEnquiryUseCase, ListMyEnquiriesUseCase } from '../application/enquiry.use-cases';
import {
  AssignLeadUseCase,
  GetLeadSettingsUseCase,
  GetLeadStatisticsUseCase,
  GetLeadUseCase,
  ListLeadEnquiriesUseCase,
  ListLeadEventsUseCase,
  ListLeadsUseCase,
  UpdateLeadSettingsUseCase,
  UpdateLeadUseCase,
} from '../application/lead.use-cases';
import {
  AddAcceptanceNoticeUseCase,
  CounterOfferUseCase,
  CreateOfferUseCase,
  GetAcceptanceNoticeUseCase,
  GetOfferUseCase,
  ListOffersUseCase,
  RespondToOfferUseCase,
  WithdrawOfferUseCase,
} from '../application/offer.use-cases';
import {
  AssignLeadRequestDto,
  ContactDisclosureViewDto,
  ConversationMessagePageDto,
  ConversationMessagesQueryDto,
  ConversationPageDto,
  ConversationViewDto,
  CounterOfferRequestDto,
  CreateContactDisclosureRequestDto,
  CreateEnquiryRequestDto,
  CreateOfferAcceptanceNoticeRequestDto,
  CreateOfferRequestDto,
  EnquiryViewDto,
  LeadEnquiryPageDto,
  LeadEventPageDto,
  LeadPageDto,
  LeadSettingsViewDto,
  LeadStatisticsQueryDto,
  LeadStatisticsViewDto,
  LeadViewDto,
  ListLeadsQueryDto,
  MyEnquiryPageDto,
  OfferAcceptanceNoticeViewDto,
  OfferPageDto,
  OfferViewDto,
  ReadMarkerRequestDto,
  RespondToOfferRequestDto,
  SendMessageRequestDto,
  SentMessageViewDto,
  UpdateLeadRequestDto,
  UpdateLeadSettingsRequestDto,
  ConversationsQueryDto,
  MyEnquiriesQueryDto,
  OffersQueryDto,
} from './lead.dto';
import {
  presentConversation,
  presentDisclosure,
  presentEnquiry,
  presentLead,
  presentLeadEnquiry,
  presentLeadEvent,
  presentLeadSettings,
  presentMessage,
  presentMyEnquiry,
  presentNotice,
  presentOffer,
} from './presenters';

const LEAD_CONCEALED = [404, 'No such lead, or not your organization’s'] as const;
const OFFER_CONCEALED = [404, 'No such offer, or not one you made, handle or own'] as const;
const CONVERSATION_CONCEALED = [
  404,
  'No such conversation, or you are not on either side',
] as const;
const NOT_PUBLISHED = [404, 'LISTING_NOT_PUBLISHED: no such published listing'] as const;

/**
 * Enquiries: a question about a listing, and nothing more. LEAD-001 to
 * LEAD-005. An enquiry sets nothing aside.
 */
@ApiTags('Enquiries')
@ApiSession()
@Controller()
export class EnquiriesController {
  constructor(
    private readonly createEnquiry: CreateEnquiryUseCase,
    private readonly listMine: ListMyEnquiriesUseCase,
    private readonly disclose: DiscloseContactUseCase,
  ) {}

  @Post('enquiries')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ask about a listing',
    description:
      'Needs a verified email address. Opens a lead and its conversation with the organization, or joins the ' +
      'person’s earlier enquiry on the same listing within the repeat window. Records the listing revision in ' +
      'force. Contact details written into the message are masked, warned about or allowed by the market’s policy. ' +
      'An enquiry sets nothing aside and promises nothing.',
  })
  @ApiCreatedResponse({ type: EnquiryViewDto })
  @ApiErrors(
    [
      403,
      'ACCOUNT_NOT_VERIFIED; FORBIDDEN for a member of the listing’s organization or while impersonating',
    ],
    NOT_PUBLISHED,
    [
      422,
      'VALIDATION_FAILED, including a short-stay listing, which is booked rather than enquired about',
    ],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateEnquiryRequestDto,
  ): Promise<EnquiryView> {
    return presentEnquiry(
      await this.createEnquiry.execute(subject, {
        listingId: body.listingId,
        message: body.message,
        channel: body.channel,
        referralCode: body.referralCode ?? null,
      }),
    );
  }

  @Get('me/enquiries')
  @ApiOperation({
    summary: 'My enquiries',
    description: 'One entry per listing asked about, most recent first. Cursor paginated.',
  })
  @ApiOkResponse({ type: MyEnquiryPageDto })
  @ApiErrors([422, 'listingId is not a UUID, or an invalid cursor or limit'])
  async mine(
    @CurrentUser() subject: UserSubject,
    @Query() query: MyEnquiriesQueryDto,
  ): Promise<CursorPage<MyEnquiryView>> {
    const page = await this.listMine.execute(subject, query);
    return { items: page.items.map(presentMyEnquiry), pageInfo: { ...page.pageInfo } };
  }

  @Post('contact-disclosures')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ask for a listing’s contact details',
    description:
      'Disclosed only at the point the market allows: never, after an enquiry, or on request. Every disclosure ' +
      'is recorded with who received whose details, for which listing, and when.',
  })
  @ApiCreatedResponse({ type: ContactDisclosureViewDto })
  @ApiErrors(
    [
      403,
      'CONTACT_DISCLOSURE_NOT_PERMITTED; ACCOUNT_NOT_VERIFIED; FORBIDDEN for a member of the organization',
    ],
    NOT_PUBLISHED,
    [409, 'ENQUIRY_REQUIRED where the market discloses only after an enquiry'],
    [422, 'listingId is not a UUID'],
  )
  async discloseContact(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateContactDisclosureRequestDto,
  ): Promise<ContactDisclosureView> {
    return presentDisclosure(await this.disclose.execute(subject, body.listingId));
  }
}

/** Leads: the organization's working of an enquiry. LEAD-006 to LEAD-014. */
@ApiTags('Leads')
@ApiSession()
@Controller()
export class LeadsController {
  constructor(
    private readonly listLeads: ListLeadsUseCase,
    private readonly getLead: GetLeadUseCase,
    private readonly updateLead: UpdateLeadUseCase,
    private readonly assignLead: AssignLeadUseCase,
    private readonly listEvents: ListLeadEventsUseCase,
    private readonly listEnquiries: ListLeadEnquiriesUseCase,
    private readonly getSettings: GetLeadSettingsUseCase,
    private readonly updateSettings: UpdateLeadSettingsUseCase,
    private readonly getStatistics: GetLeadStatisticsUseCase,
  ) {}

  @Get('organizations/:organizationId/leads')
  @ApiOperation({
    summary: 'An organization’s leads',
    description:
      'Newest first, by status or assignee if asked. Members and support. Cursor paginated.',
  })
  @ApiOkResponse({ type: LeadPageDto })
  @ApiErrors(
    [404, 'Not a member of that organization'],
    [422, 'A malformed filter, cursor or limit'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: ListLeadsQueryDto,
  ): Promise<CursorPage<LeadView>> {
    const page = await this.listLeads.execute(subject, organizationId, query);
    return { items: page.items.map(presentLead), pageInfo: { ...page.pageInfo } };
  }

  @Get('leads/:leadId')
  @ApiOperation({ summary: 'A lead' })
  @ApiOkResponse({ type: LeadViewDto })
  @ApiErrors(LEAD_CONCEALED, [422, 'leadId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('leadId', uuidParam('leadId')) leadId: string,
  ): Promise<LeadView> {
    return presentLead(await this.getLead.execute(subject, leadId));
  }

  @Patch('leads/:leadId')
  @ApiOperation({
    summary: 'Move a lead along its lifecycle',
    description:
      'An administrator or agent, against the version last read. `lost` needs a reason; `assigned` is reached ' +
      'by assigning someone; a closed lead only moves to `archived`. Every move is recorded.',
  })
  @ApiOkResponse({ type: LeadViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member who does not work leads, or while impersonating'],
    LEAD_CONCEALED,
    [409, 'LEAD_STATE_INVALID; STALE_VERSION'],
    [422, 'VALIDATION_FAILED, including a lost lead without a reason'],
  )
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('leadId', uuidParam('leadId')) leadId: string,
    @Body() body: UpdateLeadRequestDto,
  ): Promise<LeadView> {
    return presentLead(
      await this.updateLead.execute(subject, leadId, {
        status: body.status,
        lostReason: body.lostReason ?? null,
        version: body.version,
      }),
    );
  }

  @Put('leads/:leadId/assignment')
  @ApiOperation({
    summary: 'Give a lead to a member',
    description:
      'Only an eligible member: active, in an active account, in a role that works leads, and licensed where ' +
      'the market licenses agents. Every unmet condition is listed.',
  })
  @ApiOkResponse({ type: LeadViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member who does not work leads, or while impersonating'],
    LEAD_CONCEALED,
    [409, 'LEAD_STATE_INVALID for a closed lead'],
    [422, 'ASSIGNEE_NOT_ELIGIBLE, with unmetConditions; VALIDATION_FAILED'],
  )
  async assign(
    @CurrentUser() subject: UserSubject,
    @Param('leadId', uuidParam('leadId')) leadId: string,
    @Body() body: AssignLeadRequestDto,
  ): Promise<LeadView> {
    return presentLead(await this.assignLead.execute(subject, leadId, body.userId));
  }

  @Get('leads/:leadId/events')
  @ApiOperation({ summary: 'A lead’s history', description: 'Oldest first. Cursor paginated.' })
  @ApiOkResponse({ type: LeadEventPageDto })
  @ApiErrors(LEAD_CONCEALED, [422, 'leadId is not a UUID, or an invalid cursor or limit'])
  async events(
    @CurrentUser() subject: UserSubject,
    @Param('leadId', uuidParam('leadId')) leadId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<LeadEventView>> {
    const page = await this.listEvents.execute(subject, leadId, query);
    return { items: page.items.map(presentLeadEvent), pageInfo: { ...page.pageInfo } };
  }

  @Get('leads/:leadId/enquiries')
  @ApiOperation({ summary: 'A lead’s enquiries', description: 'Oldest first. Cursor paginated.' })
  @ApiOkResponse({ type: LeadEnquiryPageDto })
  @ApiErrors(LEAD_CONCEALED, [422, 'leadId is not a UUID, or an invalid cursor or limit'])
  async enquiries(
    @CurrentUser() subject: UserSubject,
    @Param('leadId', uuidParam('leadId')) leadId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<LeadEnquiryView>> {
    const page = await this.listEnquiries.execute(subject, leadId, query);
    return { items: page.items.map(presentLeadEnquiry), pageInfo: { ...page.pageInfo } };
  }

  @Get('organizations/:organizationId/lead-settings')
  @ApiOperation({ summary: 'How leads are routed and the first-response target' })
  @ApiOkResponse({ type: LeadSettingsViewDto })
  @ApiErrors([404, 'Not a member of that organization'], [422, 'organizationId is not a UUID'])
  async settings(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<LeadSettingsView> {
    return presentLeadSettings(await this.getSettings.execute(subject, organizationId));
  }

  @Put('organizations/:organizationId/lead-settings')
  @ApiOperation({
    summary: 'Set lead routing and the first-response target',
    description:
      'An administrator, in person. Routing is manual, to the listing’s agent, or round robin.',
  })
  @ApiOkResponse({ type: LeadSettingsViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: not an administrator, or while impersonating'],
    [404, 'Not a member of that organization'],
    [422, 'VALIDATION_FAILED'],
  )
  async putSettings(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: UpdateLeadSettingsRequestDto,
  ): Promise<LeadSettingsView> {
    return presentLeadSettings(
      await this.updateSettings.execute(subject, organizationId, {
        routingMode: body.routingMode,
        firstResponseMinutes: body.firstResponseMinutes,
      }),
    );
  }

  @Get('organizations/:organizationId/lead-statistics')
  @ApiOperation({
    summary: 'Lead and enquiry figures',
    description:
      'Leads created, by status and channel; enquiries received; first responses. Each figure counts one kind ' +
      'of thing, and none counts a booking or a payment.',
  })
  @ApiOkResponse({ type: LeadStatisticsViewDto })
  @ApiErrors(
    [404, 'Not a member of that organization'],
    [422, 'from and to are required, to after from'],
  )
  async statistics(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: LeadStatisticsQueryDto,
  ): Promise<LeadStatisticsView> {
    const from = new Date(query.from);
    const to = new Date(query.to);
    const figures = await this.getStatistics.execute(subject, organizationId, { from, to });
    return {
      organizationId: organizationId as Uuid,
      from: asIsoDateTime(from),
      to: asIsoDateTime(to),
      ...figures,
    };
  }
}

/** Conversations: the two sides of a lead, in writing. MSG-001 to MSG-011. */
@ApiTags('Conversations')
@ApiSession()
@Controller()
export class ConversationsController {
  constructor(
    private readonly getConversation: GetConversationUseCase,
    private readonly listMine: ListMyConversationsUseCase,
    private readonly listOrganization: ListOrganizationConversationsUseCase,
    private readonly openBooking: OpenBookingConversationUseCase,
    private readonly listMessages: ListConversationMessagesUseCase,
    private readonly sendMessage: SendMessageUseCase,
    private readonly markRead: MarkConversationReadUseCase,
  ) {}

  @Get('me/conversations')
  @ApiOperation({
    summary: 'My conversations',
    description:
      'The caller’s own side: what they enquired about or booked. Latest message first. Cursor paginated. ' +
      'A conversation nobody has written in yet is not listed. Filter by unread, by what opened it, or by ' +
      'listing.',
  })
  @ApiOkResponse({ type: ConversationPageDto })
  @ApiErrors([422, 'An unknown filter value, or an invalid cursor or limit'])
  async mine(
    @CurrentUser() subject: UserSubject,
    @Query() query: ConversationsQueryDto,
  ): Promise<CursorPage<ConversationView>> {
    const page = await this.listMine.execute(subject, query);
    return { items: page.items.map(presentConversation), pageInfo: { ...page.pageInfo } };
  }

  @Get('organizations/:organizationId/conversations')
  @ApiOperation({
    summary: 'An organization’s conversations',
    description:
      'For its members; nobody on the platform’s staff reads a conversation. Latest message first. Cursor ' +
      'paginated. Unread counts, and the `unread` filter, are the caller’s own.',
  })
  @ApiOkResponse({ type: ConversationPageDto })
  @ApiErrors(
    [404, 'No such organization, or one the caller does not belong to'],
    [422, 'organizationId is not a UUID, an unknown filter value, or an invalid cursor or limit'],
  )
  async organizationInbox(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: ConversationsQueryDto,
  ): Promise<CursorPage<ConversationView>> {
    const page = await this.listOrganization.execute(subject, organizationId, query);
    return { items: page.items.map(presentConversation), pageInfo: { ...page.pageInfo } };
  }

  @Post('bookings/:bookingId/conversations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Open the conversation about a booking',
    description:
      'The guest, or an administrator or agent of the organization that listed the stay, in person. A booking ' +
      'has one conversation, so asking again answers with it. Opening it sends nothing.',
  })
  @ApiCreatedResponse({ type: ConversationViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member who does not look after guests, or while impersonating'],
    [404, 'No such booking, or one the caller has no part in'],
    [422, 'bookingId is not a UUID'],
  )
  async openForBooking(
    @CurrentUser() subject: UserSubject,
    @Param('bookingId', uuidParam('bookingId')) bookingId: string,
  ): Promise<ConversationView> {
    return presentConversation(await this.openBooking.execute(subject, bookingId));
  }

  @Get('conversations/:conversationId')
  @ApiOperation({ summary: 'A conversation', description: 'With the caller’s unread count.' })
  @ApiOkResponse({ type: ConversationViewDto })
  @ApiErrors(CONVERSATION_CONCEALED, [422, 'conversationId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('conversationId', uuidParam('conversationId')) conversationId: string,
  ): Promise<ConversationView> {
    return presentConversation(await this.getConversation.execute(subject, conversationId));
  }

  @Get('conversations/:conversationId/messages')
  @ApiOperation({
    summary: 'A conversation’s messages',
    description:
      'In the order of their sequence, which the server gives from 1 with no gaps. Oldest first, or latest ' +
      'first with order=desc. afterSequence answers with what came after a message the client has. Cursor ' +
      'paginated.',
  })
  @ApiOkResponse({ type: ConversationMessagePageDto })
  @ApiErrors(CONVERSATION_CONCEALED, [
    422,
    'conversationId is not a UUID, or an invalid cursor, limit, order or afterSequence',
  ])
  async messages(
    @CurrentUser() subject: UserSubject,
    @Param('conversationId', uuidParam('conversationId')) conversationId: string,
    @Query() query: ConversationMessagesQueryDto,
  ): Promise<CursorPage<ConversationMessageView>> {
    const page = await this.listMessages.execute(subject, conversationId, query);
    return { items: page.items.map(presentMessage), pageInfo: { ...page.pageInfo } };
  }

  @Post('conversations/:conversationId/messages')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Send a message',
    description:
      'Either side, in person: the person who enquired, or an administrator or agent. Plain text. Contact ' +
      'details are masked, warned about or allowed by the market’s policy. Never edited or deleted once sent.',
  })
  @ApiCreatedResponse({ type: SentMessageViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member who does not work leads, or while impersonating'],
    CONVERSATION_CONCEALED,
    [422, 'VALIDATION_FAILED'],
  )
  async send(
    @CurrentUser() subject: UserSubject,
    @Param('conversationId', uuidParam('conversationId')) conversationId: string,
    @Body() body: SendMessageRequestDto,
  ): Promise<SentMessageView> {
    const { message, contactCheck } = await this.sendMessage.execute(
      subject,
      conversationId,
      body.body,
    );
    return { ...presentMessage(message), contactCheck };
  }

  @Post('conversations/:conversationId/read-markers')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Mark a conversation read up to a message',
    description:
      'Only ever moves forward. Answers with the conversation and the caller’s unread count.',
  })
  @ApiCreatedResponse({ type: ConversationViewDto })
  @ApiErrors(CONVERSATION_CONCEALED, [
    422,
    'VALIDATION_FAILED, including a message from another conversation',
  ])
  async markAsRead(
    @CurrentUser() subject: UserSubject,
    @Param('conversationId', uuidParam('conversationId')) conversationId: string,
    @Body() body: ReadMarkerRequestDto,
  ): Promise<ConversationView> {
    return presentConversation(
      await this.markRead.execute(subject, conversationId, body.lastReadMessageId),
    );
  }
}

/**
 * Offers on listings for sale or commercial lease. LEAD-015 to LEAD-022.
 * Accepting one begins a process subject to contract, due diligence and
 * legal completion, and nothing is final until that process completes.
 */
@ApiTags('Offers')
@ApiSession()
@Controller()
export class OffersController {
  constructor(
    private readonly createOffer: CreateOfferUseCase,
    private readonly getOffer: GetOfferUseCase,
    private readonly listOffers: ListOffersUseCase,
    private readonly respond: RespondToOfferUseCase,
    private readonly counter: CounterOfferUseCase,
    private readonly withdraw: WithdrawOfferUseCase,
    private readonly addNotice: AddAcceptanceNoticeUseCase,
  ) {}

  @Post('offers')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Make an offer',
    description:
      'On a published listing for sale or commercial lease the person has enquired about: an amount in minor ' +
      'units and a currency, conditions, and an expiry within 90 days. It sets nothing aside: others may offer too.',
  })
  @ApiCreatedResponse({ type: OfferViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN for a member of the listing’s organization or while impersonating'],
    NOT_PUBLISHED,
    [409, 'ENQUIRY_REQUIRED'],
    [422, 'VALIDATION_FAILED, including a listing that is not for sale or commercial lease'],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateOfferRequestDto,
  ): Promise<OfferView> {
    return presentOffer(
      await this.createOffer.execute(subject, {
        listingId: body.listingId,
        amount: {
          amountMinor: body.amount.amountMinor,
          currency: asCurrencyCode(body.amount.currency),
        },
        conditions: body.conditions ?? null,
        expiresAt: new Date(body.expiresAt),
      }),
    );
  }

  @Get('me/offers')
  @ApiOperation({
    summary: 'My offers',
    description: 'Newest first. Cursor paginated. Filter by status or listing.',
  })
  @ApiOkResponse({ type: OfferPageDto })
  @ApiErrors([422, 'An unknown status, listingId not a UUID, or an invalid cursor or limit'])
  async mine(
    @CurrentUser() subject: UserSubject,
    @Query() query: OffersQueryDto,
  ): Promise<CursorPage<OfferView>> {
    const page = await this.listOffers.mine(subject, query);
    return { items: page.items.map(presentOffer), pageInfo: { ...page.pageInfo } };
  }

  @Get('organizations/:organizationId/offers')
  @ApiOperation({
    summary: 'Offers an organization handles or owns',
    description:
      'On listings it handles and on property it owns. Newest first. Cursor paginated. Filter by status or ' +
      'listing.',
  })
  @ApiOkResponse({ type: OfferPageDto })
  @ApiErrors(
    [404, 'Not a member of that organization'],
    [422, 'An unknown status, listingId not a UUID, or an invalid cursor or limit'],
  )
  async forOrganization(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: OffersQueryDto,
  ): Promise<CursorPage<OfferView>> {
    const page = await this.listOffers.forOrganization(subject, organizationId, query);
    return { items: page.items.map(presentOffer), pageInfo: { ...page.pageInfo } };
  }

  @Get('offers/:offerId')
  @ApiOperation({
    summary: 'An offer',
    description:
      'The person who made it, the organization handling the listing and the owner. No other buyer.',
  })
  @ApiOkResponse({ type: OfferViewDto })
  @ApiErrors(OFFER_CONCEALED, [422, 'offerId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('offerId', uuidParam('offerId')) offerId: string,
  ): Promise<OfferView> {
    return presentOffer(await this.getOffer.execute(subject, offerId));
  }

  @Post('offers/:offerId/responses')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Answer an offer',
    description:
      'The side that did not make it: consider, accept or decline it while it is open. An acceptance records ' +
      'the notice it was given under, and begins a process that remains subject to contract, due diligence and ' +
      'legal completion.',
  })
  @ApiCreatedResponse({ type: OfferViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating, or for a member who does not work leads'],
    OFFER_CONCEALED,
    [409, 'OFFER_STATE_INVALID: not open, or not this side’s to answer'],
    [422, 'VALIDATION_FAILED'],
    [503, 'SERVICE_UNAVAILABLE: no reviewed acceptance notice is configured'],
  )
  async answer(
    @CurrentUser() subject: UserSubject,
    @Param('offerId', uuidParam('offerId')) offerId: string,
    @Body() body: RespondToOfferRequestDto,
  ): Promise<OfferView> {
    return presentOffer(await this.respond.execute(subject, offerId, body.response));
  }

  @Post('offers/:offerId/counter-offers')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Counter an offer',
    description:
      'A new offer linked to the one it answers, which becomes `countered`. An offer is countered at most once.',
  })
  @ApiCreatedResponse({ type: OfferViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating, or for a member who does not work leads'],
    OFFER_CONCEALED,
    [409, 'OFFER_STATE_INVALID; CONFLICT when it was countered a moment ago'],
    [422, 'VALIDATION_FAILED'],
  )
  async counterOffer(
    @CurrentUser() subject: UserSubject,
    @Param('offerId', uuidParam('offerId')) offerId: string,
    @Body() body: CounterOfferRequestDto,
  ): Promise<OfferView> {
    return presentOffer(
      await this.counter.execute(subject, offerId, {
        amount: {
          amountMinor: body.amount.amountMinor,
          currency: asCurrencyCode(body.amount.currency),
        },
        conditions: body.conditions ?? null,
        expiresAt: new Date(body.expiresAt),
      }),
    );
  }

  @Post('offers/:offerId/withdrawals')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Withdraw an offer',
    description: 'The side that made it, while it is open.',
  })
  @ApiCreatedResponse({ type: OfferViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating'],
    OFFER_CONCEALED,
    [409, 'OFFER_STATE_INVALID'],
    [422, 'offerId is not a UUID'],
  )
  async withdrawOffer(
    @CurrentUser() subject: UserSubject,
    @Param('offerId', uuidParam('offerId')) offerId: string,
  ): Promise<OfferView> {
    return presentOffer(await this.withdraw.execute(subject, offerId));
  }

  @Post('admin/offer-acceptance-notices')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Add acceptance wording',
    description:
      'A platform administrator records reviewed wording as a new version. Versions are never edited; the ' +
      'deployment chooses the version in force with OFFER_ACCEPTANCE_NOTICE_VERSION.',
  })
  @ApiCreatedResponse({ type: OfferAcceptanceNoticeViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN: not a platform administrator, or while impersonating'],
    [409, 'CONFLICT: that version exists'],
    [422, 'VALIDATION_FAILED'],
  )
  async addAcceptanceNotice(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateOfferAcceptanceNoticeRequestDto,
  ): Promise<OfferAcceptanceNoticeView> {
    return presentNotice(await this.addNotice.execute(subject, body));
  }
}

/** The acceptance wording in force, for anyone about to accept an offer (LEAD-018). */
@ApiTags('Offers')
@Controller('offer-acceptance-notice')
export class AcceptanceNoticeController {
  constructor(private readonly getNotice: GetAcceptanceNoticeUseCase) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'The acceptance notice in force',
    description:
      'Show it before an offer is accepted. Acceptance is the start of a process, not its end.',
  })
  @ApiOkResponse({ type: OfferAcceptanceNoticeViewDto })
  @ApiErrors([503, 'SERVICE_UNAVAILABLE: no reviewed acceptance notice is configured'])
  async current(): Promise<OfferAcceptanceNoticeView> {
    return presentNotice(await this.getNotice.execute());
  }
}
