import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
  PlatformRole,
  SUBSCRIPTION_DUNNING_DAYS,
  SubscriptionEndReason,
  SubscriptionInvoiceVoidReason,
  SubscriptionStanding,
  SubscriptionState,
  type ChangeSubscriptionRequest,
  type CursorPage,
  type CursorPageQuery,
  type DunningStep,
  type SubscribeRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { isRetryableConflict, refusingLostConflict } from '@/common/database/transaction';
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
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import {
  addDays,
  changeAppliesFrom,
  nextMonthInvoicedBy,
  onOffer,
  utcDateOf,
  type UtcDate,
} from '../../domain/subscription-rules';
import { FeeTables } from '../../infrastructure/fee-tables';
import type {
  OrganizationSubscriptionEntity,
  SubscriptionInvoiceEntity,
} from '../../infrastructure/subscription.entities';
import { FeeCollectionPauses } from '../fee-collection-pauses';
import { databaseRefusal } from '../fee-support';
import { OrganizationEntitlements, type HeldEntitlements } from './entitlements';
import { coverOf, coveredUntil, dunningClockReaches } from './subscription-cover';
import {
  invoiceIdsForMonth,
  lockOpenSubscription,
  SubscriptionLifecycle,
} from './subscription-lifecycle';
import { SubscriptionCatalogue, type PlanVersionRecord } from './subscription-plans.use-cases';
import {
  SUBSCRIPTION_ATTEMPTS,
  ensureSubscriptionBillingEnabled,
  immediateUpgradeAvailable,
  lockUpgradeFlag,
  subscriptionsOf,
} from './subscription-support';

/** Staff who see any organization's subscription: finance for the money, support for a complaint. */
export const SUBSCRIPTION_STAFF: readonly PlatformRole[] = [
  PlatformRole.Administrator,
  PlatformRole.FinanceOperator,
  PlatformRole.SupportAgent,
];

/** The unpaid month of a subscription, and how far its dunning sequence has gone. */
export interface DunningRecord {
  readonly invoiceId: string | null;
  readonly startedOn: UtcDate;
  readonly stepsTaken: readonly DunningStep[];
  /** The day the sequence completes on its clock, which stops while fee collection is off. */
  readonly lapsesOn: UtcDate;
  /** Fee collection is off now: the clock is stopped. */
  readonly paused: boolean;
}

/** A subscription as its organization sees it, at one instant. */
export interface SubscriptionRecord {
  readonly subscription: OrganizationSubscriptionEntity;
  readonly standing: SubscriptionStanding;
  readonly plan: PlanVersionRecord;
  readonly nextPlan: PlanVersionRecord | null;
  /** The first month `nextPlan` applies to: the next month invoiced, unless a downgrade waits for an upgrade to be carried. */
  readonly nextPlanFrom: UtcDate | null;
  readonly coveredUntil: UtcDate | null;
  readonly dunning: DunningRecord | null;
  readonly openInvoiceId: string | null;
  readonly entitlements: HeldEntitlements;
  /**
   * Whether an upgrade asked for now is in force at once. False while the
   * organization has an immediate upgrade no invoice at its price has carried
   * yet, on this subscription or an earlier one: its next upgrade then waits
   * for its invoice (ADR-0010, 2026-12-16).
   */
  readonly immediateUpgradeAvailable: boolean;
}

export interface SubscribeResult {
  readonly record: SubscriptionRecord;
  /** True when the `Idempotency-Key` had subscribed already: nothing new was written. */
  readonly replayed: boolean;
}

/** Locks the organization for a change to its subscription, as an administrator in person. */
async function lockForSubscription(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  organizationId: string,
): Promise<{ readonly actor: UserSubject; readonly status: OrganizationStatus }> {
  const organization = await lockOrganization(
    manager,
    OrganizationScope.ofSubject(subject).narrowTo(organizationId),
    organizationId,
  );
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, Action.SubscriptionManage, {
    type: 'organization',
    id: organizationId,
  });
  if (!organization) {
    throw notFound('Organization');
  }
  return { actor, status: organization.status };
}

