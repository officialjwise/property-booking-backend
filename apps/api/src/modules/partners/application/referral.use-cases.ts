import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  ReferralConversionKind,
  ReferralExclusion,
  ReferralTargetKind,
  asIsoDateTime,
  type ApproveReferralTermsRequest,
  type IssueReferralLinkRequest,
  type PartnerReferralReport,
  type RecordReferralArrivalRequest,
  type ReferralArrivalView,
  type ReferralClaimView,
  type ReferralLinkView,
  type ReferralTermsView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, featureDisabled, notFound, validationFailed } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  type Subject,
  type UserSubject,
} from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { PlatformSettings } from '@/modules/settings/public';
import {
  arrivalExclusion,
  hashToken,
  linkQuery,
  mintAttributionToken,
  signLink,
  signatureValid,
  targetValid,
  tokenWellFormed,
  type ArrivingCaller,
  type ReferralLinkParts,
} from '../domain/referral-rules';
import { partnerStandingRefusal } from '../domain/partner-rules';
import { PartnerEntity } from '../infrastructure/partner.entities';
import { PartnerAccess, type PartnerRequest } from './partner-access';
import { PLATFORM_SETTING } from './partner-support';

/** Active, with its contract in force: the feed's own standing rule, without the scope. */
function partnerInForce(partner: PartnerEntity, at: Date): boolean {
  return partnerStandingRefusal(partner, at) === null;
}

/** On in the environment, and not switched off (ADM-030). */
async function ensureReferralsOn(settings: PlatformSettings): Promise<void> {
  if (!(await settings.featureOn('referralTracking'))) {
    throw featureDisabled('Referral tracking');
  }
}

/** `REFERRAL_LINK_INVALID`, with the rule that failed, and nothing written. */
function linkInvalid(rule: 'signature' | 'partner'): AppError {
  return new AppError(ErrorCode.REFERRAL_LINK_INVALID, 'This referral link is not valid.', {
    details: [
      {
        field: rule === 'signature' ? 'signature' : 'partnerId',
        rule,
        message:
          rule === 'signature'
            ? 'The signature does not match the link: it was altered or forged.'
            : 'The partner does not hold a referral agreement in force.',
      },
    ],
  });
}

/** Who the caller is, as the exclusion rules read it (PRT-022). */
function arrivingCaller(subject: Subject): ArrivingCaller {
  if (subject.kind !== 'user') return { kind: 'anonymous' };
  return {
    kind: 'user',
    internal: subject.assignedPlatformRoles.length > 0 || subject.impersonatorId !== null,
    organizationIds: subject.memberships.map((membership) => membership.organizationId),
  };
}

/**
 * `POST /admin/partners/{partnerId}/referral-terms` (PRT-019). What the
 * partner's agreement counts as a conversion: an enquiry, a confirmed
 * viewing or an accepted booking. Each approval is a new version; versions
 * never change, and an attribution records the one in force. A platform
 * administrator, in person, freshly re-authenticated. Audited.
 */
