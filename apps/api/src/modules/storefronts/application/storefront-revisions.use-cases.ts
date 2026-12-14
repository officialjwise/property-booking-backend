import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  ProfileImageStatus,
  StorefrontAssetKind,
  StorefrontReviewOutcome,
  StorefrontRevisionStatus,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, forbidden, notFound } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { screenContent, type ClaimFinding } from '../domain/storefront-rules';
import type { StorefrontRevisionEntity } from '../infrastructure/storefront.entities';
import { StorefrontTables } from '../infrastructure/storefront-tables';
import { StorefrontContentStandards } from './content-standards';
import { lockForEditing } from './storefront.use-cases';

/** What an organization submits: the whole content of the next revision. Omitted is empty. */
export interface RevisionInput {
  readonly tagline: string | null;
  readonly about: string | null;
  readonly accentColour: string | null;
  readonly logoAssetId: string | null;
  readonly bannerAssetId: string | null;
}

/** Whether an asset is one the revision may name: this storefront's, scanned, of the kind asked. */
async function assetUsable(
  manager: EntityManager,
  scope: OrganizationScope,
  assetId: string,
  kind: StorefrontAssetKind,
): Promise<boolean> {
  const asset = await StorefrontTables.assets.findOne(manager, scope, { id: assetId });
  return asset?.kind === kind && asset.status === ProfileImageStatus.Approved;
}

/**
 * `POST /organizations/{organizationId}/storefront/revisions`. ADS-003,
 * ADS-006. Administrators, in person.
 *
 * The text is screened first: wording implying the platform's endorsement
 * or an affiliation, and every phrase the content standard in force names.
 * A revision with any finding is refused with all of them, and the refusal
 * is audited. One that passes waits for a moderator, recording the standard
 * it was screened under, and supersedes any revision already waiting.
 * Nothing changes on the public page until a moderator approves it.
 */
@Injectable()
export class SubmitStorefrontRevisionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly standards: StorefrontContentStandards,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: RevisionInput,
  ): Promise<StorefrontRevisionEntity> {
    this.authorization.ensure(subject, Action.StorefrontUpdate, {
      type: 'organization',
      id: organizationId,
    });
    const outcome = await this.dataSource.transaction(async (manager) => {
      const { actor, scope } = await lockForEditing(
        manager,
        this.authorization,
        subject,
        organizationId,
        Action.StorefrontUpdate,
      );
      if (!(await StorefrontTables.storefronts.findOne(manager, scope, {}))) {
        throw notFound('Storefront');
      }
      const standard = await this.standards.current(manager);
      const findings = screenContent(input, standard.screenedPhrases);
      if (findings.length > 0) {
        return { kind: 'refused', findings, standard: standard.version, actor } as const;
      }
      for (const [assetId, kind] of [
        [input.logoAssetId, StorefrontAssetKind.Logo],
        [input.bannerAssetId, StorefrontAssetKind.Banner],
      ] as const) {
        if (assetId !== null && !(await assetUsable(manager, scope, assetId, kind))) {
          throw new AppError(
            ErrorCode.STOREFRONT_ASSET_INVALID,
            `The ${kind} must be a scanned ${kind} uploaded to this storefront.`,
          );
        }
      }
      const [latest] = await StorefrontTables.revisions.find(manager, scope, {
        order: { version: 'DESC' },
        take: 1,
      });
      const superseded = await StorefrontTables.revisions.update(
        manager,
        scope,
        { status: StorefrontRevisionStatus.Submitted },
        { status: StorefrontRevisionStatus.Superseded },
      );
      const now = this.clock.now();
      const revision = await StorefrontTables.revisions.insert(manager, scope, {
        id: randomUUID(),
        organizationId,
        version: (latest?.version ?? 0) + 1,
        status: StorefrontRevisionStatus.Submitted,
        tagline: input.tagline,
        about: input.about,
        accentColour: input.accentColour,
        logoAssetId: input.logoAssetId,
        bannerAssetId: input.bannerAssetId,
        contentStandardVersion: standard.version,
        submittedBy: actor.userId,
        submittedAt: now,
        decidedBy: null,
        decidedAt: null,
        decisionReason: null,
      });
      await this.audit.record(
        {
          action: AuditAction.StorefrontRevisionSubmitted,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'storefront_revision',
          targetId: revision.id,
          metadata: {
            version: revision.version,
            contentStandard: standard.version,
            supersededPending: superseded > 0,
          },
        },
        manager,
      );
      return { kind: 'submitted', revision } as const;
    });

    if (outcome.kind === 'submitted') {
      return outcome.revision;
    }
    await this.recordRefusal(
      organizationId,
      outcome.actor.userId,
      outcome.standard,
      outcome.findings,
    );
    throw new AppError(
      ErrorCode.STOREFRONT_CLAIM_REFUSED,
      'The content was refused: every finding is listed.',
      {
        details: outcome.findings.map((finding) => ({
          field: finding.field,
          rule: finding.rule,
          message: `contains "${finding.phrase}"`,
        })),
      },
    );
  }

  /** Audited in a transaction of its own, so the record survives the refusal. */
  private async recordRefusal(
    organizationId: string,
    actorId: string,
    standard: string,
    findings: readonly ClaimFinding[],
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.audit.record(
        {
          action: AuditAction.StorefrontRevisionRefused,
          actorType: 'user',
          actorId,
          organizationId,
          targetType: 'storefront',
          targetId: organizationId,
          metadata: {
            contentStandard: standard,
            findings: findings.map(
              (finding) => `${finding.field}:${finding.rule}:${finding.phrase}`,
            ),
          },
        },
        manager,
      );
    });
  }
}

