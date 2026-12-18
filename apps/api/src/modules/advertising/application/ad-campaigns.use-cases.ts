import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AdCampaignState,
  AdChargeUnit,
  AdObjective,
  AdPlacement,
  AdPricingModel,
  AuditAction,
  EntitlementName,
  ErrorCode,
  OrganizationStatus,
  PlatformRole,
  type AdDeliveryStop,
  type CursorPage,
  type AdCampaignsQuery,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationEntitlements, restoreRoute } from '@/modules/fees/public';
import { ListingDirectory } from '@/modules/listings/public';
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { deliveryStops, judgeTargeting } from '../domain/advertising-rules';
import type {
  AdCampaignBillEntity,
  AdCampaignEntity,
  AdCampaignPlacementEntity,
} from '../infrastructure/advertising.entities';
import { AdvertisingTables } from '../infrastructure/advertising-tables';
import { rateInForce } from './ad-placements.use-cases';

/** Staff who see any organization's campaigns as it does. */
export const ADVERTISING_STAFF: readonly PlatformRole[] = [
  PlatformRole.Administrator,
  PlatformRole.FinanceOperator,
  PlatformRole.SupportAgent,
];

/** The longest a campaign may run. */
export const MAX_CAMPAIGN_DAYS = 365;

/** What a campaign has delivered, from its own deliveries and bills. */
export interface CampaignFigures {
  readonly impressions: number;
  readonly clicks: number;
  readonly billedMinor: bigint;
}

/** A campaign as its organization sees it, at one instant. */
export interface AdCampaignRecord {
  readonly campaign: AdCampaignEntity;
  /** In the order the campaign names them. */
  readonly placements: readonly AdCampaignPlacementEntity[];
  /** Those of its placements the organization's subscription includes now (ADS-021). */
  readonly entitledPlacements: readonly AdPlacement[];
  readonly stops: readonly AdDeliveryStop[];
  readonly figures: CampaignFigures;
}

export interface CreateCampaignInput {
  readonly listingId: string;
  readonly name: string;
  readonly objective: AdObjective;
  readonly placements: readonly AdPlacement[];
  readonly pricingModel: AdPricingModel;
  readonly budgetMinor: number;
  readonly currency: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  /** Exactly as the client sent it: ADS-018 judges every field it names. */
  readonly targeting: unknown;
}

export interface ChangeCampaignInput {
  readonly version: number;
  readonly state?: AdCampaignState;
  readonly name?: string;
  readonly budgetMinor?: number;
}

const ownerOf = (organizationId: string): OrganizationScope =>
  OrganizationScope.forSystem('ad-delivery', [organizationId]);

function driverError(error: unknown): { code?: string; constraint?: string } | null {
  return (
    (error as { driverError?: { code?: string; constraint?: string } } | null)?.driverError ?? null
  );
}

/** The unit a campaign is charged by follows from what it buys. */
export function chargeUnitFor(objective: AdObjective): AdChargeUnit {
  return objective === AdObjective.Reach ? AdChargeUnit.Impression : AdChargeUnit.Click;
}

/**
 * Each campaign's impressions, clicks and billed spend, in one query
 * however many are asked about.
 */
async function figuresOf(
  manager: EntityManager,
  campaigns: readonly AdCampaignEntity[],
): Promise<Map<string, CampaignFigures>> {
  const figures = new Map<string, CampaignFigures>();
  if (campaigns.length === 0) {
    return figures;
  }
  const scope = OrganizationScope.forSystem('ad-delivery', [
    ...new Set(campaigns.map((campaign) => campaign.organizationId)),
  ]);
  const rows = await AdvertisingTables.deliveries
    .createQueryBuilder(manager, scope, 'delivery')
    .select('delivery.campaign_id', 'campaign_id')
    .addSelect(`count(*) FILTER (WHERE delivery.kind = 'impression')`, 'impressions')
    .addSelect(`count(*) FILTER (WHERE delivery.kind = 'click')`, 'clicks')
    .addSelect(
      'coalesce(sum(delivery.charged_minor) FILTER (WHERE delivery.bill_id IS NOT NULL), 0)',
      'billed',
    )
    .andWhere('delivery.campaign_id IN (:...campaignIds)', {
      campaignIds: campaigns.map((campaign) => campaign.id),
    })
    .groupBy('delivery.campaign_id')
    .getRawMany<{ campaign_id: string; impressions: string; clicks: string; billed: string }>();
  for (const row of rows) {
    figures.set(row.campaign_id, {
      impressions: Number(row.impressions),
      clicks: Number(row.clicks),
      billedMinor: BigInt(row.billed),
    });
  }
  return figures;
}