@Injectable()
export class ApproveReferralTermsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly settings: PlatformSettings,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    input: ApproveReferralTermsRequest,
  ): Promise<ReferralTermsView> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    await ensureReferralsOn(this.settings);
    return this.dataSource.transaction(async (manager) => {
      const partner = await manager
        .getRepository(PartnerEntity)
        .findOne({ where: { id: partnerId }, lock: { mode: 'pessimistic_write' } });
      if (partner === null) throw notFound('The partner');
      const [last] = await manager.query<Array<{ version: number }>>(
        `SELECT max(version)::int AS version FROM partner_referral_terms WHERE partner_id = $1`,
        [partnerId],
      );
      const version = (last?.version ?? 0) + 1;
      const now = this.clock.now();
      await manager.query(
        `INSERT INTO partner_referral_terms (partner_id, version, conversion_kind, approved_by, approved_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [partnerId, version, input.conversionKind, subject.userId, now],
      );
      await this.audit.record(
        {
          action: AuditAction.PartnerReferralTermsApproved,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner',
          targetId: partnerId,
          metadata: { version, conversionKind: input.conversionKind },
        },
        manager,
      );
      return {
        partnerId: partnerId as Uuid,
        version,
        conversionKind: input.conversionKind,
        approvedAt: asIsoDateTime(now),
      };
    });
  }
}

/**
 * `POST /admin/partners/{partnerId}/referral-links` (PRT-015, PRT-016). A
 * signed link to a listing, a search or a storefront, for a partner with an
 * agreement in force and terms approved: a sister site of the platform's
 * own or an approved partner. A platform administrator, in person.
 * Audited. Issuing one stores nothing else: the signature is the record.
 */
@Injectable()
export class IssueReferralLinkUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: PlatformSettings,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    partnerId: string,
    input: IssueReferralLinkRequest,
  ): Promise<ReferralLinkView> {
    this.authorization.ensure(subject, Action.PartnerManage, PLATFORM_SETTING);
    await ensureReferralsOn(this.settings);
    if (!targetValid(input.targetKind, input.target)) {
      throw validationFailed([
        {
          field: 'target',
          rule: 'target',
          message:
            input.targetKind === ReferralTargetKind.Search
              ? 'A search target is its URL-encoded query string, without ?'
              : 'A listing or storefront target is its id, a UUID',
        },
      ]);
    }
    return this.dataSource.transaction(async (manager) => {
      const partner = await manager
        .getRepository(PartnerEntity)
        .findOne({ where: { id: partnerId } });
      if (partner === null) throw notFound('The partner');
      const [terms] = await manager.query<unknown[]>(
        `SELECT 1 FROM partner_referral_terms WHERE partner_id = $1 LIMIT 1`,
        [partnerId],
      );
      if (!partnerInForce(partner, this.clock.now()) || terms === undefined) {
        throw new AppError(
          ErrorCode.REFERRAL_TERMS_REQUIRED,
          'Referral links are issued to a partner with its contract in force and referral terms approved.',
        );
      }
      const parts: ReferralLinkParts = {
        partnerId,
        targetKind: input.targetKind,
        target: input.target,
        campaign: input.campaign ?? null,
      };
      const signature = signLink(parts, this.config.referrals.signingSecret);
      await this.audit.record(
        {
          action: AuditAction.PartnerReferralLinkIssued,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'partner',
          targetId: partnerId,
          metadata: {
            targetKind: parts.targetKind,
            target: parts.target,
            campaign: parts.campaign,
          },
        },
        manager,
      );
      return {
        partnerId: partnerId as Uuid,
        targetKind: parts.targetKind,
        target: parts.target,
        campaign: parts.campaign,
        signature,
        query: linkQuery(parts, signature),
      };
    });
  }
}

/**
 * `POST /referral-arrivals` (PRT-016, PRT-017, PRT-020, PRT-022). Public;
 * a signed-in visitor is recognised by their session. A link whose
 * signature does not match, or whose partner holds no agreement in force,
 * is refused and records nothing. Otherwise the arrival is recorded with
 * its partner, campaign, target and instant, counted or excluded by rule.
 * A counted arrival of a signed-in visitor is theirs at once; an anonymous
 * one returns a token to claim after signing in. No cookie is set.
 */
@Injectable()
export class RecordReferralArrivalUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly settings: PlatformSettings,
    private readonly listings: ListingDirectory,
  ) {}

  async execute(
    subject: Subject,
    input: RecordReferralArrivalRequest,
    userAgent: string | undefined,
  ): Promise<ReferralArrivalView> {
    await ensureReferralsOn(this.settings);
    const parts: ReferralLinkParts = {
      partnerId: input.partnerId,
      targetKind: input.targetKind,
      target: input.target,
      campaign: input.campaign ?? null,
    };
    if (
      !targetValid(parts.targetKind, parts.target) ||
      !signatureValid(parts, input.signature, this.config.referrals.signingSecret)
    ) {
      throw linkInvalid('signature');
    }
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const partner = await manager
        .getRepository(PartnerEntity)
        .findOne({ where: { id: parts.partnerId } });
      if (partner === null || !partnerInForce(partner, now)) {
        throw linkInvalid('partner');
      }
      const caller = arrivingCaller(subject);
      const exclusion = arrivalExclusion({
        userAgent,
        caller,
        targetOrganizationId: await this.organizationOf(manager, parts),
      });
      const windowDays = this.config.referrals.attributionDays;
      const expiresAt = new Date(now.getTime() + windowDays * 86_400_000);
      const userId = exclusion === null && subject.kind === 'user' ? subject.userId : null;
      const token = exclusion === null && userId === null ? mintAttributionToken() : null;
      await manager.query(
        `INSERT INTO referral_arrivals
           (id, partner_id, target_kind, target, campaign, arrived_at, window_days, expires_at,
            exclusion, token_hash, user_id, claimed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [
          randomUUID(),
          parts.partnerId,
          parts.targetKind,
          parts.target,
          parts.campaign,
          now,
          windowDays,
          expiresAt,
          exclusion,
          token?.hash ?? null,
          userId,
          userId === null ? null : now,
        ],
      );
      return {
        counted: exclusion === null,
        exclusion,
        attributionToken: token?.token ?? null,
        expiresAt: asIsoDateTime(expiresAt),
      };
    });
  }

  /** The organization that owns the link's listing or storefront; a search has none. */
  private async organizationOf(
    manager: EntityManager,
    parts: ReferralLinkParts,
  ): Promise<string | null> {
    if (parts.targetKind === ReferralTargetKind.Storefront) return parts.target;
    if (parts.targetKind === ReferralTargetKind.Listing) {
      return (await this.listings.facts(manager, parts.target))?.organizationId ?? null;
    }
    return null;
  }
}

/**
 * `POST /referral-arrivals/claims` (PRT-017). A signed-in person claims
 * the arrival their token stands for, once, while its window is open. A
 * token that is unknown, spent, expired or of an excluded arrival is
 * refused alike. A staff account, or a member of the organization the
 * link pointed at, cannot claim one (PRT-022).
 */
