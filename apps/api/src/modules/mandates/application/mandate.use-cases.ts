import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  CommissionBasis,
  ErrorCode,
  MandateStatus,
  OrganizationStatus,
  PlatformRole,
  type CommissionTerms,
  type CursorPage,
  type CursorPageQuery,
  type ListingIntent,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  holdsEffectiveRole,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { PropertyDirectory } from '@/modules/properties/public';
import { commissionProblems, conflictsOf, type Coverage } from '../domain/mandates';
import type {
  MandateCoverageEntity,
  MandateEntity,
  MandateVersionEntity,
} from '../infrastructure/mandate.entities';
import { MandateTables } from '../infrastructure/mandate-tables';
import { MANDATE_AGGREGATE, MandateEvent, type MandateEndedPayload } from './mandate-events';

const READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** A mandate, its current terms and what it covers. */
export interface MandateRecord {
  readonly mandate: MandateEntity;
  readonly current: MandateVersionEntity;
  readonly coverages: readonly MandateCoverageEntity[];
}

export function mandateScope(subject: UserSubject): OrganizationScope {
  return holdsEffectiveRole(subject, READERS)
    ? OrganizationScope.platformWide(subject, READERS)
    : OrganizationScope.ofSubject(subject);
}

function resourceOf(mandate: MandateEntity) {
  return {
    type: 'mandate' as const,
    grantingOrganizationId: mandate.grantingOrganizationId,
    receivingOrganizationId: mandate.receivingOrganizationId,
  };
}

export function periodOf(startsAt: Date, endsAt: Date): string {
  return `[${startsAt.toISOString()},${endsAt.toISOString()})`;
}

function commissionColumns(commission: CommissionTerms) {
  return commission.basis === CommissionBasis.Percentage
    ? {
        commissionBasis: CommissionBasis.Percentage,
        commissionRateBasisPoints: commission.rateBasisPoints!,
        commissionAmountMinor: null,
        commissionCurrency: null,
      }
    : {
        commissionBasis: CommissionBasis.FixedAmount,
        commissionRateBasisPoints: null,
        commissionAmountMinor: String(commission.amount!.amountMinor),
        commissionCurrency: commission.amount!.currency,
      };
}

function exclusiveConflict(
  conflicting: readonly { propertyId: string; intent: string }[],
): AppError {
  return new AppError(
    ErrorCode.EXCLUSIVE_MANDATE_CONFLICT,
    'Another live mandate covers that property and intent for an overlapping period, and one of them is exclusive.',
    {
      details: conflicting.map((coverage) => ({
        field: 'propertyIds',
        rule: 'exclusiveMandate',
        message: `${coverage.propertyId} (${coverage.intent}) is already under a conflicting mandate`,
      })),
    },
  );
}

function isExclusionViolation(error: unknown): boolean {
  const driver = (error as { driverError?: { code?: string; constraint?: string } }).driverError;
  return driver?.code === '23P01' && driver.constraint === 'mandate_coverages_exclusive_excl';
}

/** Loads a mandate with its current version and coverage, inside `scope`. */
export async function loadMandate(
  manager: EntityManager,
  scope: OrganizationScope,
  mandateId: string,
  lock = false,
): Promise<MandateRecord | null> {
  const mandate = await MandateTables.mandates.findOne(
    manager,
    scope,
    { id: mandateId },
    lock ? { lock: 'pessimistic_write' } : {},
  );
  if (!mandate) {
    return null;
  }
  const current = await MandateTables.versions.findOne(manager, scope, {
    mandateId,
    version: mandate.currentVersion,
  });
  const coverages = await MandateTables.coverages.find(manager, scope, {
    where: { mandateId },
    order: { id: 'ASC' },
    take: 200,
  });
  return current ? { mandate, current, coverages } : null;
}

export interface GrantMandateInput {
  readonly grantingOrganizationId: string;
  readonly receivingOrganizationId: string;
  readonly propertyIds: readonly string[];
  readonly intents: readonly ListingIntent[];
  readonly isExclusive: boolean;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly commission: CommissionTerms;
}

/**
 * `POST /mandates`. ORG-016, ORG-020, ORG-022. The owner offers a mandate
 * over properties it owns; it confers nothing until accepted. A conflict
 * with an exclusive mandate is refused and named, and the database refuses it
 * too, so two offers racing cannot both stand.
 */