const NO_FIGURES: CampaignFigures = { impressions: 0, clicks: 0, billedMinor: 0n };

/** Each campaign's priced placements, in the order the campaign names them. */
async function placementsOf(
  manager: EntityManager,
  campaigns: readonly AdCampaignEntity[],
): Promise<Map<string, AdCampaignPlacementEntity[]>> {
  const byCampaign = new Map<string, AdCampaignPlacementEntity[]>();
  if (campaigns.length === 0) {
    return byCampaign;
  }
  const rows = await AdvertisingTables.placements.find(
    manager,
    OrganizationScope.forSystem('ad-delivery', [
      ...new Set(campaigns.map((campaign) => campaign.organizationId)),
    ]),
    { where: { campaignId: In(campaigns.map((campaign) => campaign.id)) } },
  );
  for (const campaign of campaigns) {
    byCampaign.set(
      campaign.id,
      campaign.placements
        .map((placement) =>
          rows.find((row) => row.campaignId === campaign.id && row.placement === placement),
        )
        .filter((row): row is AdCampaignPlacementEntity => row !== undefined),
    );
  }
  return byCampaign;
}

/**
 * Builds each campaign's record at `at`: why it is not delivering, read
 * from the publish gate (ADS-013) and the organization's entitlements
 * (ADS-021) at that instant, and what it delivered.
 */
export async function recordsOf(
  manager: EntityManager,
  listings: ListingDirectory,
  entitlements: OrganizationEntitlements,
  campaigns: readonly AdCampaignEntity[],
  at: Date,
): Promise<AdCampaignRecord[]> {
  const visible = await listings.publicAmong(manager, [
    ...new Set(campaigns.map((campaign) => campaign.listingId)),
  ]);
  const heldBy = new Map<string, readonly AdPlacement[]>();
  for (const organizationId of new Set(campaigns.map((campaign) => campaign.organizationId))) {
    const held = await entitlements.of(manager, organizationId, at);
    heldBy.set(organizationId, held.entitlements.promotedPlacements);
  }
  const figures = await figuresOf(manager, campaigns);
  const placements = await placementsOf(manager, campaigns);
  return campaigns.map((campaign) => {
    const priced = placements.get(campaign.id) ?? [];
    const held = heldBy.get(campaign.organizationId) ?? [];
    const entitledPlacements = campaign.placements.filter((placement) => held.includes(placement));
    const cheapest = priced.reduce<bigint | null>((lowest, row) => {
      const price = BigInt(row.unitPriceMinor);
      return lowest === null || price < lowest ? price : lowest;
    }, null);
    return {
      campaign,
      placements: priced,
      entitledPlacements,
      stops: deliveryStops(
        {
          state: campaign.state,
          startsAt: campaign.startsAt,
          endsAt: campaign.endsAt,
          budgetMinor: BigInt(campaign.budgetMinor),
          spentMinor: BigInt(campaign.spentMinor),
          unitPriceMinor: cheapest ?? BigInt(campaign.budgetMinor) + 1n,
        },
        at,
        visible.has(campaign.listingId),
        entitledPlacements.length > 0,
      ),
      figures: figures.get(campaign.id) ?? NO_FIGURES,
    };
  });
}

/**
 * Locks the organization for a change to its campaigns, as an
 * administrator acting in person, and refuses one that is not active: a
 * suspended or closed organization's listings are not public, so it has
 * nothing to promote.
 */
async function lockForAdvertising(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  organizationId: string,
  action: typeof Action.AdCampaignCreate | typeof Action.AdCampaignUpdate,
): Promise<{ readonly actor: UserSubject; readonly scope: OrganizationScope }> {
  const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
  const organization = await lockOrganization(manager, scope, organizationId);
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, action, { type: 'organization', id: organizationId });
  if (!organization) {
    throw notFound('Organization');
  }
  if (organization.status !== OrganizationStatus.Active) {
    throw new AppError(
      ErrorCode.ORGANIZATION_STATE_INVALID,
      'Only an active organization can advertise.',
    );
  }
  return { actor, scope };
}

