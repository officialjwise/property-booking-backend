import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  ErrorCode,
  TravelStatus,
  type CursorPage,
  type CursorPageQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import { mayReportTravel, statusAfterTravel } from '../domain/viewing-lifecycle';
import type { ViewingEntity, ViewingTravelEventEntity } from '../infrastructure/viewing.entities';
import { ViewingTables } from '../infrastructure/viewing-tables';
import {
  ViewingTaskHooks,
  organizationScope,
  participantScope,
  viewingResource,
} from './viewing-support';

/**
 * `POST /viewings/{viewingId}/travel-statuses`. TRK-012 to TRK-015.
 *
 * Whoever attends says, by hand, that they are on the way, running late,
 * arrived, started or finished: at any time, with or without live tracking,
 * and never inferred from a position. An arrival may carry the device's own
 * advisory judgement that it is at the property; no position is sent or
 * stored with it, and nothing waits on it (TRK-014). Each report is kept,
 * never changed, and moves the viewing forward, never back.
 */
@Injectable()
export class RecordTravelStatusUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly hooks: ViewingTaskHooks,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    input: {
      status: TravelStatus;
      minutesLate: number | null;
      note: string | null;
      geofenceConfirmed: boolean | null;
    },
  ): Promise<ViewingTravelEventEntity> {
    if ((input.status === TravelStatus.RunningLate) !== (input.minutesLate !== null)) {
      throw validationFailed([
        {
          field: 'minutesLate',
          rule: 'withRunningLate',
          message: 'is given with running_late, and only with it',
        },
      ]);
    }
    if (input.geofenceConfirmed !== null && input.status !== TravelStatus.Arrived) {
      throw validationFailed([
        {
          field: 'geofenceConfirmed',
          rule: 'withArrived',
          message: 'is given only with arrived',
        },
      ]);
    }
    return this.dataSource.transaction(async (manager) => {
      const viewing = await ViewingTables.viewings.findOne(
        manager,
        participantScope(),
        { id: viewingId },
        { lock: 'pessimistic_write' },
      );
      if (!viewing) {
        throw notFound('Viewing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ViewingTravelRecord, viewingResource(viewing));
      if (!mayReportTravel(viewing.status)) {
        throw new AppError(
          ErrorCode.VIEWING_STATE_INVALID,
          `Travel is reported for a confirmed viewing, not a ${viewing.status} one.`,
        );
      }
      const now = this.clock.now();
      const scope = organizationScope(viewing.organizationId);
      const event = await ViewingTables.travel.insert(manager, scope, {
        id: randomUUID(),
        organizationId: viewing.organizationId,
        viewingId: viewing.id,
        status: input.status,
        minutesLate: input.minutesLate,
        note: input.note,
        geofenceConfirmed: input.geofenceConfirmed,
        recordedBy: actor.userId,
        recordedAt: now,
      });
      await this.advance(manager, viewing, input.status, now);
      return event;
    });
  }

  private async advance(
    manager: EntityManager,
    viewing: ViewingEntity,
    travel: TravelStatus,
    now: Date,
  ): Promise<void> {
    const next = statusAfterTravel(viewing.status, travel);
    if (next === viewing.status) {
      return;
    }
    await ViewingTables.viewings.update(
      manager,
      organizationScope(viewing.organizationId),
      { id: viewing.id },
      { status: next, updatedAt: now, version: viewing.version + 1 },
    );
    await this.hooks.changed(manager, {
      viewingId: viewing.id,
      organizationId: viewing.organizationId,
      at: now,
    });
  }
}

/** `GET /viewings/{viewingId}/travel-statuses`, oldest first. Both sides see them (TRK-012). */
@Injectable()
export class ListTravelStatusesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    viewingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<ViewingTravelEventEntity>> {
    return this.dataSource.transaction(async (manager) => {
      const viewing = await ViewingTables.viewings.findOne(manager, participantScope(), {
        id: viewingId,
      });
      if (!viewing) {
        throw notFound('Viewing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ViewingTravelList, viewingResource(viewing));
      const rows = await keysetPage(
        ViewingTables.travel
          .createQueryBuilder(manager, participantScope(viewing.organizationId), 'travel')
          .andWhere('travel.viewingId = :viewingId', { viewingId: viewing.id }),
        'travel',
        'recordedAt',
        query,
        'ASC',
      ).getMany();
      return toCursorPage(
        rows,
        pageLimit(query),
        (row) => ({ at: row.recordedAt, id: row.id }),
        (row) => row,
      );
    });
  }
}