/** Moderators reach every organization's revisions, and nobody else's queue. */
function moderatorScope(subject: UserSubject): OrganizationScope {
  return OrganizationScope.platformWide(subject, [PlatformRole.Moderator]);
}

/**
 * `GET /storefront-reviews`. ADS-003. Moderators. Revisions waiting for a
 * decision, oldest first.
 */
@Injectable()
export class ListStorefrontReviewsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<StorefrontRevisionEntity>> {
    this.authorization.ensure(subject, Action.StorefrontReviewQueueRead, {
      type: 'work_queue',
      queue: 'storefront_review',
    });
    const builder = StorefrontTables.revisions
      .createQueryBuilder(this.dataSource.manager, moderatorScope(subject), 'revision')
      .andWhere('revision.status = :pmtpSubmitted', {
        pmtpSubmitted: StorefrontRevisionStatus.Submitted,
      });
    const rows = await keysetPage(builder, 'revision', 'submittedAt', query, 'ASC').getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.submittedAt, id: row.id }),
      (row) => row,
    );
  }
}

/**
 * `POST /storefront-revisions/{revisionId}/decisions`. ADS-003. Moderators,
 * in person. Approving makes the revision the one the public sees, from
 * that moment, if the storefront is otherwise public. A revision is decided
 * once, and never by the person who submitted it.
 */
@Injectable()
export class DecideStorefrontRevisionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    revisionId: string,
    decision: { outcome: StorefrontReviewOutcome; reason: string },
  ): Promise<StorefrontRevisionEntity> {
    this.authorization.ensure(subject, Action.StorefrontReviewQueueRead, {
      type: 'work_queue',
      queue: 'storefront_review',
    });
    return this.dataSource.transaction(async (manager) => {
      const scope = moderatorScope(subject);
      const revision = await StorefrontTables.revisions.findOne(
        manager,
        scope,
        { id: revisionId },
        { lock: 'pessimistic_write' },
      );
      if (!revision) {
        throw notFound('Storefront revision');
      }
      this.authorization.ensure(subject, Action.StorefrontReviewDecide, {
        type: 'storefront_review',
        organizationId: revision.organizationId,
      });
      if (revision.status !== StorefrontRevisionStatus.Submitted) {
        throw new AppError(
          ErrorCode.STOREFRONT_REVISION_STATE_INVALID,
          `The revision is ${revision.status}.`,
        );
      }
      if (revision.submittedBy === subject.userId) {
        throw forbidden('Content is reviewed by someone other than the person who submitted it.');
      }
      const now = this.clock.now();
      const status =
        decision.outcome === StorefrontReviewOutcome.Approved
          ? StorefrontRevisionStatus.Approved
          : StorefrontRevisionStatus.Rejected;
      await StorefrontTables.revisions.update(
        manager,
        scope,
        { id: revision.id },
        { status, decidedBy: subject.userId, decidedAt: now, decisionReason: decision.reason },
      );
      await this.audit.record(
        {
          action: AuditAction.StorefrontRevisionDecided,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: revision.organizationId,
          targetType: 'storefront_revision',
          targetId: revision.id,
          reason: decision.reason,
          metadata: { outcome: decision.outcome, version: revision.version },
        },
        manager,
      );
      const decided = await StorefrontTables.revisions.findOne(manager, scope, { id: revision.id });
      return decided!;
    });
  }
}