/**
 * `POST /organizations/{organizationId}/ad-campaigns`. ADS-008 to ADS-018.
 *
 * An administrator, in person, under an `Idempotency-Key`. The campaign is
 * created active and delivers from `startsAt`, while its listing is public
 * and its budget can pay for one more unit. Each placement's price is the
 * rate card's at creation, for that placement, the objective's unit and the
 * budget's currency; the request cannot set it. Refused:
 *
 * - `ADVERTISING_BILLING_OFF` while payment collection is off: advertising
 *   is billed after delivery, and a bill nobody can pay is a debt the
 *   platform should not create (the reasoning of FEE-017);
 * - `AD_PRICING_MODEL_UNAVAILABLE` for an auction: there is none;
 * - `AD_TARGETING_PROHIBITED` for targeting that names a person;
 * - `ENTITLEMENT_REQUIRED` for a placement the organization's subscription
 *   does not include now, each named with the route to a plan that does
 *   (ADS-020, ADS-021);
 * - `LISTING_STATE_INVALID` unless the listing is public now (ADS-013);
 * - `AD_PLACEMENT_NOT_PRICED` when the rate card has no price for a
 *   placement it names.
 */
@Injectable()
export class CreateAdCampaignUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: CreateCampaignInput,
  ): Promise<AdCampaignRecord> {
    this.authorization.ensure(subject, Action.AdCampaignCreate, {
      type: 'organization',
      id: organizationId,
    });
    const verdict = judgeTargeting(input.targeting);
    if (verdict.prohibited.length > 0) {
      throw new AppError(
        ErrorCode.AD_TARGETING_PROHIBITED,
        'Advertising never targets a protected attribute, an inferred sensitive characteristic or a person’s location.',
        { details: [...verdict.prohibited, ...verdict.invalid] },
      );
    }
    if (verdict.invalid.length > 0) {
      throw validationFailed(verdict.invalid);
    }
    if (input.pricingModel !== AdPricingModel.FixedPrice) {
      throw new AppError(
        ErrorCode.AD_PRICING_MODEL_UNAVAILABLE,
        'Only a fixed price from the rate card is offered. There is no auction.',
      );
    }
    const placements = [...new Set(input.placements)];
    if (placements.length !== input.placements.length) {
      throw validationFailed([
        { field: 'placements', rule: 'unique', message: 'each placement is named once' },
      ]);
    }
    if (placements.includes(AdPlacement.LocalityFeature) && verdict.localities.length === 0) {
      throw validationFailed([
        {
          field: 'targeting.localities',
          rule: 'required',
          message: 'a locality feature campaign names the localities it is shown in',
        },
      ]);
    }
    if (placements.includes(AdPlacement.HomepageFeature) && verdict.localities.length > 0) {
      throw validationFailed([
        {
          field: 'placements',
          rule: 'homepageUntargeted',
          message:
            'the homepage names no locality, so a campaign targeting localities is not shown there',
        },
      ]);
    }
    const now = this.clock.now();
    const days = (input.endsAt.getTime() - input.startsAt.getTime()) / 86_400_000;
    if (input.endsAt <= input.startsAt || input.endsAt <= now || days > MAX_CAMPAIGN_DAYS) {
      throw validationFailed([
        {
          field: 'endsAt',
          rule: 'schedule',
          message: `endsAt must be after startsAt and in the future, at most ${MAX_CAMPAIGN_DAYS} days after startsAt`,
        },
      ]);
    }
    if (!this.config.features.payments) {
      throw new AppError(
        ErrorCode.ADVERTISING_BILLING_OFF,
        'Advertising is billed through the payment provider, which is switched off.',
      );
    }
    const chargeUnit = chargeUnitFor(input.objective);
    return this.dataSource.transaction(async (manager) => {
      const { actor, scope } = await lockForAdvertising(
        manager,
        this.authorization,
        subject,
        organizationId,
        Action.AdCampaignCreate,
      );
      await this.entitlements.ensurePlacements(manager, organizationId, placements, now);
      const listing = await this.listings.facts(manager, input.listingId);
      if (!listing || listing.organizationId !== organizationId) {
        throw notFound('Listing');
      }
      if (!(await this.listings.isPublic(manager, listing.id))) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          'Only a listing that is published and public can be promoted.',
        );
      }
      const rates = [];
      for (const placement of placements) {
        const rate = await rateInForce(manager, placement, chargeUnit, input.currency, now);
        if (!rate) {
          throw new AppError(
            ErrorCode.AD_PLACEMENT_NOT_PRICED,
            `The ${placement} placement has no ${chargeUnit} price in ${input.currency}.`,
          );
        }
        rates.push(rate);
      }
      const dearest = rates.reduce((high, rate) => {
        const price = BigInt(rate.priceMinor);
        return price > high ? price : high;
      }, 0n);
      if (BigInt(input.budgetMinor) < dearest) {
        throw validationFailed([
          {
            field: 'budget.amountMinor',
            rule: 'atLeastOneUnit',
            message: `the budget must pay for at least one ${chargeUnit} at every placement, ${dearest} at the dearest`,
          },
        ]);
      }
      const campaignId = randomUUID();
      await AdvertisingTables.campaigns.insert(manager, scope, {
        id: campaignId,
        organizationId,
        listingId: listing.id,
        name: input.name,
        objective: input.objective,
        placements,
        pricingModel: AdPricingModel.FixedPrice,
        chargeUnit,
        currency: input.currency,
        budgetMinor: String(input.budgetMinor),
        targetLocalities: [...verdict.localities],
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        state: AdCampaignState.Active,
        version: 1,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        endedAt: null,
      });
      await AdvertisingTables.placements.insertMany(
        manager,
        scope,
        rates.map((rate) => ({
          campaignId,
          organizationId,
          placement: rate.placement,
          currency: rate.currency,
          chargeUnit,
          rateId: rate.id,
          unitPriceMinor: rate.priceMinor,
        })),
      );
      await this.audit.record(
        {
          action: AuditAction.AdCampaignCreated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'ad_campaign',
          targetId: campaignId,
          metadata: {
            listingId: listing.id,
            placements: rates.map((rate) => `${rate.placement}:${rate.id}:${rate.priceMinor}`),
            chargeUnit,
            budgetMinor: input.budgetMinor,
            currency: input.currency,
          },
        },
        manager,
      );
      const stored = await AdvertisingTables.campaigns.findOne(manager, scope, { id: campaignId });
      const [record] = await recordsOf(manager, this.listings, this.entitlements, [stored!], now);
      return record!;
    });
  }
}