@Injectable()
export class GrantMandateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly organizations: OrganizationQueries,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(subject: UserSubject, input: GrantMandateInput): Promise<MandateRecord> {
    this.authorization.ensure(subject, Action.MandateGrant, {
      type: 'organization',
      id: input.grantingOrganizationId,
    });
    const now = this.clock.now();
    this.validate(input, now);
    const propertyIds = [...new Set(input.propertyIds)];
    const intents = [...new Set(input.intents)];

    return this.dataSource.transaction(async (manager) => {
      const granting = await this.organizations.standingOf(manager, input.grantingOrganizationId);
      const receiving = await this.organizations.standingOf(manager, input.receivingOrganizationId);
      if (!receiving) {
        throw notFound('Receiving organization');
      }
      for (const standing of [granting, receiving]) {
        if (
          standing?.status === OrganizationStatus.Closed ||
          standing?.status === OrganizationStatus.Suspended
        ) {
          throw new AppError(
            ErrorCode.ORGANIZATION_INACTIVE,
            'Both parties to a mandate must be in good standing.',
          );
        }
      }
      const owners = await this.properties.ownersOf(manager, propertyIds);
      const notOwned = propertyIds.filter((id) => owners.get(id) !== input.grantingOrganizationId);
      if (notOwned.length > 0) {
        throw validationFailed(
          notOwned.map((id) => ({
            field: 'propertyIds',
            rule: 'ownedByGrantor',
            message: `${id} is not a property the granting organization owns`,
          })),
        );
      }

      const id = randomUUID();
      const proposed: Coverage[] = propertyIds.flatMap((propertyId) =>
        intents.map((intent) => ({
          mandateId: id,
          propertyId,
          intent,
          isExclusive: input.isExclusive,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          isLive: true,
        })),
      );
      // The owner's own mandates over its own properties: within its scope,
      // read under the properties' locks so offers for one property queue.
      const scope = OrganizationScope.forSystem('event-reaction', [input.grantingOrganizationId]);
      await this.properties.lockForAuthorityChange(
        manager,
        input.grantingOrganizationId,
        propertyIds,
      );
      const existing = await this.liveCoverages(manager, scope, propertyIds);
      const conflicts = conflictsOf(proposed, existing);
      if (conflicts.length > 0) {
        throw exclusiveConflict(conflicts);
      }

      try {
        const mandate = await MandateTables.mandates.insert(manager, scope, {
          id,
          grantingOrganizationId: input.grantingOrganizationId,
          receivingOrganizationId: input.receivingOrganizationId,
          isExclusive: input.isExclusive,
          status: MandateStatus.Draft,
          grantedBy: subject.userId,
          grantedAt: now,
          acceptedBy: null,
          acceptedAt: null,
          revokedBy: null,
          revokedAt: null,
          revocationReason: null,
          expiredAt: null,
          currentVersion: 1,
          updatedAt: now,
        });
        const current = await MandateTables.versions.insert(manager, scope, {
          id: randomUUID(),
          mandateId: id,
          grantingOrganizationId: input.grantingOrganizationId,
          receivingOrganizationId: input.receivingOrganizationId,
          version: 1,
          startsAt: input.startsAt,
          endsAt: input.endsAt,
          ...commissionColumns(input.commission),
          effectiveFrom: now,
          createdBy: subject.userId,
          createdAt: now,
        });
        const coverages: MandateCoverageEntity[] = [];
        for (const coverage of proposed) {
          coverages.push(
            await MandateTables.coverages.insert(manager, scope, {
              mandateId: id,
              grantingOrganizationId: input.grantingOrganizationId,
              receivingOrganizationId: input.receivingOrganizationId,
              propertyId: coverage.propertyId,
              intent: coverage.intent,
              isExclusive: input.isExclusive,
              period: periodOf(input.startsAt, input.endsAt),
              isLive: true,
            }),
          );
        }
        await this.audit.record(
          {
            action: AuditAction.MandateGranted,
            actorType: 'user',
            actorId: subject.userId,
            organizationId: input.grantingOrganizationId,
            targetType: 'mandate',
            targetId: id,
            metadata: {
              receivingOrganizationId: input.receivingOrganizationId,
              propertyIds,
              intents,
              isExclusive: input.isExclusive,
            },
          },
          manager,
        );
        await this.outbox.publish(
          {
            aggregateType: MANDATE_AGGREGATE,
            aggregateId: id,
            eventType: MandateEvent.Granted,
            payload: {
              mandateId: id,
              grantingOrganizationId: input.grantingOrganizationId,
              receivingOrganizationId: input.receivingOrganizationId,
            },
          },
          manager,
        );
        return { mandate, current, coverages };
      } catch (error) {
        throw isExclusionViolation(error) ? exclusiveConflict(proposed) : error;
      }
    });
  }

  private validate(input: GrantMandateInput, now: Date): void {
    const problems = [
      ...(input.grantingOrganizationId === input.receivingOrganizationId
        ? [
            {
              field: 'receivingOrganizationId',
              rule: 'differentParty',
              message: 'An organization cannot grant itself a mandate',
            },
          ]
        : []),
      ...(input.endsAt.getTime() <= input.startsAt.getTime()
        ? [{ field: 'endsAt', rule: 'afterStart', message: 'endsAt must be after startsAt' }]
        : []),
      ...(input.endsAt.getTime() <= now.getTime()
        ? [{ field: 'endsAt', rule: 'future', message: 'endsAt must be in the future' }]
        : []),
      ...commissionProblems(input.commission).map((message) => ({
        field: 'commission',
        rule: 'commission',
        message,
      })),
    ];
    if (problems.length > 0) {
      throw validationFailed(problems);
    }
  }

  private async liveCoverages(
    manager: EntityManager,
    scope: OrganizationScope,
    propertyIds: readonly string[],
  ): Promise<Coverage[]> {
    const rows = await MandateTables.coverages.find(manager, scope, {
      where: { propertyId: In([...propertyIds]), isLive: true },
      take: 1_000,
    });
    return rows.map((row) => {
      const [start, end] = parsePeriod(row.period);
      return {
        mandateId: row.mandateId,
        propertyId: row.propertyId,
        intent: row.intent,
        isExclusive: row.isExclusive,
        startsAt: start,
        endsAt: end,
        isLive: row.isLive,
      };
    });
  }
}

