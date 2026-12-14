import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
  PlatformRole,
  StorefrontRevisionStatus,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { slugProblem } from '../domain/storefront-rules';
import type {
  StorefrontEntity,
  StorefrontRevisionEntity,
  StorefrontSlugEntity,
} from '../infrastructure/storefront.entities';
import { StorefrontTables } from '../infrastructure/storefront-tables';
import {
  StorefrontVisibility,
  currentSlugOf,
  type StorefrontStanding,
} from './storefront-visibility';

/** Staff who see any organization's storefront as the organization does. */
export const STOREFRONT_STAFF: readonly PlatformRole[] = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.Moderator,
];

/** A storefront as its organization sees it. */
export interface StorefrontRecord {
  readonly storefront: StorefrontEntity;
  readonly slug: StorefrontSlugEntity;
  readonly standing: StorefrontStanding;
  readonly pending: StorefrontRevisionEntity | null;
}

/** Whether the database refused a slug because another organization holds it, or held it lately. */
function slugRefusal(error: unknown): boolean {
  const driverError = (error as { driverError?: { code?: unknown; constraint?: unknown } } | null)
    ?.driverError;
  return (
    (driverError?.code === '23P01' && driverError.constraint === 'storefront_slugs_cooling_off') ||
    (driverError?.code === '23505' && driverError.constraint === 'storefront_slugs_held_uniq')
  );
}

/** Whether the database refused a second storefront for the organization. */
function storefrontExists(error: unknown): boolean {
  const driverError = (error as { driverError?: { code?: unknown; constraint?: unknown } } | null)
    ?.driverError;
  return driverError?.code === '23505' && driverError.constraint === 'storefronts_pkey';
}

function slugUnavailable(): AppError {
  return new AppError(
    ErrorCode.STOREFRONT_SLUG_UNAVAILABLE,
    'That slug is held by another organization, or was released by one less than 90 days ago.',
  );
}

/** Refuses a slug whose text cannot be claimed, with the reason. */
function ensureClaimable(slug: string): void {
  const problem = slugProblem(slug);
  if (problem === 'reserved') {
    throw validationFailed([
      {
        field: 'slug',
        rule: 'reserved',
        message: 'slug is reserved: it could pass for a platform page or imply its endorsement',
      },
    ]);
  }
  if (problem === 'format') {
    throw validationFailed([
      {
        field: 'slug',
        rule: 'format',
        message: 'slug must be 3 to 60 characters of a-z, 0-9 and single hyphens',
      },
    ]);
  }
}

/**
 * Locks the organization for a change to its storefront, as an
 * administrator acting in person, and refuses a closed one. Returns the
 * actor as of now and the scope its rows are written in.
 */
export async function lockForEditing(
  manager: EntityManager,
  authorization: AuthorizationService,
  subject: UserSubject,
  organizationId: string,
  action: typeof Action.StorefrontCreate | typeof Action.StorefrontUpdate,
): Promise<{ readonly actor: UserSubject; readonly scope: OrganizationScope }> {
  const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
  const organization = await lockOrganization(manager, scope, organizationId);
  const actor = await withCurrentMemberships(manager, subject);
  authorization.ensure(actor, action, { type: 'organization', id: organizationId });
  if (!organization) {
    throw notFound('Organization');
  }
  if (organization.status === OrganizationStatus.Closed) {
    throw new AppError(
      ErrorCode.ORGANIZATION_STATE_INVALID,
      'A closed organization cannot change its storefront.',
    );
  }
  return { actor, scope };
}

async function recordOf(
  manager: EntityManager,
  visibility: StorefrontVisibility,
  storefront: StorefrontEntity,
  at: Date,
): Promise<StorefrontRecord> {
  const slug = await currentSlugOf(manager, storefront.organizationId);
  if (!slug) {
    throw notFound('Storefront');
  }
  const pending = await StorefrontTables.revisions.findOne(
    manager,
    OrganizationScope.forSystem('public-read', [storefront.organizationId]),
    { status: StorefrontRevisionStatus.Submitted },
  );
  const standing = await visibility.evaluate(manager, storefront.organizationId, at);
  return { storefront, slug, standing, pending };
}

/**
 * `POST /organizations/{organizationId}/storefront`. ADS-001, ADS-005.
 * Administrators, in person. Claims the slug and creates the storefront,
 * which holds no content and is not public until a moderator approves a
 * revision. An organization has one storefront; a second is a conflict.
 */
