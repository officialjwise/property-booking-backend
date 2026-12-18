import { Injectable } from '@nestjs/common';
import {
  PlatformRole,
  type AppealStatus,
  type ModeratedContentType,
  type ReportReason,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { OrganizationScope, type UserSubject } from '@/modules/authorization/public';

export const MODERATION_AGGREGATE = 'moderation';

/**
 * Events this module publishes, each in the transaction that made the
 * decision. The organizations module tells the organization, with the
 * reason (TRU-029, TRU-031); public search and partner feeds, when they
 * exist, drop and restore what they hold on the same events.
 */
export const ModerationEvent = {
  /** `ContentTakenDownPayload`. */
  ContentTakenDown: 'moderation.content_taken_down',
  /** `AppealDecidedPayload`. */
  AppealDecided: 'moderation.appeal_decided',
} as const;

export interface ContentTakenDownPayload {
  readonly decisionId: string;
  readonly organizationId: string;
  readonly contentType: ModeratedContentType;
  readonly contentId: string;
  readonly reason: string;
  /**
   * The category the organization is told (ADM-022). Absent from events
   * written before 2026-12-18.
   */
  readonly reasonCode?: ReportReason;
  readonly takenDownAt: string;
}

export interface AppealDecidedPayload {
  readonly appealId: string;
  readonly decisionId: string;
  readonly organizationId: string;
  readonly contentType: ModeratedContentType;
  readonly contentId: string;
  readonly outcome: typeof AppealStatus.Upheld | typeof AppealStatus.Overturned;
  readonly reason: string;
  /** True when overturning restored the content. */
  readonly restored: boolean;
  readonly decidedAt: string;
}

/** Content a report can be about: published, and owned by `organizationId`. */
export interface ModeratedContent {
  readonly organizationId: string;
}

/**
 * Answers whether a piece of content is published and whose it is, or null
 * when nobody outside its organization can see it. Registered by the module
 * that owns the content, so moderation imports none of them.
 */
export type ContentResolver = (
  manager: EntityManager,
  contentId: string,
) => Promise<ModeratedContent | null>;

/**
 * The kinds of content moderators act on: listings, media, reviews and
 * profiles (SRS 3.1). Each owning module registers its own resolver; until
 * one has, that kind cannot be reported. In phase 2, only profiles exist.
 */
@Injectable()
export class ModeratedContentRegistry {
  private readonly resolvers = new Map<ModeratedContentType, ContentResolver>();

  register(contentType: ModeratedContentType, resolver: ContentResolver): void {
    if (this.resolvers.has(contentType)) {
      throw new Error(`A resolver for ${contentType} content is already registered`);
    }
    this.resolvers.set(contentType, resolver);
  }

  async resolve(
    manager: EntityManager,
    contentType: ModeratedContentType,
    contentId: string,
  ): Promise<ModeratedContent | null> {
    const resolver = this.resolvers.get(contentType);
    return resolver ? resolver(manager, contentId) : null;
  }
}

/** Moderators' work spans organizations: the scope every moderator query runs in. */
export function moderatorScope(subject: UserSubject): OrganizationScope {
  return OrganizationScope.platformWide(subject, [PlatformRole.Moderator]);
}

/**
 * Serialises everything that changes whether one piece of content is up:
 * reports opening its flag, a take-down, a restoration. Transaction-scoped,
 * released at commit or rollback. Two first reports at once then make one
 * flag, not a unique violation, and a report cannot slip in beside a
 * take-down.
 */
export async function lockContent(
  manager: EntityManager,
  contentType: ModeratedContentType,
  contentId: string,
): Promise<void> {
  await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `pmtp.moderation.${contentType}.${contentId}`,
  ]);
}