/** Assembles what a subscription view shows. Reads only. */
@Injectable()
export class SubscriptionReader {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly catalogue: SubscriptionCatalogue,
    private readonly entitlements: OrganizationEntitlements,
    private readonly lifecycle: SubscriptionLifecycle,
    private readonly pauses: FeeCollectionPauses,
  ) {}

  async record(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    at: Date = this.clock.now(),
  ): Promise<SubscriptionRecord> {
    const versions = await this.catalogue.versions(manager, [
      subscription.planVersionId,
      ...(subscription.scheduledPlanVersionId === null
        ? []
        : [subscription.scheduledPlanVersionId]),
    ]);
    const held = await this.entitlements.of(manager, subscription.organizationId, at);
    const covered = await coveredUntil(manager, subscription.id);
    const open = await this.lifecycle.openInvoiceOf(manager, subscription);
    return {
      subscription,
      standing: standingOf(subscription, held),
      plan: versions.get(subscription.planVersionId)!,
      nextPlan:
        subscription.scheduledPlanVersionId === null
          ? null
          : versions.get(subscription.scheduledPlanVersionId)!,
      nextPlanFrom:
        subscription.scheduledPlanVersionId === null
          ? null
          : (subscription.scheduledFrom ?? covered ?? utcDateOf(subscription.startedAt)),
      coveredUntil: covered,
      dunning: await this.dunningOf(manager, subscription, open, at),
      openInvoiceId: open?.id ?? null,
      entitlements: held,
      immediateUpgradeAvailable: await immediateUpgradeAvailable(
        manager,
        subscription.organizationId,
      ),
    };
  }

  private async dunningOf(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    open: SubscriptionInvoiceEntity | null,
    at: Date,
  ): Promise<DunningRecord | null> {
    const renewing =
      subscription.state === SubscriptionState.Pending ||
      (subscription.state === SubscriptionState.Live && !subscription.cancelAtPeriodEnd);
    if (!renewing) return null;
    let startedOn = open?.periodStart ?? utcDateOf(subscription.startedAt);
    if (subscription.state === SubscriptionState.Live) {
      const cover = await coverOf(manager, subscription.id, at);
      // A cover a chargeback cut short has no sequence: it ended with its month.
      if (cover.graceDays === 0) return null;
      startedOn = open?.periodStart ?? cover.coveredUntil;
    }
    if (startedOn > utcDateOf(at)) return null;
    // The month's steps, under its open invoice or one that invoice replaced.
    const steps =
      open === null
        ? []
        : await manager.query<Array<{ step: DunningStep }>>(
            `SELECT step FROM subscription_dunning_notices
              WHERE invoice_id = ANY($1::uuid[])
              ORDER BY due_on, step`,
            [await invoiceIdsForMonth(manager, subscription, open.periodStart)],
          );
    const lapses = await dunningClockReaches(manager, startedOn, SUBSCRIPTION_DUNNING_DAYS, at);
    return {
      invoiceId: open?.id ?? null,
      startedOn,
      stepsTaken: steps.map((row) => row.step),
      lapsesOn: utcDateOf(lapses),
      paused: await this.pauses.pausedAt(manager, at),
    };
  }
}

/** Where a subscription stands at the read's instant. */
function standingOf(
  subscription: OrganizationSubscriptionEntity,
  held: HeldEntitlements,
): SubscriptionStanding {
  if (subscription.state === SubscriptionState.Pending) return SubscriptionStanding.Pending;
  if (subscription.state !== SubscriptionState.Live) return SubscriptionStanding.None;
  return held.subscriptionId === subscription.id ? held.standing : SubscriptionStanding.None;
}

/**
 * `POST /organizations/{organizationId}/subscription` (ADS-020, ADS-023,
 * ADS-025, ADS-026). An administrator, in person, under an
 * `Idempotency-Key`; the same key returns the same subscription.
 *
 * The version must be on offer now, in the billing currency, and the
 * request must accept its terms, which `GET /subscription-plans` shows
 * before purchase. With a trial the organization has not had on this plan,
 * the subscription is live at once with the trial as its first period, and
 * its first invoice comes seven days before the trial ends. Otherwise it is
 * `pending`, with its first month invoiced from today, and grants nothing
 * until that is paid.
 *
 * Refused `SUBSCRIPTION_BILLING_OFF` while fee collection is off,
 * `SUBSCRIPTION_EXISTS` while the organization has a subscription pending
 * or live (`organization_subscriptions_one_live` holds that under any
 * race), `SUBSCRIPTION_PLAN_NOT_OFFERED` for a version not on offer, and
 * `ORGANIZATION_STATE_INVALID` unless the organization is active.
 *
 * Nothing here reads or writes a listing: a subscription never changes
 * what is published (ADS-022, CR-001).
 */