@Injectable()
export class CreateStorefrontUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly visibility: StorefrontVisibility,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    slug: string,
  ): Promise<StorefrontRecord> {
    this.authorization.ensure(subject, Action.StorefrontCreate, {
      type: 'organization',
      id: organizationId,
    });
    ensureClaimable(slug);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const { actor, scope } = await lockForEditing(
          manager,
          this.authorization,
          subject,
          organizationId,
          Action.StorefrontCreate,
        );
        if (await StorefrontTables.storefronts.findOne(manager, scope, {})) {
          throw conflict('The organization already has a storefront. Change its slug instead.');
        }
        const now = this.clock.now();
        await StorefrontTables.storefronts.insertMany(manager, scope, [
          { organizationId, createdBy: actor.userId, createdAt: now },
        ]);
        await StorefrontTables.slugs.insertMany(manager, scope, [
          { id: randomUUID(), slug, organizationId, claimedBy: actor.userId },
        ]);
        await this.audit.record(
          {
            action: AuditAction.StorefrontCreated,
            actorType: 'user',
            actorId: actor.userId,
            organizationId,
            targetType: 'storefront',
            targetId: organizationId,
            metadata: { slug },
          },
          manager,
        );
        const storefront = await StorefrontTables.storefronts.findOne(manager, scope, {});
        return recordOf(manager, this.visibility, storefront!, now);
      });
    } catch (error) {
      if (slugRefusal(error)) {
        throw slugUnavailable();
      }
      if (storefrontExists(error)) {
        throw conflict('The organization already has a storefront. Change its slug instead.');
      }
      throw error;
    }
  }
}

/**
 * `PATCH /organizations/{organizationId}/storefront`. ADS-005.
 * Administrators, in person. A new slug releases the old one in the same
 * transaction. The database dates the release and holds the old slug for
 * 90 days against every other organization; this organization may take it
 * back. The same slug again changes nothing.
 */
@Injectable()
export class ChangeStorefrontSlugUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly visibility: StorefrontVisibility,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    slug: string,
  ): Promise<StorefrontRecord> {
    this.authorization.ensure(subject, Action.StorefrontUpdate, {
      type: 'organization',
      id: organizationId,
    });
    ensureClaimable(slug);
    try {
      return await this.dataSource.transaction(async (manager) => {
        const { actor, scope } = await lockForEditing(
          manager,
          this.authorization,
          subject,
          organizationId,
          Action.StorefrontUpdate,
        );
        const storefront = await StorefrontTables.storefronts.findOne(manager, scope, {});
        const current = storefront ? await currentSlugOf(manager, organizationId) : null;
        if (!storefront || !current) {
          throw notFound('Storefront');
        }
        const now = this.clock.now();
        if (current.slug !== slug) {
          await StorefrontTables.slugs.update(
            manager,
            scope,
            { id: current.id },
            { releasedBy: actor.userId },
          );
          await StorefrontTables.slugs.insertMany(manager, scope, [
            { id: randomUUID(), slug, organizationId, claimedBy: actor.userId },
          ]);
          await this.audit.record(
            {
              action: AuditAction.StorefrontSlugChanged,
              actorType: 'user',
              actorId: actor.userId,
              organizationId,
              targetType: 'storefront',
              targetId: organizationId,
              metadata: { from: current.slug, to: slug },
            },
            manager,
          );
        }
        return recordOf(manager, this.visibility, storefront, now);
      });
    } catch (error) {
      if (slugRefusal(error)) {
        throw slugUnavailable();
      }
      throw error;
    }
  }
}

/**
 * `GET /organizations/{organizationId}/storefront`. Members, and moderators,
 * support and administrators. Whether it is public now and, if not, every
 * reason, read at this instant.
 */
@Injectable()
export class GetStorefrontUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly visibility: StorefrontVisibility,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<StorefrontRecord> {
    this.authorization.ensure(subject, Action.StorefrontRead, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const storefront = await StorefrontTables.storefronts.findOne(
      manager,
      scopeOf(subject, STOREFRONT_STAFF).narrowTo(organizationId),
      {},
    );
    if (!storefront) {
      throw notFound('Storefront');
    }
    return recordOf(manager, this.visibility, storefront, this.clock.now());
  }
}