/** A tstzrange as the driver returns it, `["2026-06-01 09:00:00+00","2027-06-01 09:00:00+00")`. */
export function parsePeriod(period: string): [Date, Date] {
  const match = /^[[(]"?([^",]+)"?,"?([^",]+)"?[)\]]$/.exec(period.trim());
  if (!match) {
    throw new Error(`Not a period: ${period}`);
  }
  return [new Date(match[1]!), new Date(match[2]!)];
}

/** `POST /mandates/{mandateId}/acceptances`. ORG-018: the holder accepts; then it confers authority. */
@Injectable()
export class AcceptMandateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async execute(subject: UserSubject, mandateId: string): Promise<MandateRecord> {
    const scope = OrganizationScope.ofSubject(subject);
    return this.dataSource.transaction(async (manager) => {
      const record = await loadMandate(manager, scope, mandateId, true);
      if (!record) {
        throw notFound('Mandate');
      }
      this.authorization.ensure(subject, Action.MandateAccept, resourceOf(record.mandate));
      const now = this.clock.now();
      if (record.mandate.status !== MandateStatus.Draft) {
        throw new AppError(
          ErrorCode.MANDATE_STATE_INVALID,
          'Only an offered mandate can be accepted.',
        );
      }
      if (record.current.endsAt.getTime() <= now.getTime()) {
        throw new AppError(ErrorCode.MANDATE_EXPIRED, 'The mandate’s period has ended.');
      }
      await MandateTables.mandates.update(
        manager,
        scope,
        { id: mandateId, status: MandateStatus.Draft },
        {
          status: MandateStatus.Active,
          acceptedBy: subject.userId,
          acceptedAt: now,
          updatedAt: now,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.MandateAccepted,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: record.mandate.receivingOrganizationId,
          targetType: 'mandate',
          targetId: mandateId,
        },
        manager,
      );
      await this.outbox.publish(
        {
          aggregateType: MANDATE_AGGREGATE,
          aggregateId: mandateId,
          eventType: MandateEvent.Accepted,
          payload: { mandateId },
        },
        manager,
      );
      return {
        ...record,
        mandate: {
          ...record.mandate,
          status: MandateStatus.Active,
          acceptedBy: subject.userId,
          acceptedAt: now,
          updatedAt: now,
        },
      };
    });
  }
}

/**
 * `POST /mandates/{mandateId}/versions`. ORG-021. New terms are a new
 * version, effective now; no version is ever edited, so the terms in force
 * on any past date can be read back.
 */