@Injectable()
export class ClaimReferralArrivalUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly settings: PlatformSettings,
    private readonly listings: ListingDirectory,
  ) {}

  async execute(subject: UserSubject, attributionToken: string): Promise<ReferralClaimView> {
    await ensureReferralsOn(this.settings);
    const refused = new AppError(
      ErrorCode.REFERRAL_TOKEN_INVALID,
      'This attribution token cannot be claimed.',
    );
    if (!tokenWellFormed(attributionToken)) throw refused;
    const caller = arrivingCaller(subject);
    if (caller.kind === 'user' && caller.internal) throw refused;
    return this.dataSource.transaction(async (manager) => {
      const now = this.clock.now();
      const [arrival] = await manager.query<
        Array<{ id: string; target_kind: ReferralTargetKind; target: string; expires_at: Date }>
      >(
        `SELECT id, target_kind, target, expires_at FROM referral_arrivals
          WHERE token_hash = $1 AND exclusion IS NULL AND user_id IS NULL AND expires_at > $2
          FOR UPDATE`,
        [hashToken(attributionToken), now],
      );
      if (arrival === undefined) throw refused;
      const organizationId =
        arrival.target_kind === ReferralTargetKind.Storefront
          ? arrival.target
          : arrival.target_kind === ReferralTargetKind.Listing
            ? ((await this.listings.facts(manager, arrival.target))?.organizationId ?? null)
            : null;
      if (
        organizationId !== null &&
        caller.kind === 'user' &&
        caller.organizationIds.includes(organizationId)
      ) {
        throw refused;
      }
      await manager.query(
        `UPDATE referral_arrivals SET user_id = $2, claimed_at = $3 WHERE id = $1`,
        [arrival.id, subject.userId, now],
      );
      return { claimed: true, expiresAt: asIsoDateTime(arrival.expires_at) };
    });
  }
}

/**
 * `GET /partner/referral-report` (PRT-021, ANL-016). The calling partner's
 * own arrivals and conversions for a period, and nobody else's: the partner
 * is its credential's, never the request's. No earned commission is shown,
 * because none is modelled.
 */
@Injectable()
export class GetPartnerReferralReportUseCase {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly access: PartnerAccess,
  ) {}

  /** Without a period: the thirty days up to and including today, UTC. */
  execute(
    request: PartnerRequest,
    period: { readonly from?: string; readonly until?: string },
  ): Promise<PartnerReferralReport> {
    const tomorrow = new Date(`${this.clock.now().toISOString().slice(0, 10)}T00:00:00.000Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const until = period.until === undefined ? tomorrow : new Date(`${period.until}T00:00:00.000Z`);
    const from =
      period.from === undefined
        ? new Date(until.getTime() - 30 * 86_400_000)
        : new Date(`${period.from}T00:00:00.000Z`);
    const days = (until.getTime() - from.getTime()) / 86_400_000;
    if (!(days > 0) || days > 366) {
      throw validationFailed([
        {
          field: 'until',
          rule: 'period',
          message: 'until must be after from, and at most 366 days after it',
        },
      ]);
    }
    return this.access.serveReferralReport(request, async (manager, partnerId) => {
      const arrivals = await manager.query<Array<{ exclusion: string | null; n: number }>>(
        `SELECT exclusion, count(*)::int AS n FROM referral_arrivals
          WHERE partner_id = $1 AND arrived_at >= $2 AND arrived_at < $3
          GROUP BY exclusion`,
        [partnerId, from, until],
      );
      const conversions = await manager.query<Array<{ kind: ReferralConversionKind; n: number }>>(
        `SELECT conversion_kind AS kind, count(*)::int AS n FROM referral_attributions
          WHERE partner_id = $1 AND converted_at >= $2 AND converted_at < $3
          GROUP BY conversion_kind`,
        [partnerId, from, until],
      );
      const excluded = (rule: ReferralExclusion) =>
        arrivals.find((row) => row.exclusion === rule)?.n ?? 0;
      const converted = (kind: ReferralConversionKind) =>
        conversions.find((row) => row.kind === kind)?.n ?? 0;
      return {
        partnerId: partnerId as Uuid,
        from: asIsoDateTime(from),
        until: asIsoDateTime(until),
        arrivalsCounted: arrivals.find((row) => row.exclusion === null)?.n ?? 0,
        arrivalsExcluded: {
          bot: excluded(ReferralExclusion.Bot),
          internal: excluded(ReferralExclusion.Internal),
          self_referral: excluded(ReferralExclusion.SelfReferral),
        },
        conversions: {
          enquiry: converted(ReferralConversionKind.Enquiry),
          viewing: converted(ReferralConversionKind.Viewing),
          booking: converted(ReferralConversionKind.Booking),
        },
        earnedCommission: null,
        attributionModel: 'last_touch',
        attributionWindowDays: this.config.referrals.attributionDays,
      };
    });
  }
}