@Injectable()
export class SubscribeUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly catalogue: SubscriptionCatalogue,
    private readonly lifecycle: SubscriptionLifecycle,
    private readonly reader: SubscriptionReader,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    request: SubscribeRequest,
    subscribeKey: string,
  ): Promise<SubscribeResult> {
    this.authorization.ensure(subject, Action.SubscriptionManage, {
      type: 'organization',
      id: organizationId,
    });
    ensureSubscriptionBillingEnabled(this.config);
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', (manager) =>
          this.subscribe(manager, subject, organizationId, request, subscribeKey),
        );
      } catch (error) {
        const refusal = databaseRefusal(error);
        // Another request subscribed the organization, under this key or
        // another, or used this plan's trial: look again, and meet it.
        const raced =
          refusal === 'organization_subscriptions_subscribe_once' ||
          refusal === 'organization_subscriptions_one_live' ||
          refusal === 'organization_subscriptions_one_trial_per_plan';
        if (!(raced || isRetryableConflict(error)) || attempt === SUBSCRIPTION_ATTEMPTS) {
          throw refusingLostConflict(error);
        }
      }
    }
  }

  private async subscribe(
    manager: EntityManager,
    subject: UserSubject,
    organizationId: string,
    request: SubscribeRequest,
    subscribeKey: string,
  ): Promise<SubscribeResult> {
    const { actor, status } = await lockForSubscription(
      manager,
      this.authorization,
      subject,
      organizationId,
    );
    const scope = subscriptionsOf(organizationId);
    const earlier = await FeeTables.subscriptions.findOne(manager, scope, { subscribeKey });
    if (earlier) {
      return { record: await this.reader.record(manager, earlier), replayed: true };
    }
    if (status !== OrganizationStatus.Active) {
      throw new AppError(
        ErrorCode.ORGANIZATION_STATE_INVALID,
        'Only an active organization can subscribe.',
      );
    }
    const now = this.clock.now();
    const open = await lockOpenSubscription(manager, organizationId);
    if (open) {
      const settled = await this.lifecycle.settle(manager, open, now);
      if (settled.state === SubscriptionState.Pending || settled.state === SubscriptionState.Live) {
        throw new AppError(
          ErrorCode.SUBSCRIPTION_EXISTS,
          'The organization already has a subscription. Change its plan with PATCH instead.',
        );
      }
    }
    const chosen = await this.catalogue.version(manager, request.planVersionId);
    if (
      !chosen ||
      !onOffer(chosen.version, now) ||
      chosen.version.currency !== this.config.fees.currency
    ) {
      throw new AppError(
        ErrorCode.SUBSCRIPTION_PLAN_NOT_OFFERED,
        'That plan version is not on offer now. GET /subscription-plans lists those that are.',
      );
    }
    const trialUsed = await FeeTables.subscriptions.findOne(manager, scope, {
      trialPlanId: chosen.plan.id,
    });
    const trial = chosen.version.trialDays > 0 && trialUsed === null;
    const subscription: OrganizationSubscriptionEntity = {
      id: randomUUID(),
      organizationId,
      planVersionId: chosen.version.id,
      scheduledPlanVersionId: null,
      scheduledFrom: null,
      state: trial ? SubscriptionState.Live : SubscriptionState.Pending,
      trialPlanId: trial ? chosen.plan.id : null,
      cancelAtPeriodEnd: false,
      cancelRequestedAt: null,
      termsAcceptedAt: now,
      subscribeKey,
      startedBy: actor.userId,
      startedAt: now,
      endedAt: null,
      endReason: null,
      version: 1,
    };
    await FeeTables.subscriptions.insert(manager, scope, subscription);
    if (trial) {
      const today = utcDateOf(now);
      await manager.query(
        `INSERT INTO subscription_periods
           (id, subscription_id, invoice_id, plan_version_id, kind, period, granted_at)
         VALUES ($1, $2, NULL, $3, 'trial', daterange($4::date, $5::date, '[)'), $6)`,
        [
          randomUUID(),
          subscription.id,
          chosen.version.id,
          today,
          addDays(today, chosen.version.trialDays),
          now,
        ],
      );
    }
    await this.audit.record(
      {
        action: AuditAction.SubscriptionStarted,
        actorType: 'user',
        actorId: actor.userId,
        organizationId,
        targetType: 'subscription',
        targetId: subscription.id,
        metadata: {
          planId: chosen.plan.id,
          planVersionId: chosen.version.id,
          trialDays: trial ? chosen.version.trialDays : 0,
          termsAccepted: request.acceptTerms,
        },
      },
      manager,
    );
    if (trial) {
      const covered = addDays(utcDateOf(now), chosen.version.trialDays);
      if (nextMonthInvoicedBy(covered, utcDateOf(now))) {
        await this.lifecycle.issueNext(manager, subscription, actor.userId, now);
      }
    } else {
      await this.lifecycle.issueNext(manager, subscription, actor.userId, now);
    }
    return { record: await this.reader.record(manager, subscription, now), replayed: false };
  }
}

