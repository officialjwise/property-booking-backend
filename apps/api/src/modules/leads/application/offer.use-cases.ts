import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OfferResponse,
  OfferSide,
  OfferStatus,
  PlatformRole,
  isCurrencyCode,
  type CursorPage,
  type OffersQuery,
  type Money,
} from '@officialjwise/property-booking-contracts';
import { Brackets, DataSource, In, type EntityManager, type SelectQueryBuilder } from 'typeorm';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import { PropertyDirectory } from '@/modules/properties/public';
import {
  OFFER_INTENTS,
  OFFER_MAX_OPEN_DAYS,
  OPEN_OFFER_STATUSES,
  answeringSide,
  offerStatusAt,
} from '../domain/lead-rules';
import type { OfferAcceptanceNoticeEntity, OfferEntity } from '../infrastructure/lead.entities';
import { OfferAcceptanceNoticeEntity as NoticeTable } from '../infrastructure/lead.entities';
import { LeadTables } from '../infrastructure/lead-tables';
import { publicListing } from './enquiry.use-cases';
import { LeadDirectory } from './lead-directory';
import { participantScope } from './lead-support';

export const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** An offer, with what answered it and the notice it was accepted under. */
export interface OfferRecord {
  readonly offer: OfferEntity;
  /** Its status at the moment of reading: an open offer past its expiry has lapsed. */
  readonly status: OfferStatus;
  readonly counteredByOfferId: string | null;
  readonly notice: OfferAcceptanceNoticeEntity | null;
}

function resourceOf(offer: OfferEntity) {
  return {
    type: 'offer' as const,
    organizationId: offer.organizationId,
    ownerOrganizationId: offer.ownerOrganizationId,
    offerorUserId: offer.offerorUserId,
  };
}

async function recordOf(
  manager: EntityManager,
  offer: OfferEntity,
  now: Date,
): Promise<OfferRecord> {
  const counter = await LeadTables.offers.findOne(manager, participantScope(offer.organizationId), {
    previousOfferId: offer.id,
  });
  const notice = offer.acceptanceNoticeVersion
    ? await manager.getRepository(NoticeTable).findOneBy({ version: offer.acceptanceNoticeVersion })
    : null;
  return {
    offer,
    status: offerStatusAt(offer, now),
    counteredByOfferId: counter?.id ?? null,
    notice,
  };
}

function validTerms(amount: Money, expiresAt: Date, now: Date): void {
  const problems = [];
  if (!Number.isSafeInteger(amount.amountMinor) || amount.amountMinor <= 0) {
    problems.push({
      field: 'amount.amountMinor',
      rule: 'positiveInteger',
      message: 'must be a positive whole number of minor units',
    });
  }
  if (!isCurrencyCode(amount.currency)) {
    problems.push({
      field: 'amount.currency',
      rule: 'iso4217',
      message: 'must be an ISO 4217 code',
    });
  }
  if (expiresAt.getTime() <= now.getTime()) {
    problems.push({ field: 'expiresAt', rule: 'future', message: 'must be in the future' });
  } else if (expiresAt.getTime() > now.getTime() + OFFER_MAX_OPEN_DAYS * 86_400_000) {
    problems.push({
      field: 'expiresAt',
      rule: 'max',
      message: `must be within ${OFFER_MAX_OPEN_DAYS} days`,
    });
  }
  if (problems.length > 0) {
    throw validationFailed(problems);
  }
}

/** Loads an offer the subject may see, re-reading memberships first. */
async function loadOffer(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  offerId: string,
  action: typeof Action.OfferRead | typeof Action.OfferRespond | typeof Action.OfferWithdraw,
  lock = false,
): Promise<{ offer: OfferEntity; actor: UserSubject }> {
  const offer = await LeadTables.offers.findOne(
    manager,
    participantScope(),
    { id: offerId },
    lock ? { lock: 'pessimistic_write' } : {},
  );
  if (!offer) {
    throw notFound('Offer');
  }
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, action, resourceOf(offer));
  return { offer, actor };
}

