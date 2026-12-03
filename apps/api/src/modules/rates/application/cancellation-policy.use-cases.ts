import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  PlatformRole,
  type CancellationTier,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { tierProblems } from '../domain/stay-rules';
import type { CancellationPolicyEntity } from '../infrastructure/rate.entities';
import { RateTables } from '../infrastructure/rate-tables';
import { invalidAll, stayScope } from './rate-support';

const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

function validTiers(tiers: readonly CancellationTier[]): void {
  const problems = tierProblems(tiers);
  if (problems.length > 0) {
    throw invalidAll(problems.map((message) => ({ field: 'tiers', rule: 'tiers', message })));
  }
}

/** The latest version of each policy, for quoting and for reading. BOOK-007. */
@Injectable()
export class CancellationPolicies {
  /** The policy's latest version, or null if no such policy belongs to the organization. */
  async latest(
    manager: EntityManager,
    policyId: string,
    organizationId?: string,
  ): Promise<CancellationPolicyEntity | null> {
    const versions = await RateTables.policies.find(manager, stayScope(organizationId), {
      where: { policyId },
      order: { version: 'DESC' },
      take: 1,
    });
    return versions[0] ?? null;
  }
}

/**
 * `POST /organizations/{organizationId}/cancellation-policies`. BOOK-007,
 * BOOK-008. A policy is its words and its refund tiers, as version 1.
 */
@Injectable()
export class CreateCancellationPolicyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: { name: string; text: string; tiers: readonly CancellationTier[] },
  ): Promise<CancellationPolicyEntity> {
    validTiers(input.tiers);
    return this.dataSource.transaction(async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.CancellationPolicyCreate, {
        type: 'organization',
        id: organizationId,
      });
      const id = randomUUID();
      const policy: CancellationPolicyEntity = {
        id,
        policyId: id,
        organizationId,
        version: 1,
        name: input.name,
        wording: input.text,
        tiers: input.tiers.map((tier) => ({ ...tier })),
        createdBy: actor.userId,
        createdAt: this.clock.now(),
      };
      await RateTables.policies.insert(manager, stayScope(organizationId), policy);
      await this.audit.record(
        {
          action: AuditAction.CancellationPolicyVersionAdded,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'cancellation_policy',
          targetId: id,
          metadata: { version: 1 },
        },
        manager,
      );
      return policy;
    });
  }
}

/**
 * `POST /cancellation-policies/{policyId}/versions`. BOOK-008: a change is a
 * new version. Every booking keeps the version it captured (BOOK-034).
 */
@Injectable()
export class AddCancellationPolicyVersionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly policies: CancellationPolicies,
  ) {}

  async execute(
    subject: UserSubject,
    policyId: string,
    input: { text: string; tiers: readonly CancellationTier[] },
  ): Promise<CancellationPolicyEntity> {
    validTiers(input.tiers);
    return this.dataSource.transaction(async (manager) => {
      const latest = await this.policies.latest(manager, policyId);
      if (!latest) {
        throw notFound('Cancellation policy');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.CancellationPolicyCreate, {
        type: 'organization',
        id: latest.organizationId,
      });
      const version: CancellationPolicyEntity = {
        id: randomUUID(),
        policyId,
        organizationId: latest.organizationId,
        version: latest.version + 1,
        name: latest.name,
        wording: input.text,
        tiers: input.tiers.map((tier) => ({ ...tier })),
        createdBy: actor.userId,
        createdAt: this.clock.now(),
      };
      // Two editors at once: the unique (policy, version) refuses the second.
      await RateTables.policies.insert(manager, stayScope(latest.organizationId), version);
      await this.audit.record(
        {
          action: AuditAction.CancellationPolicyVersionAdded,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: latest.organizationId,
          targetType: 'cancellation_policy',
          targetId: policyId,
          metadata: { version: version.version },
        },
        manager,
      );
      return version;
    });
  }
}

/** `GET /cancellation-policies/{policyId}`: its latest version. */
@Injectable()
export class GetCancellationPolicyUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly policies: CancellationPolicies,
  ) {}

  async execute(subject: UserSubject, policyId: string): Promise<CancellationPolicyEntity> {
    return this.dataSource.transaction(async (manager) => {
      const latest = await this.policies.latest(manager, policyId);
      if (!latest) {
        throw notFound('Cancellation policy');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.CancellationPolicyRead, {
        type: 'organization',
        id: latest.organizationId,
      });
      return latest;
    });
  }
}

/** `GET /organizations/{organizationId}/cancellation-policies`: each policy's latest version. */
@Injectable()
export class ListCancellationPoliciesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly policies: CancellationPolicies,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<CancellationPolicyEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.CancellationPolicyRead, {
        type: 'organization',
        id: organizationId,
      });
      const builder = RateTables.policies
        .createQueryBuilder(
          manager,
          scopeOf(actor, STAFF_READERS).narrowTo(organizationId),
          'policy',
        )
        .andWhere('policy.version = 1');
      const firsts = await keysetPage(builder, 'policy', 'createdAt', query).getMany();
      const page = toCursorPage(
        firsts,
        pageLimit(query),
        (first) => ({ at: first.createdAt, id: first.id }),
        (first) => first,
      );
      const items: CancellationPolicyEntity[] = [];
      for (const first of page.items) {
        items.push((await this.policies.latest(manager, first.policyId, organizationId)) ?? first);
      }
      return { ...page, items };
    });
  }
}
