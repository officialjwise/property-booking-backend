import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  PlatformRole,
  asIsoDateTime,
  type CursorPage,
  type CursorPageQuery,
  type SearchPromotionView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import type { SearchPromotionEntity } from '../infrastructure/search.entities';
import { SearchTables } from '../infrastructure/search-tables';

/** The longest one promotion may run. */
export const MAX_PROMOTION_DAYS = 90;

const promoters = (subject: UserSubject): OrganizationScope =>
  OrganizationScope.platformWide(subject, [PlatformRole.Administrator]);

const uuid = (value: string): Uuid => value as Uuid;

export function presentPromotion(promotion: SearchPromotionEntity): SearchPromotionView {
  return {
    id: uuid(promotion.id),
    listingId: uuid(promotion.listingId),
    organizationId: uuid(promotion.organizationId),
    startsAt: asIsoDateTime(promotion.startsAt),
    endsAt: asIsoDateTime(promotion.endsAt),
    reason: promotion.reason,
    createdBy: uuid(promotion.createdBy),
    createdAt: asIsoDateTime(promotion.createdAt),
    endedAt: promotion.endedAt ? asIsoDateTime(promotion.endedAt) : null,
  };
}

export interface CreatePromotionInput {
  readonly listingId: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly reason: string;
}

/**
 * `POST /admin/search-promotions`. A platform administrator promotes a
 * published listing for a period (SEA-021). Only a listing public now may be
 * promoted, and a promotion never makes a listing public: one that leaves
 * publication stops appearing, promoted or not.
 */
@Injectable()
export class CreateSearchPromotionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly listings: ListingDirectory,
  ) {}

  async execute(subject: UserSubject, input: CreatePromotionInput): Promise<SearchPromotionView> {
    this.authorization.ensure(subject, Action.SearchPromotionCreate, {
      type: 'search_promotion',
      organizationId: null,
    });
    const now = this.clock.now();
    const days = (input.endsAt.getTime() - input.startsAt.getTime()) / 86_400_000;
    if (input.endsAt <= input.startsAt || input.endsAt <= now || days > MAX_PROMOTION_DAYS) {
      throw validationFailed([
        {
          field: 'endsAt',
          rule: 'period',
          message: `endsAt must be after startsAt and in the future, at most ${MAX_PROMOTION_DAYS} days after startsAt`,
        },
      ]);
    }
    return this.dataSource.transaction(async (manager) => {
      const listing = await this.listings.facts(manager, input.listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      if (!(await this.listings.isPublic(manager, listing.id))) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          'Only a listing that is published and public can be promoted.',
        );
      }
      const promotion = await SearchTables.promotions.insert(manager, promoters(subject), {
        id: randomUUID(),
        listingId: listing.id,
        organizationId: listing.organizationId,
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        reason: input.reason,
        createdBy: subject.userId,
        createdAt: now,
        endedAt: null,
        endedBy: null,
      });
      await this.audit.record(
        {
          action: AuditAction.SearchPromotionCreated,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Administrator,
          organizationId: listing.organizationId,
          targetType: 'search_promotion',
          targetId: promotion.id,
          reason: input.reason,
          metadata: {
            listingId: listing.id,
            startsAt: input.startsAt.toISOString(),
            endsAt: input.endsAt.toISOString(),
          },
        },
        manager,
      );
      return presentPromotion(promotion);
    });
  }
}

/** `GET /admin/search-promotions`. Every promotion, newest first. */
@Injectable()
export class ListSearchPromotionsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    query: CursorPageQuery,
  ): Promise<CursorPage<SearchPromotionView>> {
    this.authorization.ensure(subject, Action.SearchPromotionList, {
      type: 'search_promotion',
      organizationId: null,
    });
    const rows = await keysetPage(
      SearchTables.promotions.createQueryBuilder(
        this.dataSource.manager,
        promoters(subject),
        'promotion',
      ),
      'promotion',
      'createdAt',
      query,
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      presentPromotion,
    );
  }
}

/**
 * `DELETE /admin/search-promotions/{id}`. Ends a promotion now. The row is
 * kept, with who ended it and when; ending one already ended changes
 * nothing.
 */
@Injectable()
export class EndSearchPromotionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, promotionId: string): Promise<void> {
    this.authorization.ensure(subject, Action.SearchPromotionEnd, {
      type: 'search_promotion',
      organizationId: null,
    });
    await this.dataSource.transaction(async (manager) => {
      const scope = promoters(subject);
      const promotion = await SearchTables.promotions.findOne(
        manager,
        scope,
        { id: promotionId },
        { lock: 'pessimistic_write' },
      );
      if (!promotion) {
        throw notFound('Promotion');
      }
      if (promotion.endedAt !== null) {
        return;
      }
      const now = this.clock.now();
      await SearchTables.promotions.update(
        manager,
        scope,
        { id: promotion.id },
        { endedAt: now, endedBy: subject.userId },
      );
      await this.audit.record(
        {
          action: AuditAction.SearchPromotionEnded,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Administrator,
          organizationId: promotion.organizationId,
          targetType: 'search_promotion',
          targetId: promotion.id,
          metadata: { listingId: promotion.listingId },
        },
        manager,
      );
    });
  }
}