/**
 * `PATCH /organizations/{organizationId}/subscription` (ADS-021, ADS-022,
 * ADS-025). An administrator, in person. One change at a time.
 *
 * - Cancel: a pending subscription ends at once, its invoice void; a live
 *   one ends when its cover does, with no refund and no dunning, and an
 *   unpaid invoice for a month not yet covered is voided.
 * - Undo a cancellation, while the cover lasts.
 * - Upgrade, to a version dearer per month: in force at once, and priced
 *   from the next invoice (`upgrade`), unless the organization already has
 *   an immediate upgrade no invoice at its price has carried. Then it waits
 *   for its invoice: it is a change from the next month, the next invoice is
 *   at its price, and it is in force with the month that invoice pays for,
 *   never before the invoice is paid (ADR-0010, 2026-12-16). One flag,
 *   checked once, here; cancelling and subscribing again does not reset it.
 * - Change the plan otherwise, the same price or cheaper, from the next
 *   month: nothing is prorated and nothing is refused for what the
 *   organization already has (ADS-022). A capability the new version lacks
 *   is switched off when that month begins, and every refusal it then causes
 *   says how to restore it. An unpaid invoice for that month is replaced by
 *   one for the new version.
 * - After an upgrade no invoice has charged yet, a cheaper version waits one
 *   month more: the next invoice is at the upgraded price, and the change
 *   applies from the one after (ADR-0010, later still on 2026-12-15). An
 *   upgrade is carried by one invoice at its price before a downgrade takes
 *   effect.
 *
 * Nothing here reads or writes a listing (ADS-022, CR-001).
 */