/** `GET /organizations/{organizationId}/ad-campaigns/{campaignId}`. ADS-015, ADS-016. */
@Injectable()
export class GetAdCampaignUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    campaignId: string,
  ): Promise<AdCampaignRecord> {
    this.authorization.ensure(subject, Action.AdCampaignRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const campaign = await AdvertisingTables.campaigns.findOne(
      manager,
      scopeOf(subject, ADVERTISING_STAFF).narrowTo(organizationId),
      { id: campaignId },
    );
    if (!campaign) {
      throw notFound('Campaign');
    }
    const [record] = await recordsOf(
      manager,
      this.listings,
      this.entitlements,
      [campaign],
      this.clock.now(),
    );
    return record!;
  }
}

/** `GET /organizations/{organizationId}/ad-campaigns`. Newest first. ADS-016. */
@Injectable()
export class ListAdCampaignsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: AdCampaignsQuery,
  ): Promise<CursorPage<AdCampaignRecord>> {
    this.authorization.ensure(subject, Action.AdCampaignRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const builder = AdvertisingTables.campaigns.createQueryBuilder(
      manager,
      scopeOf(subject, ADVERTISING_STAFF).narrowTo(organizationId),
      'campaign',
    );
    if (query.state !== undefined) {
      builder.andWhere('campaign.state IN (:...states)', { states: query.state });
    }
    const rows = await keysetPage(builder, 'campaign', 'createdAt', query).getMany();
    const limit = pageLimit(query);
    const records = await recordsOf(
      manager,
      this.listings,
      this.entitlements,
      rows.slice(0, limit),
      this.clock.now(),
    );
    const byId = new Map(records.map((record) => [record.campaign.id, record]));
    return toCursorPage(
      rows,
      limit,
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => byId.get(row.id)!,
    );
  }
}

/**
 * `PATCH /organizations/{organizationId}/ad-campaigns/{campaignId}`. An
 * administrator, in person. Pause, resume, end, rename, or change the
 * budget. The budget is never below the spend: the database refuses it
 * (`ad_campaigns_spend_within_budget`), whatever a delivery committed in
 * between. An ended campaign never changes. Resuming is refused
 * `ENTITLEMENT_REQUIRED` when the organization's subscription includes
 * none of the campaign's placements now: it could deliver nowhere. The
 * refusal names each, with the route to restore them (ADS-022).
 */
