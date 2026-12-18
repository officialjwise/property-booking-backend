import { Injectable } from '@nestjs/common';
import { ViewingStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { scopeOf } from '@/modules/organizations/public';
import { ViewingTables } from '../infrastructure/viewing-tables';
import { participantScope } from './viewing-support';
import { STAFF_READERS } from './viewing.use-cases';

/**
 * Viewings waiting on one side's answer (TRK-002): a `requested` time is the
 * organization's to confirm, a `proposed` one the person's.
 */
@Injectable()
export class ViewingCounts {
  constructor(private readonly authorization: AuthorizationService) {}

  /** Requested viewings among what `GET /organizations/{organizationId}/viewings` lists. */
  async toConfirm(
    manager: EntityManager,
    actor: UserSubject,
    organizationId: string,
  ): Promise<number | null> {
    if (
      !this.authorization.can(actor, Action.ViewingList, {
        type: 'organization',
        id: organizationId,
      })
    ) {
      return null;
    }
    return ViewingTables.viewings
      .createQueryBuilder(
        manager,
        scopeOf(actor, STAFF_READERS).narrowTo(organizationId),
        'viewing',
      )
      .andWhere('viewing.status = :status', { status: ViewingStatus.Requested })
      .getCount();
  }

  /** Proposed viewings among what `GET /me/viewings` lists. */
  async toAnswer(manager: EntityManager, subject: UserSubject): Promise<number> {
    this.authorization.ensure(subject, Action.ViewingListOwn, { type: 'user', id: subject.userId });
    return ViewingTables.viewings
      .createQueryBuilder(manager, participantScope(), 'viewing')
      .andWhere('viewing.seekerUserId = :seeker', { seeker: subject.userId })
      .andWhere('viewing.status = :status', { status: ViewingStatus.Proposed })
      .getCount();
  }
}