@Injectable()
export class ChangeSubscriptionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly catalogue: SubscriptionCatalogue,
    private readonly lifecycle: SubscriptionLifecycle,
    private readonly reader: SubscriptionReader,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    change: ChangeSubscriptionRequest,
  ): Promise<SubscriptionRecord> {
    this.authorization.ensure(subject, Action.SubscriptionManage, {
      type: 'organization',
      id: organizationId,
    });
    const named =
      (change.cancelAtPeriodEnd === undefined ? 0 : 1) +
      (change.nextPlanVersionId === undefined ? 0 : 1);
    if (named !== 1) {
      throw validationFailed([
        {
          field: 'cancelAtPeriodEnd',
          rule: 'oneOf',
          message: 'name exactly one change: cancelAtPeriodEnd or nextPlanVersionId',
        },
      ]);
    }
    if (change.nextPlanVersionId !== undefined && change.nextPlanVersionId !== null) {
      ensureSubscriptionBillingEnabled(this.config);
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.dataSource.transaction('READ COMMITTED', (manager) =>
          this.change(manager, subject, organizationId, change),
        );
      } catch (error) {
        const refusal = databaseRefusal(error);
        const raced =
          refusal === 'subscription_invoices_settled_once' ||
          refusal === 'subscription_invoices_one_open' ||
          refusal === 'subscription_invoices_one_per_period' ||
          refusal === 'subscription_immediate_upgrades_one_uncarried';
        if (!(raced || isRetryableConflict(error)) || attempt === SUBSCRIPTION_ATTEMPTS) {
          throw refusingLostConflict(error);
        }
      }
    }
  }

  private async change(
    manager: EntityManager,
    subject: UserSubject,
    organizationId: string,
    change: ChangeSubscriptionRequest,
  ): Promise<SubscriptionRecord> {
    const { actor } = await lockForSubscription(
      manager,
      this.authorization,
      subject,
      organizationId,
    );
    const now = this.clock.now();
    const locked = await lockOpenSubscription(manager, organizationId);
    if (!locked) throw notFound('Subscription');
    const subscription = await this.lifecycle.settle(manager, locked, now);
    if (
      subscription.state !== SubscriptionState.Pending &&
      subscription.state !== SubscriptionState.Live
    ) {
      throw new AppError(
        ErrorCode.SUBSCRIPTION_STATE_INVALID,
        `The subscription has ${subscription.state === SubscriptionState.Lapsed ? 'lapsed' : 'ended'}. Subscribe again with POST.`,
      );
    }
    const changed =
      change.cancelAtPeriodEnd === undefined
        ? await this.changePlan(manager, subscription, change.nextPlanVersionId ?? null, actor, now)
        : await this.cancel(manager, subscription, change.cancelAtPeriodEnd, actor, now);
    return this.reader.record(manager, changed, now);
  }

  private async cancel(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    cancel: boolean,
    actor: UserSubject,
    now: Date,
  ): Promise<OrganizationSubscriptionEntity> {
    if (cancel === subscription.cancelAtPeriodEnd) return subscription;
    if (cancel && subscription.state === SubscriptionState.Pending) {
      await this.lifecycle.voidOpen(
        manager,
        subscription,
        SubscriptionInvoiceVoidReason.Cancelled,
        actor.userId,
        now,
      );
      return this.lifecycle.close(
        manager,
        subscription,
        SubscriptionState.Ended,
        SubscriptionEndReason.Cancelled,
        now,
        actor.userId,
      );
    }
    const covered = await coveredUntil(manager, subscription.id);
    const today = utcDateOf(now);
    if (!cancel && (covered === null || covered <= today)) {
      throw new AppError(
        ErrorCode.SUBSCRIPTION_STATE_INVALID,
        'The subscription’s cover has ended, so the cancellation stands. Subscribe again with POST.',
      );
    }
    if (cancel) {
      await this.lifecycle.voidOpen(
        manager,
        subscription,
        SubscriptionInvoiceVoidReason.Cancelled,
        actor.userId,
        now,
      );
    }
    const written = await this.lifecycle.write(manager, subscription, {
      cancelAtPeriodEnd: cancel,
      cancelRequestedAt: cancel ? now : null,
    });
    await this.recordChange(manager, written, actor, {
      cancelAtPeriodEnd: cancel,
      coveredUntil: covered,
    });
    if (!cancel && covered !== null && nextMonthInvoicedBy(covered, today)) {
      await this.lifecycle.issueNext(manager, written, actor.userId, now);
    }
    return written;
  }

  private async changePlan(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    nextPlanVersionId: string | null,
    actor: UserSubject,
    now: Date,
  ): Promise<OrganizationSubscriptionEntity> {
    if (subscription.state === SubscriptionState.Pending) {
      throw new AppError(
        ErrorCode.SUBSCRIPTION_STATE_INVALID,
        'A subscription not yet paid for has no next month to change. Cancel it and subscribe to the other plan.',
      );
    }
    if (subscription.cancelAtPeriodEnd) {
      throw new AppError(
        ErrorCode.SUBSCRIPTION_STATE_INVALID,
        'The subscription ends with its cover. Undo the cancellation before changing its plan.',
      );
    }
    let target: PlanVersionRecord | null = null;
    let upgradeWaitsForInvoice = false;
    if (nextPlanVersionId !== null) {
      target = await this.catalogue.version(manager, nextPlanVersionId);
      if (
        !target ||
        !onOffer(target.version, now) ||
        target.version.currency !== this.config.fees.currency
      ) {
        throw new AppError(
          ErrorCode.SUBSCRIPTION_PLAN_NOT_OFFERED,
          'That plan version is not on offer now. GET /subscription-plans lists those that are.',
        );
      }
      if (await this.isUpgrade(manager, subscription, target)) {
        // The flag, checked once: an organization holding an immediate
        // upgrade no invoice at its price has carried gets its next upgrade
        // when that upgrade's invoice is paid, as a change from the next
        // month (ADR-0010, 2026-12-16). Read under the flag's lock, which a
        // chargeback giving the flag back takes too (2026-12-18).
        await lockUpgradeFlag(manager, subscription.organizationId);
        if (await immediateUpgradeAvailable(manager, subscription.organizationId)) {
          return this.upgrade(manager, subscription, target, actor, now);
        }
        upgradeWaitsForInvoice = true;
      }
    }
    const scheduled = nextPlanVersionId === subscription.planVersionId ? null : nextPlanVersionId;
    if (scheduled === subscription.scheduledPlanVersionId) return subscription;
    const scheduledFrom =
      scheduled === null || target === null
        ? null
        : await this.appliesFrom(manager, subscription, target);
    const written = await this.lifecycle.write(manager, subscription, {
      scheduledPlanVersionId: scheduled,
      scheduledFrom,
    });
    await this.recordChange(manager, written, actor, {
      fromPlanVersionId: subscription.planVersionId,
      scheduledPlanVersionId: scheduled,
      scheduledFrom,
      ...(upgradeWaitsForInvoice ? { upgradeWaitsForInvoice: true } : {}),
    });
    // An unpaid invoice is for the next month not covered. It is replaced by
    // one at the version that month is now invoiced at, when the change moves
    // it. A downgrade waiting for an upgrade to be carried leaves it: it is
    // the invoice that carries the upgrade.
    const open = await this.lifecycle.openInvoiceOf(manager, written);
    if (
      open &&
      (await this.lifecycle.versionFor(manager, written, open.periodStart)).id !==
        open.planVersionId
    ) {
      await this.lifecycle.voidOpen(
        manager,
        written,
        SubscriptionInvoiceVoidReason.Replaced,
        actor.userId,
        now,
      );
      await this.lifecycle.issueNext(manager, written, actor.userId, now);
    }
    return written;
  }

  /**
   * The first month a change to `target` applies to, when that is not the
   * next month invoiced: after an upgrade no invoice has charged yet, a
   * cheaper version waits until the month after the next invoice, which is
   * the first at the upgraded price (ADR-0010; `changeAppliesFrom`).
   */
  private async appliesFrom(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    target: PlanVersionRecord,
  ): Promise<UtcDate | null> {
    const standing = await this.catalogue.version(manager, subscription.planVersionId);
    if (!standing) {
      throw new Error('A subscription names a plan version that does not exist.');
    }
    const [granted] = await manager.query<Array<{ price_minor: string; currency: string }>>(
      `SELECT v.price_minor::text AS price_minor, v.currency
         FROM subscription_periods p
         JOIN subscription_plan_versions v ON v.id = p.plan_version_id
        WHERE p.subscription_id = $1
        ORDER BY lower(p.period) DESC, p.granted_at DESC
        LIMIT 1`,
      [subscription.id],
    );
    return changeAppliesFrom({
      nextMonth: await this.lifecycle.nextMonthOf(manager, subscription),
      standing: standing.version,
      granted: granted ? { priceMinor: granted.price_minor, currency: granted.currency } : null,
      target: target.version,
    });
  }

  /** A version dearer per month than the subscription's, in the same currency. */
  private async isUpgrade(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    target: PlanVersionRecord,
  ): Promise<boolean> {
    if (target.version.id === subscription.planVersionId) return false;
    const current = await this.catalogue.version(manager, subscription.planVersionId);
    return (
      current !== null &&
      current.version.currency === target.version.currency &&
      BigInt(target.version.priceMinor) > BigInt(current.version.priceMinor)
    );
  }

  /**
   * An upgrade grants the new version at once, and its price applies from the
   * next invoice (ADS-021, ADS-023, ADS-025; ADR-0010, as the product owner
   * revised it later on 2026-12-15). No fresh month starts, and nothing is
   * prorated, refunded or forfeited: the month already paid for runs out on
   * the better plan.
   *   - Every period that still covers a date from today on, and runs on a
   *     cheaper version, is raised to the new one from this instant: the
   *     month in force, a month paid in advance and a trial alike. Each raise
   *     is a row beside the period (`subscription_period_upgrades`); no
   *     period is edited, shortened or ended, so the cover's end, and the
   *     month the next invoice is for, do not move.
   *   - An unpaid invoice is replaced by one at the new price, as a plan
   *     change replaces it. Otherwise the next invoice is issued when it falls
   *     due, at the new price.
   *
   * In the dunning sequence of an unpaid month, nothing covers today, so no
   * period is raised: the new version is in force as the subscription's own,
   * that month's invoice is repriced, and its sequence runs on from where it
   * started. An upgrade never resets the clock.
   *
   * Someone may upgrade, use the difference until the next invoice, and then
   * cancel before paying it. The product owner accepted that window, one
   * partial month of the difference, once per organization: each upgrade
   * taken here is recorded (`subscription_immediate_upgrades`), and until an
   * invoice of the organization at its price is paid, its next upgrade waits
   * for its invoice (`changePlan`; ADR-0010, 2026-12-16), on this
   * subscription or any later one. Changing back is not that window: a
   * cheaper version then waits until one invoice has charged the upgraded
   * price (`appliesFrom`; ADR-0010, later still on 2026-12-15), so an upgrade
   * always costs at least one month at the dearer rate.
   *
   * Refused while a chargeback has left the subscription uncovered until a
   * month already paid for begins: nothing is in force to raise, so the new
   * version could not be granted at once.
   */
  private async upgrade(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    target: PlanVersionRecord,
    actor: UserSubject,
    now: Date,
  ): Promise<OrganizationSubscriptionEntity> {
    const today = utcDateOf(now);
    const cover = await coverOf(manager, subscription.id, now);
    if (cover.coveredBy === null && today < cover.coveredUntil) {
      throw new AppError(
        ErrorCode.SUBSCRIPTION_STATE_INVALID,
        'A chargeback ended the subscription’s current month, and the next month paid for has not begun. Upgrade once it begins.',
      );
    }
    // A period already on a version at least as dear keeps it: an upgrade
    // never lowers one, as after a month paid in advance at a cheaper plan.
    const raised = await manager.query<Array<{ period_id: string }>>(
      `SELECT l.period_id FROM pmtp_subscription_live_periods($1) l
        WHERE NOT isempty(l.live) AND upper(l.live) > $2::date
          AND NOT EXISTS (
            SELECT 1 FROM subscription_plan_versions v
             WHERE (v.id = l.plan_version_id
                    OR v.id IN (SELECT u.upgraded_to FROM subscription_period_upgrades u
                                 WHERE u.period_id = l.period_id))
               AND v.price_minor >= $3)
        ORDER BY lower(l.live)`,
      [subscription.id, today, target.version.priceMinor],
    );
    for (const { period_id: periodId } of raised) {
      await manager.query(
        `INSERT INTO subscription_period_upgrades
           (id, period_id, subscription_id, upgraded_to, effective_at, recorded_by, recorded_at)
         VALUES ($1, $2, $3, $4, $5, $6, $5)`,
        [randomUUID(), periodId, subscription.id, target.version.id, now, actor.userId],
      );
    }
    // The organization's one immediate upgrade until an invoice at its price
    // carries it. `organization_subscriptions_upgrade_recorded` refuses, at
    // commit, a subscription standing at an uncarried upgrade without it.
    const taken = randomUUID();
    await FeeTables.immediateUpgrades.insert(
      manager,
      subscriptionsOf(subscription.organizationId),
      {
        id: taken,
        organizationId: subscription.organizationId,
        subscriptionId: subscription.id,
        upgradedTo: target.version.id,
        takenAt: now,
        takenBy: actor.userId,
        carriedByInvoiceId: null,
        carriedAt: null,
        reinstatesId: null,
        reinstatedByChargebackId: null,
        reinstatedAt: null,
      },
    );
    const written = await this.lifecycle.write(manager, subscription, {
      planVersionId: target.version.id,
      scheduledPlanVersionId: null,
      scheduledFrom: null,
    });
    await this.recordChange(manager, written, actor, {
      upgrade: true,
      fromPlanVersionId: subscription.planVersionId,
      toPlanVersionId: target.version.id,
      effectiveAt: now.toISOString(),
      periodsRaised: raised.map((row) => row.period_id),
      immediateUpgradeId: taken,
    });
    // The new price applies from the next invoice: an unpaid one is for the
    // next month not covered, and is replaced by one at the new version.
    const replaced = await this.lifecycle.voidOpen(
      manager,
      written,
      SubscriptionInvoiceVoidReason.Replaced,
      actor.userId,
      now,
    );
    if (replaced) {
      await this.lifecycle.issueNext(manager, written, actor.userId, now);
    }
    return written;
  }

  private recordChange(
    manager: EntityManager,
    subscription: OrganizationSubscriptionEntity,
    actor: UserSubject,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        action: AuditAction.SubscriptionChanged,
        actorType: 'user',
        actorId: actor.userId,
        organizationId: subscription.organizationId,
        targetType: 'subscription',
        targetId: subscription.id,
        metadata,
      },
      manager,
    );
  }
}

