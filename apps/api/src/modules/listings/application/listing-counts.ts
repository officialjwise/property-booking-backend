import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { countByValue } from '@/common/database/figures';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { scopeOf } from '@/modules/organizations/public';
import { ListingTables } from '../infrastructure/listing-tables';
import { LISTING_STAFF_READERS } from './listing-support';

/** An organization's listings by status, for its tabs: what its list shows, to whom it shows it. */
@Injectable()
export class ListingCounts {
  constructor(private readonly authorization: AuthorizationService) {}

  /** What `GET /organizations/{organizationId}/listings` lists. Null when the caller may not list it. */
  async ofOrganization(
    manager: EntityManager,
    actor: UserSubject,
    organizationId: string,
  ): Promise<ReadonlyMap<string, number> | null> {
    if (
      !this.authorization.can(actor, Action.ListingList, {
        type: 'organization',
        id: organizationId,
      })
    ) {
      return null;
    }
    return countByValue(
      ListingTables.listings.createQueryBuilder(
        manager,
        scopeOf(actor, LISTING_STAFF_READERS).narrowTo(organizationId),
        'listing',
      ),
      'listing',
      'status',
    );
  }
}