/** The side the subject acts for on this offer. */
function sideOn(subject: UserSubject, offer: OfferEntity): OfferSide {
  return subject.userId === offer.offerorUserId ? OfferSide.Offeror : OfferSide.Organization;
}

/**
 * `POST /offers`. LEAD-015, LEAD-020. A person who has enquired about a
 * published listing for sale or commercial lease offers an amount, in a
 * currency, with conditions and an expiry. It joins their lead, and sets
 * nothing aside: other people may still offer.
 */
@Injectable()
export class CreateOfferUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly properties: PropertyDirectory,
    private readonly leads: LeadDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    input: { listingId: string; amount: Money; conditions: string | null; expiresAt: Date },
  ): Promise<OfferRecord> {
    const now = this.clock.now();
    return this.dataSource.transaction(async (manager) => {
      const listing = await publicListing(manager, this.listings, input.listingId);
      this.authorization.ensure(subject, Action.OfferCreate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if (!OFFER_INTENTS.includes(listing.intent)) {
        throw validationFailed([
          {
            field: 'listingId',
            rule: 'offerIntent',
            message: 'Offers are made on listings for sale or commercial lease',
          },
        ]);
      }
      validTerms(input.amount, input.expiresAt, now);
      const lead = await this.leads.openLeadOf(manager, subject.userId, listing.id, true);
      if (!lead) {
        throw new AppError(
          ErrorCode.ENQUIRY_REQUIRED,
          'Send an enquiry about this listing first: an offer is made in its conversation.',
        );
      }
      const owner = await this.properties.ownerOf(manager, listing.propertyId);
      const offer = await LeadTables.offers.insert(
        manager,
        OrganizationScope.forSystem('event-reaction', [listing.organizationId]),
        {
          id: randomUUID(),
          organizationId: listing.organizationId,
          ownerOrganizationId: owner ?? listing.organizationId,
          listingId: listing.id,
          leadId: lead.id,
          offerorUserId: subject.userId,
          madeBy: OfferSide.Offeror,
          madeByUserId: subject.userId,
          amountMinor: String(input.amount.amountMinor),
          currency: input.amount.currency,
          conditions: input.conditions,
          expiresAt: input.expiresAt,
          status: OfferStatus.Submitted,
          previousOfferId: null,
          respondedAt: null,
          respondedBy: null,
          acceptanceNoticeVersion: null,
          createdAt: now,
          updatedAt: now,
        },
      );
      await this.leads.advance(manager, lead.id, 'offer_made', subject.userId, now);
      return recordOf(manager, offer, now);
    });
  }
}

/**
 * The acceptance notice in force: the version this deployment is configured
 * to show (LEAD-018). Its wording is data, so counsel's text replaces the
 * placeholder by adding a version, without a code change.
 */
@Injectable()
export class AcceptanceNotices {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  async current(manager: EntityManager): Promise<OfferAcceptanceNoticeEntity> {
    const notice = await manager
      .getRepository(NoticeTable)
      .findOneBy({ version: this.config.leads.acceptanceNoticeVersion });
    if (!notice) {
      throw new AppError(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Offers cannot be accepted until the acceptance notice is configured.',
      );
    }
    if (notice.isPlaceholder && this.config.env === 'production') {
      throw new AppError(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Offers cannot be accepted until reviewed acceptance wording is configured.',
      );
    }
    return notice;
  }
}

/**
 * `POST /offers/{offerId}/responses`. LEAD-016 to LEAD-018. The side that
 * did not make the offer considers, accepts or declines it while it is open.
 * Acceptance records the notice it was given under: the start of a process
 * subject to contract, due diligence and legal completion, never a
 * concluded transaction (INV-D6).
 */