/**
 * `GET /organizations/{organizationId}/subscription`. Members, and
 * platform administrators, finance and support. The open subscription, or
 * the latest; `404` when there never was one. `standing` and the
 * entitlements are read from the clock at this request; `state` is the
 * record, which the billing job brings up to date within a tick.
 */
@Injectable()
export class GetSubscriptionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly reader: SubscriptionReader,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<SubscriptionRecord> {
    this.authorization.ensure(subject, Action.SubscriptionRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const [latest] = await FeeTables.subscriptions.find(
      manager,
      scopeOf(subject, SUBSCRIPTION_STAFF).narrowTo(organizationId),
      { order: { startedAt: 'DESC', id: 'DESC' }, take: 1 },
    );
    if (!latest) throw notFound('Subscription');
    return this.reader.record(manager, latest);
  }
}

/**
 * `GET /organizations/{organizationId}/entitlements` (ADS-020, ADS-021).
 * What the organization holds now, read from the database at this request:
 * a lapse, a cancellation's end or a downgrade shows here at once.
 */
@Injectable()
export class GetEntitlementsUseCase {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  execute(subject: UserSubject, organizationId: string): Promise<HeldEntitlements> {
    this.authorization.ensure(subject, Action.SubscriptionRead, {
      type: 'organization',
      id: organizationId,
    });
    return this.entitlements.of(null, organizationId);
  }
}

