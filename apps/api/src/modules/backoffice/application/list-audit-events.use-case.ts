import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { AuditEventsQuery, CursorPage } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AuditTrail, type AuditEventEntity } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { AccountDirectory } from '@/modules/identity/public';

export interface NamedAuditEvent {
  readonly event: AuditEventEntity;
  readonly actorName: string | null;
}

/** `GET /admin/audit-events`. ADM-004. */
@Injectable()
export class ListAuditEventsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly trail: AuditTrail,
    private readonly accounts: AccountDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    query: AuditEventsQuery,
  ): Promise<CursorPage<NamedAuditEvent>> {
    this.authorization.ensure(subject, Action.AuditEventRead, { type: 'platform_setting' });
    const manager = this.dataSource.manager;
    const page = await this.trail.page(manager, query);
    const names = await this.accounts.displayNamesOf(
      manager,
      page.items.flatMap((event) => event.actorId ?? []),
    );
    return {
      items: page.items.map((event) => ({
        event,
        actorName: event.actorId === null ? null : (names.get(event.actorId) ?? null),
      })),
      pageInfo: page.pageInfo,
    };
  }
}