@Injectable()
export class RespondToOfferUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly notices: AcceptanceNotices,
  ) {}

  async execute(
    subject: UserSubject,
    offerId: string,
    response: OfferResponse,
  ): Promise<OfferRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { offer, actor } = await loadOffer(
        manager,
        this.authorization,
        subject,
        offerId,
        Action.OfferRespond,
        true,
      );
      const now = this.clock.now();
      if (sideOn(actor, offer) !== answeringSide(offer.madeBy)) {
        throw new AppError(
          ErrorCode.OFFER_STATE_INVALID,
          'An offer is answered by the side that did not make it.',
        );
      }
      const status = offerStatusAt(offer, now);
      const open =
        status === OfferStatus.Submitted ||
        (status === OfferStatus.UnderConsideration &&
          response !== OfferResponse.UnderConsideration);
      if (!open) {
        throw new AppError(ErrorCode.OFFER_STATE_INVALID, `The offer is ${status}.`);
      }
      const notice =
        response === OfferResponse.Accepted ? await this.notices.current(manager) : null;
      const scope = OrganizationScope.forSystem('event-reaction', [offer.organizationId]);
      await LeadTables.offers.update(
        manager,
        scope,
        { id: offer.id },
        response === OfferResponse.UnderConsideration
          ? { status: OfferStatus.UnderConsideration, updatedAt: now }
          : {
              status:
                response === OfferResponse.Accepted ? OfferStatus.Accepted : OfferStatus.Declined,
              respondedAt: now,
              respondedBy: actor.userId,
              acceptanceNoticeVersion: notice?.version ?? null,
              updatedAt: now,
            },
      );
      if (response !== OfferResponse.UnderConsideration) {
        await this.audit.record(
          {
            action:
              response === OfferResponse.Accepted
                ? AuditAction.OfferAccepted
                : AuditAction.OfferDeclined,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: offer.organizationId,
            targetType: 'offer',
            targetId: offer.id,
            metadata: notice ? { noticeVersion: notice.version } : {},
          },
          manager,
        );
      }
      const updated = await LeadTables.offers.findOne(manager, scope, { id: offer.id });
      return recordOf(manager, updated!, now);
    });
  }
}

/**
 * `POST /offers/{offerId}/counter-offers`. LEAD-017. The answering side
 * proposes different terms as a new offer linked to the one it answers,
 * which becomes `countered`. An offer is countered at most once, and the
 * database refuses a second counter to the same offer, so the chain never
 * forks.
 */
@Injectable()
export class CounterOfferUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    offerId: string,
    input: { amount: Money; conditions: string | null; expiresAt: Date },
  ): Promise<OfferRecord> {
    const now = this.clock.now();
    return this.dataSource.transaction(async (manager) => {
      const { offer, actor } = await loadOffer(
        manager,
        this.authorization,
        subject,
        offerId,
        Action.OfferRespond,
        true,
      );
      const side = sideOn(actor, offer);
      if (side !== answeringSide(offer.madeBy)) {
        throw new AppError(
          ErrorCode.OFFER_STATE_INVALID,
          'An offer is countered by the side that did not make it.',
        );
      }
      const status = offerStatusAt(offer, now);
      if (!OPEN_OFFER_STATUSES.includes(status)) {
        throw new AppError(ErrorCode.OFFER_STATE_INVALID, `The offer is ${status}.`);
      }
      validTerms(input.amount, input.expiresAt, now);
      const scope = OrganizationScope.forSystem('event-reaction', [offer.organizationId]);
      await LeadTables.offers.update(
        manager,
        scope,
        { id: offer.id },
        {
          status: OfferStatus.Countered,
          respondedAt: now,
          respondedBy: actor.userId,
          updatedAt: now,
        },
      );
      const counter = await LeadTables.offers.insert(manager, scope, {
        id: randomUUID(),
        organizationId: offer.organizationId,
        ownerOrganizationId: offer.ownerOrganizationId,
        listingId: offer.listingId,
        leadId: offer.leadId,
        offerorUserId: offer.offerorUserId,
        madeBy: side,
        madeByUserId: actor.userId,
        amountMinor: String(input.amount.amountMinor),
        currency: input.amount.currency,
        conditions: input.conditions,
        expiresAt: input.expiresAt,
        status: OfferStatus.Submitted,
        previousOfferId: offer.id,
        respondedAt: null,
        respondedBy: null,
        acceptanceNoticeVersion: null,
        createdAt: now,
        updatedAt: now,
      });
      return recordOf(manager, counter, now);
    });
  }
}