/** `GET /organizations/{organizationId}/subscription-invoices`. Newest first. */
@Injectable()
export class ListSubscriptionInvoicesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<SubscriptionInvoiceEntity>> {
    this.authorization.ensure(subject, Action.SubscriptionRead, {
      type: 'organization',
      id: organizationId,
    });
    const rows = await keysetPage(
      FeeTables.subscriptionInvoices.createQueryBuilder(
        this.dataSource.manager,
        scopeOf(subject, SUBSCRIPTION_STAFF).narrowTo(organizationId),
        'invoice',
      ),
      'invoice',
      'issuedAt',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.issuedAt, id: row.id }),
      (row) => row,
    );
  }
}

/** `GET /subscription-invoices/{invoiceId}`. Its organization's members and subscription staff. */
@Injectable()
export class GetSubscriptionInvoiceUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, invoiceId: string): Promise<SubscriptionInvoiceEntity> {
    const manager = this.dataSource.manager;
    // Found first, then judged by its organization; nothing is returned unless allowed.
    const invoice = await FeeTables.subscriptionInvoices.findOne(
      manager,
      OrganizationScope.forSystem('subscription-billing'),
      { id: invoiceId },
    );
    if (!invoice) throw notFound('Subscription invoice');
    const actor = await withCurrentMemberships(manager, subject);
    this.authorization.ensure(actor, Action.SubscriptionRead, {
      type: 'organization',
      id: invoice.organizationId,
    });
    return invoice;
  }
}
