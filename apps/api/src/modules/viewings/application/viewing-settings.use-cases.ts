import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, PlatformRole } from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { ViewingTables } from '../infrastructure/viewing-tables';
import { organizationScope } from './viewing-support';

const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

export interface ViewingSettings {
  readonly organizationId: string;
  readonly requireTwoPersonAttendance: boolean;
  readonly updatedAt: Date | null;
}

/** An organization's viewing rules as they stand; none set means one attendee is enough. */
@Injectable()
export class ViewingSettingsReader {
  async of(manager: EntityManager, organizationId: string): Promise<ViewingSettings> {
    // The scope is the organization alone, and its settings row is keyed by it.
    const row = await ViewingTables.settings.findOne(
      manager,
      organizationScope(organizationId),
      {},
    );
    return {
      organizationId,
      requireTwoPersonAttendance: row?.requireTwoPersonAttendance ?? false,
      updatedAt: row?.updatedAt ?? null,
    };
  }
}

/** `GET /organizations/{organizationId}/viewing-settings` (TRK-007). */
@Injectable()
export class GetViewingSettingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<ViewingSettings> {
    this.authorization.ensure(subject, Action.ViewingSettingsRead, {
      type: 'organization',
      id: organizationId,
    });
    return this.dataSource.transaction(async (manager) => {
      const row = await ViewingTables.settings.findOne(
        manager,
        scopeOf(subject, STAFF_READERS).narrowTo(organizationId),
        {},
      );
      return {
        organizationId,
        requireTwoPersonAttendance: row?.requireTwoPersonAttendance ?? false,
        updatedAt: row?.updatedAt ?? null,
      };
    });
  }
}

/**
 * `PUT /organizations/{organizationId}/viewing-settings`. An administrator,
 * in person (TRK-007). Requiring two attendees applies from the next
 * confirmation: a viewing already confirmed keeps the attendees it has.
 */
@Injectable()
export class UpdateViewingSettingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly reader: ViewingSettingsReader,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: { requireTwoPersonAttendance: boolean },
  ): Promise<ViewingSettings> {
    return this.dataSource.transaction(async (manager) => {
      const scope = OrganizationScope.ofSubject(subject);
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ViewingSettingsUpdate, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      const now = this.clock.now();
      const narrowed = scope.narrowTo(organizationId);
      const existing = await ViewingTables.settings.findOne(manager, narrowed, {});
      if (existing) {
        await ViewingTables.settings.update(
          manager,
          narrowed,
          {},
          { ...input, updatedAt: now, updatedBy: actor.userId },
        );
      } else {
        await ViewingTables.settings.insert(manager, narrowed, {
          organizationId,
          ...input,
          updatedAt: now,
          updatedBy: actor.userId,
        });
      }
      await this.audit.record(
        {
          action: AuditAction.ViewingSettingsChanged,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'organization',
          targetId: organizationId,
          metadata: { requireTwoPersonAttendance: input.requireTwoPersonAttendance },
        },
        manager,
      );
      return this.reader.of(manager, organizationId);
    });
  }
}