/** `POST /offers/{offerId}/withdrawals`. The side that made an open offer takes it back (LEAD-016). */
@Injectable()
export class WithdrawOfferUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, offerId: string): Promise<OfferRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { offer, actor } = await loadOffer(
        manager,
        this.authorization,
        subject,
        offerId,
        Action.OfferWithdraw,
        true,
      );
      const now = this.clock.now();
      if (sideOn(actor, offer) !== offer.madeBy) {
        throw new AppError(
          ErrorCode.OFFER_STATE_INVALID,
          'Only the side that made an offer withdraws it.',
        );
      }
      const status = offerStatusAt(offer, now);
      if (!OPEN_OFFER_STATUSES.includes(status)) {
        throw new AppError(ErrorCode.OFFER_STATE_INVALID, `The offer is ${status}.`);
      }
      const scope = OrganizationScope.forSystem('event-reaction', [offer.organizationId]);
      await LeadTables.offers.update(
        manager,
        scope,
        { id: offer.id },
        {
          status: OfferStatus.Withdrawn,
          respondedAt: now,
          respondedBy: actor.userId,
          updatedAt: now,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.OfferWithdrawn,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: offer.organizationId,
          targetType: 'offer',
          targetId: offer.id,
        },
        manager,
      );
      const updated = await LeadTables.offers.findOne(manager, scope, { id: offer.id });
      return recordOf(manager, updated!, now);
    });
  }
}

/** `GET /offers/{offerId}`. LEAD-022: the offeror, the organization and the owner; nobody else. */
@Injectable()
export class GetOfferUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, offerId: string): Promise<OfferRecord> {
    return this.dataSource.transaction(async (manager) => {
      const { offer } = await loadOffer(
        manager,
        this.authorization,
        subject,
        offerId,
        Action.OfferRead,
      );
      return recordOf(manager, offer, this.clock.now());
    });
  }
}

/**
 * `GET /organizations/{organizationId}/offers` and `GET /me/offers`, newest
 * first. An organization sees the offers on listings it handles and on
 * property it owns; a person sees their own and nobody else's (LEAD-022).
 */
@Injectable()
export class ListOffersUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
  ) {}

  async forOrganization(
    subject: UserSubject,
    organizationId: string,
    query: OffersQuery,
  ): Promise<CursorPage<OfferRecord>> {
    this.authorization.ensure(subject, Action.OfferList, {
      type: 'organization',
      id: organizationId,
    });
    const scope = (
      subject.memberships.some((membership) => membership.organizationId === organizationId)
        ? OrganizationScope.ofSubject(subject)
        : OrganizationScope.platformWide(subject, STAFF_READERS)
    ).narrowTo(organizationId);
    return this.page(scope, query, null);
  }

  async mine(subject: UserSubject, query: OffersQuery): Promise<CursorPage<OfferRecord>> {
    this.authorization.ensure(subject, Action.OfferListOwn, { type: 'user', id: subject.userId });
    return this.page(participantScope(), query, subject.userId);
  }

  private page(
    scope: OrganizationScope,
    query: OffersQuery,
    offerorUserId: string | null,
  ): Promise<CursorPage<OfferRecord>> {
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const builder = LeadTables.offers.createQueryBuilder(manager, scope, 'offer');
      if (offerorUserId) {
        builder.andWhere('offer.offerorUserId = :offeror', { offeror: offerorUserId });
      }
      if (query.status !== undefined) {
        whereOfferStatusIn(builder, 'offer', query.status, now);
      }
      if (query.listingId !== undefined) {
        builder.andWhere('offer.listingId = :listingId', { listingId: query.listingId });
      }
      const rows = await keysetPage(builder, 'offer', 'createdAt', query).getMany();
      const page = toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.createdAt, id: row.id }),
        (row) => row,
      );
      const items: OfferRecord[] = [];
      for (const offer of page.items) {
        items.push(await recordOf(manager, offer, now));
      }
      return { items, pageInfo: page.pageInfo };
    });
  }
}