@Injectable()
export class ChangeAdCampaignUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    campaignId: string,
    change: ChangeCampaignInput,
  ): Promise<AdCampaignRecord> {
    this.authorization.ensure(subject, Action.AdCampaignUpdate, {
      type: 'organization',
      id: organizationId,
    });
    if (
      change.state === undefined &&
      change.name === undefined &&
      change.budgetMinor === undefined
    ) {
      throw validationFailed([
        { field: 'state', rule: 'oneOf', message: 'name a state, a name or a budget to change' },
      ]);
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        const { actor, scope } = await lockForAdvertising(
          manager,
          this.authorization,
          subject,
          organizationId,
          Action.AdCampaignUpdate,
        );
        const campaign = await AdvertisingTables.campaigns.findOne(
          manager,
          scope,
          { id: campaignId },
          { lock: 'pessimistic_write' },
        );
        if (!campaign) {
          throw notFound('Campaign');
        }
        if (campaign.version !== change.version) {
          throw new AppError(
            ErrorCode.STALE_VERSION,
            'The campaign has changed since it was read. Read it again.',
          );
        }
        if (campaign.state === AdCampaignState.Ended) {
          throw new AppError(
            ErrorCode.AD_CAMPAIGN_STATE_INVALID,
            'An ended campaign never changes.',
          );
        }
        const now = this.clock.now();
        if (change.state === AdCampaignState.Active && campaign.state !== AdCampaignState.Active) {
          const held = await this.entitlements.of(manager, organizationId, now);
          const entitled = campaign.placements.filter((placement) =>
            held.entitlements.promotedPlacements.includes(placement),
          );
          if (entitled.length === 0) {
            throw new AppError(
              ErrorCode.ENTITLEMENT_REQUIRED,
              'The organization’s subscription includes none of the campaign’s placements now, so it would deliver nowhere. Nothing was changed.',
              {
                details: campaign.placements.map((placement) => ({
                  field: EntitlementName.PromotedPlacements,
                  rule: 'entitlement',
                  message: `${placement} is not in the organization’s plan now. ${restoreRoute(organizationId)}`,
                })),
              },
            );
          }
        }
        const values: Partial<AdCampaignEntity> = {
          version: campaign.version + 1,
          updatedAt: now,
        };
        if (change.state !== undefined) {
          values.state = change.state;
          values.endedAt = change.state === AdCampaignState.Ended ? now : null;
        }
        if (change.name !== undefined) {
          values.name = change.name;
        }
        if (change.budgetMinor !== undefined) {
          values.budgetMinor = String(change.budgetMinor);
        }
        await AdvertisingTables.campaigns.update(manager, scope, { id: campaign.id }, values);
        await this.audit.record(
          {
            action: AuditAction.AdCampaignChanged,
            actorType: 'user',
            actorId: actor.userId,
            organizationId,
            targetType: 'ad_campaign',
            targetId: campaign.id,
            metadata: {
              fromState: campaign.state,
              toState: values.state ?? campaign.state,
              fromBudgetMinor: campaign.budgetMinor,
              toBudgetMinor: values.budgetMinor ?? campaign.budgetMinor,
              renamed: change.name !== undefined,
            },
          },
          manager,
        );
        const stored = await AdvertisingTables.campaigns.findOne(manager, scope, {
          id: campaign.id,
        });
        const [record] = await recordsOf(manager, this.listings, this.entitlements, [stored!], now);
        return record!;
      });
    } catch (error) {
      const refusal = driverError(error);
      if (refusal?.code === '23514' && refusal.constraint === 'ad_campaigns_spend_within_budget') {
        throw new AppError(
          ErrorCode.AD_BUDGET_BELOW_SPEND,
          'A budget cannot be set below what the campaign has spent.',
        );
      }
      throw error;
    }
  }
}

/** `GET /organizations/{organizationId}/ad-campaigns/{campaignId}/bills`. ADS-017. Newest first. */
@Injectable()
export class ListAdCampaignBillsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    campaignId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<AdCampaignBillEntity>> {
    this.authorization.ensure(subject, Action.AdCampaignRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const scope = scopeOf(subject, ADVERTISING_STAFF).narrowTo(organizationId);
    const campaign = await AdvertisingTables.campaigns.findOne(manager, scope, { id: campaignId });
    if (!campaign) {
      throw notFound('Campaign');
    }
    const rows = await keysetPage(
      AdvertisingTables.bills
        .createQueryBuilder(manager, scope, 'bill')
        .andWhere('bill.campaign_id = :campaignId', { campaignId }),
      'bill',
      'billedAt',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.billedAt, id: row.id }),
      (row) => row,
    );
  }
}

/** Campaigns by id, for the billing job and the delivery service. */
export async function campaignsByIds(
  manager: EntityManager,
  organizationId: string,
  ids: readonly string[],
): Promise<AdCampaignEntity[]> {
  return ids.length === 0
    ? []
    : AdvertisingTables.campaigns.find(manager, ownerOf(organizationId), {
        where: { id: In([...ids]) },
      });
}