@Injectable()
export class ReviseMandateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    mandateId: string,
    changes: { readonly endsAt?: Date; readonly commission?: CommissionTerms },
  ): Promise<MandateRecord> {
    const scope = OrganizationScope.ofSubject(subject);
    return this.dataSource.transaction(async (manager) => {
      const record = await loadMandate(manager, scope, mandateId, true);
      if (!record) {
        throw notFound('Mandate');
      }
      this.authorization.ensure(subject, Action.MandateRevise, resourceOf(record.mandate));
      if (
        record.mandate.status !== MandateStatus.Draft &&
        record.mandate.status !== MandateStatus.Active
      ) {
        throw new AppError(ErrorCode.MANDATE_STATE_INVALID, 'Only a live mandate can be revised.');
      }
      const now = this.clock.now();
      const endsAt = changes.endsAt ?? record.current.endsAt;
      const problems = [
        ...(endsAt.getTime() <= Math.max(now.getTime(), record.current.startsAt.getTime())
          ? [
              {
                field: 'endsAt',
                rule: 'future',
                message: 'endsAt must be after both now and the start',
              },
            ]
          : []),
        ...(changes.commission
          ? commissionProblems(changes.commission).map((message) => ({
              field: 'commission',
              rule: 'commission',
              message,
            }))
          : []),
      ];
      if (problems.length > 0) {
        throw validationFailed(problems);
      }
      // A longer period is a change of authority over the properties: queue
      // behind any offer for them, as granting does.
      await this.properties.lockForAuthorityChange(
        manager,
        record.mandate.grantingOrganizationId,
        record.coverages.map((coverage) => coverage.propertyId),
      );
      const version = record.mandate.currentVersion + 1;
      const current = await MandateTables.versions.insert(manager, scope, {
        id: randomUUID(),
        mandateId,
        grantingOrganizationId: record.mandate.grantingOrganizationId,
        receivingOrganizationId: record.mandate.receivingOrganizationId,
        version,
        startsAt: record.current.startsAt,
        endsAt,
        ...(changes.commission
          ? commissionColumns(changes.commission)
          : {
              commissionBasis: record.current.commissionBasis,
              commissionRateBasisPoints: record.current.commissionRateBasisPoints,
              commissionAmountMinor: record.current.commissionAmountMinor,
              commissionCurrency: record.current.commissionCurrency,
            }),
        effectiveFrom: now,
        createdBy: subject.userId,
        createdAt: now,
      });
      try {
        await MandateTables.coverages.update(
          manager,
          scope,
          { mandateId },
          { period: periodOf(record.current.startsAt, endsAt) },
        );
      } catch (error) {
        throw isExclusionViolation(error) ? exclusiveConflict(record.coverages) : error;
      }
      await MandateTables.mandates.update(
        manager,
        scope,
        { id: mandateId },
        { currentVersion: version, updatedAt: now },
      );
      await this.audit.record(
        {
          action: AuditAction.MandateRevised,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: record.mandate.grantingOrganizationId,
          targetType: 'mandate',
          targetId: mandateId,
          metadata: { version },
        },
        manager,
      );
      await this.outbox.publish(
        {
          aggregateType: MANDATE_AGGREGATE,
          aggregateId: mandateId,
          eventType: MandateEvent.Revised,
          payload: { mandateId, version },
        },
        manager,
      );
      return {
        mandate: { ...record.mandate, currentVersion: version, updatedAt: now },
        current,
        coverages: record.coverages,
      };
    });
  }
}

/**
 * Ends a mandate, revoked or expired, in the caller's transaction: its
 * coverage stops being live, and the event that what depended on it reacts
 * to is written in the same transaction, naming every property and intent it
 * covered, both organizations and the reason (ORG-019, INV-D2).
 */
export async function endMandate(
  manager: EntityManager,
  outbox: OutboxService,
  record: MandateRecord,
  ending: {
    readonly status: typeof MandateStatus.Revoked | typeof MandateStatus.Expired;
    readonly reason: string;
    readonly actorId: string | null;
    readonly at: Date;
  },
): Promise<void> {
  const scope = OrganizationScope.forSystem('event-reaction', [
    record.mandate.grantingOrganizationId,
  ]);
  const changed = await MandateTables.mandates.update(
    manager,
    scope,
    { id: record.mandate.id, status: In([MandateStatus.Draft, MandateStatus.Active]) },
    ending.status === MandateStatus.Revoked
      ? {
          status: MandateStatus.Revoked,
          revokedBy: ending.actorId,
          revokedAt: ending.at,
          revocationReason: ending.reason,
          updatedAt: ending.at,
        }
      : { status: MandateStatus.Expired, expiredAt: ending.at, updatedAt: ending.at },
  );
  if (changed === 0) {
    throw new AppError(ErrorCode.MANDATE_STATE_INVALID, 'The mandate has already ended.');
  }
  await MandateTables.coverages.update(
    manager,
    scope,
    { mandateId: record.mandate.id },
    { isLive: false },
  );
  const payload: MandateEndedPayload = {
    mandateId: record.mandate.id,
    grantingOrganizationId: record.mandate.grantingOrganizationId,
    receivingOrganizationId: record.mandate.receivingOrganizationId,
    coverage: record.coverages.map((coverage) => ({
      propertyId: coverage.propertyId,
      intent: coverage.intent,
    })),
    reason: ending.reason,
    endedAt: ending.at.toISOString(),
  };
  await outbox.publish(
    {
      aggregateType: MANDATE_AGGREGATE,
      aggregateId: record.mandate.id,
      eventType:
        ending.status === MandateStatus.Revoked ? MandateEvent.Revoked : MandateEvent.Expired,
      payload: { ...payload },
    },
    manager,
  );
}