/**
 * Offers whose status at `now` is one of `statuses`: `offerStatusAt` in SQL,
 * so a filter and the status it shows always agree. An open offer past its
 * expiry is `lapsed` before the sweep records it, and is then no longer
 * `submitted` or `under_consideration`.
 */
export function whereOfferStatusIn(
  builder: SelectQueryBuilder<OfferEntity>,
  alias: string,
  statuses: readonly OfferStatus[],
  now: Date,
): SelectQueryBuilder<OfferEntity> {
  const open = statuses.filter((status) => OPEN_OFFER_STATUSES.includes(status));
  const settled = statuses.filter(
    (status) => !OPEN_OFFER_STATUSES.includes(status) && status !== OfferStatus.Lapsed,
  );
  return builder.andWhere(
    new Brackets((any) => {
      any.where('false');
      if (settled.length > 0) {
        any.orWhere(`${alias}.status IN (:...offerSettled)`, { offerSettled: settled });
      }
      if (open.length > 0) {
        any.orWhere(`(${alias}.status IN (:...offerOpen) AND ${alias}.expiresAt > :offerNow)`, {
          offerOpen: open,
          offerNow: now,
        });
      }
      if (statuses.includes(OfferStatus.Lapsed)) {
        any.orWhere(
          `(${alias}.status = :offerLapsed OR ` +
            `(${alias}.status IN (:...offerOpenAll) AND ${alias}.expiresAt <= :offerNow))`,
          {
            offerLapsed: OfferStatus.Lapsed,
            offerOpenAll: [...OPEN_OFFER_STATUSES],
            offerNow: now,
          },
        );
      }
    }),
  );
}

/**
 * `POST /admin/offer-acceptance-notices`. A platform administrator records
 * new acceptance wording as a new version (LEAD-018). Versions are never
 * edited; the deployment chooses which one is in force.
 */
@Injectable()
export class AddAcceptanceNoticeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    input: { version: string; text: string },
  ): Promise<OfferAcceptanceNoticeEntity> {
    this.authorization.ensure(subject, Action.OfferAcceptanceNoticeCreate, {
      type: 'platform_setting',
    });
    return this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(NoticeTable);
      if (await repository.findOneBy({ version: input.version })) {
        throw conflict('That version already exists. Wording is never changed: add a new version.');
      }
      const notice = repository.create({
        version: input.version,
        text: input.text,
        isPlaceholder: false,
        createdAt: this.clock.now(),
        createdBy: subject.userId,
      });
      await repository.insert(notice);
      await this.audit.record(
        {
          action: AuditAction.OfferAcceptanceNoticeAdded,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'offer_acceptance_notice',
          targetId: input.version,
        },
        manager,
      );
      return notice;
    });
  }
}

/** `GET /offer-acceptance-notice`: the wording in force, shown before anyone accepts (LEAD-018). */
@Injectable()
export class GetAcceptanceNoticeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly notices: AcceptanceNotices,
  ) {}

  async execute(): Promise<OfferAcceptanceNoticeEntity> {
    return this.dataSource.transaction((manager) => this.notices.current(manager));
  }
}

/** Open offers past their expiry, recorded as lapsed (LEAD-016). */
export async function lapseOffers(manager: EntityManager, now: Date): Promise<number> {
  const due = await LeadTables.offers
    .createQueryBuilder(manager, OrganizationScope.forSystem('scheduled-sweep'), 'offer')
    .andWhere('offer.status IN (:...open)', { open: OPEN_OFFER_STATUSES })
    .andWhere('offer.expiresAt <= :now', { now })
    .orderBy('offer.expiresAt', 'ASC')
    .limit(500)
    .setLock('pessimistic_write')
    .setOnLocked('skip_locked')
    .getMany();
  if (due.length === 0) {
    return 0;
  }
  return LeadTables.offers.update(
    manager,
    OrganizationScope.forSystem('scheduled-sweep'),
    { id: In(due.map((offer) => offer.id)) },
    { status: OfferStatus.Lapsed, updatedAt: now },
  );
}
