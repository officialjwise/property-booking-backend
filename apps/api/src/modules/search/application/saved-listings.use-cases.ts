import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ErrorCode,
  SearchPlacement,
  UserStatus,
  asIsoDateTime,
  type CursorPage,
  type SavedListingView,
  type SavedListingsQuery,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { AccountStatusHooks } from '@/modules/identity/public';
import { ListingDirectory } from '@/modules/listings/public';
import { SavedListingEntity } from '../infrastructure/search.entities';
import { SearchTables } from '../infrastructure/search-tables';
import { presentSearchResult } from './search-listings.use-case';

const PUBLIC = OrganizationScope.forSystem('search-index');

/**
 * One person's shortlist (SEA-034). A listing that has since left public view
 * stays on it with nothing about it shown: what a saved listing says is what
 * a stranger could read now, and never more (INV-D).
 */
@Injectable()
export class SavedListings implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly listings: ListingDirectory,
    private readonly accounts: AccountStatusHooks,
  ) {}

  /** A closed account keeps no record of what its person liked the look of (ACC-036). */
  onModuleInit(): void {
    this.accounts.onStatusChange(async (manager, change) => {
      if (change.to === UserStatus.Closed) {
        await manager.getRepository(SavedListingEntity).delete({ userId: change.userId });
      }
    });
  }

  /**
   * `GET /me/saved-listings`, newest first. With `intent`, only listings of
   * that intent that are public now: the set a side-by-side comparison needs,
   * because prices of different intents do not compare.
   */
  async list(
    subject: UserSubject,
    query: SavedListingsQuery,
  ): Promise<CursorPage<SavedListingView>> {
    this.authorization.ensure(subject, Action.SavedListingList, {
      type: 'user',
      id: subject.userId,
    });
    const manager = this.dataSource.manager;
    const builder = manager
      .getRepository(SavedListingEntity)
      .createQueryBuilder('saved')
      .where('saved.userId = :userId', { userId: subject.userId });
    if (query.intent !== undefined) {
      builder.andWhere(
        `EXISTS (SELECT 1 FROM search_documents d
                  WHERE d.listing_id = saved.listing_id AND d.intent = :intent)`,
        { intent: query.intent },
      );
    }
    const rows = await keysetPage(builder, 'saved', 'createdAt', query).getMany();
    const page = toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (row) => row,
    );
    return { items: await this.present(manager, page.items), pageInfo: page.pageInfo };
  }

  /** `PUT /me/saved-listings/{listingId}`. Saving twice changes nothing. */
  async save(subject: UserSubject, listingId: string): Promise<SavedListingView> {
    this.authorization.ensure(subject, Action.SavedListingChange, {
      type: 'user',
      id: subject.userId,
    });
    return this.dataSource.transaction(async (manager) => {
      if (!(await this.listings.isPublic(manager, listingId))) {
        throw new AppError(ErrorCode.LISTING_NOT_PUBLISHED, 'No such published listing.');
      }
      const saved = manager.getRepository(SavedListingEntity);
      await saved
        .createQueryBuilder()
        .insert()
        .values({
          id: randomUUID(),
          userId: subject.userId,
          listingId,
          createdAt: this.clock.now(),
        })
        .orIgnore()
        .execute();
      const row = await saved.findOneByOrFail({ userId: subject.userId, listingId });
      const [view] = await this.present(manager, [row]);
      return view!;
    });
  }

  /** `DELETE /me/saved-listings/{listingId}`. Removing one that is not there changes nothing. */
  async remove(subject: UserSubject, listingId: string): Promise<void> {
    this.authorization.ensure(subject, Action.SavedListingChange, {
      type: 'user',
      id: subject.userId,
    });
    await this.dataSource
      .getRepository(SavedListingEntity)
      .delete({ userId: subject.userId, listingId });
  }

  private async present(
    manager: EntityManager,
    rows: readonly SavedListingEntity[],
  ): Promise<SavedListingView[]> {
    const ids = rows.map((row) => row.listingId);
    const visible = [...(await this.listings.publicAmong(manager, ids))];
    const documents =
      visible.length === 0
        ? []
        : await SearchTables.documents
            .createQueryBuilder(manager, PUBLIC, 'document')
            .andWhere('document.listingId IN (:...visible)', { visible })
            .getMany();
    const covers = await this.listings.coverPhotosOf(manager, visible);
    const byListing = new Map(documents.map((document) => [document.listingId, document]));
    return rows.map((row) => {
      const document = byListing.get(row.listingId);
      return {
        listingId: row.listingId as Uuid,
        savedAt: asIsoDateTime(row.createdAt),
        listing: document
          ? presentSearchResult(document, SearchPlacement.Organic, null, null, {
              coverPhotoUrl: covers.get(row.listingId) ?? null,
            })
          : null,
      };
    });
  }
}