/**
 * `POST /mandates/{mandateId}/revocations`. ORG-017, ORG-019, ORG-023. The
 * owner revokes at any time and it takes effect at once: authority is read
 * from the mandate's status at the instant asked. What depended on it is
 * withdrawn by reaction to the event, never by a cascade in this request,
 * and nothing already booked or paid is touched.
 */
@Injectable()
export class RevokeMandateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async execute(subject: UserSubject, mandateId: string, reason: string): Promise<MandateRecord> {
    const scope = OrganizationScope.ofSubject(subject);
    return this.dataSource.transaction(async (manager) => {
      const record = await loadMandate(manager, scope, mandateId, true);
      if (!record) {
        throw notFound('Mandate');
      }
      this.authorization.ensure(subject, Action.MandateRevoke, resourceOf(record.mandate));
      const now = this.clock.now();
      await endMandate(manager, this.outbox, record, {
        status: MandateStatus.Revoked,
        reason,
        actorId: subject.userId,
        at: now,
      });
      await this.audit.record(
        {
          action: AuditAction.MandateRevoked,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: record.mandate.grantingOrganizationId,
          targetType: 'mandate',
          targetId: mandateId,
          reason,
        },
        manager,
      );
      return {
        ...record,
        mandate: {
          ...record.mandate,
          status: MandateStatus.Revoked,
          revokedBy: subject.userId,
          revokedAt: now,
          revocationReason: reason,
          updatedAt: now,
        },
        coverages: record.coverages.map((coverage) => ({ ...coverage, isLive: false })),
      };
    });
  }
}

/** `GET /mandates/{mandateId}`. Both parties, and staff who support organizations. */
@Injectable()
export class GetMandateUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, mandateId: string): Promise<MandateRecord> {
    const record = await loadMandate(this.dataSource.manager, mandateScope(subject), mandateId);
    if (!record) {
      throw notFound('Mandate');
    }
    this.authorization.ensure(subject, Action.MandateRead, resourceOf(record.mandate));
    return record;
  }
}

/** `GET /mandates?organizationId=`. The mandates an organization granted or holds, newest first. */
@Injectable()
export class ListMandatesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<MandateRecord>> {
    this.authorization.ensure(subject, Action.AuthorityRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    const rows = await keysetPage(
      MandateTables.mandates.createQueryBuilder(manager, scope, 'mandate'),
      'mandate',
      'grantedAt',
      query,
    ).getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.grantedAt, id: row.id }),
      (row) => row,
    );
    const items: MandateRecord[] = [];
    for (const mandate of page.items) {
      const record = await loadMandate(manager, scope, mandate.id);
      if (record) {
        items.push(record);
      }
    }
    return { items, pageInfo: page.pageInfo };
  }
}

/** `GET /mandates/{mandateId}/versions`. Every version, newest first. ORG-021. */
@Injectable()
export class ListMandateVersionsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    mandateId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<MandateVersionEntity>> {
    const manager = this.dataSource.manager;
    const scope = mandateScope(subject);
    const record = await loadMandate(manager, scope, mandateId);
    if (!record) {
      throw notFound('Mandate');
    }
    this.authorization.ensure(subject, Action.MandateRead, resourceOf(record.mandate));
    const rows = await keysetPage(
      MandateTables.versions
        .createQueryBuilder(manager, scope, 'version')
        .andWhere('version.mandateId = :mandateId', { mandateId }),
      'version',
      'effectiveFrom',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.effectiveFrom, id: row.id }),
      (row) => row,
    );
  }
}
