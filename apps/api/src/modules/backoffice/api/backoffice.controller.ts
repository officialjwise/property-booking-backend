import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  PlatformRole,
  asIsoDateTime,
  asUuid,
  type AuditEventView,
  type CursorPage,
  type PlatformOverviewView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  ListAuditEventsUseCase,
  type NamedAuditEvent,
} from '../application/list-audit-events.use-case';
import { PlatformOverviewUseCase } from '../application/platform-overview.use-case';
import { AuditEventPageDto, AuditEventsQueryDto, PlatformOverviewViewDto } from './backoffice.dto';

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/** An entry as an administrator reads it: never the caller's address, nor the free-form details. */
function presentAuditEvent({ event, actorName }: NamedAuditEvent): AuditEventView {
  const id = (value: string | null) => (value === null ? null : asUuid(value));
  const recorded = event.metadata.reason;
  return {
    id: asUuid(event.id),
    occurredAt: asIsoDateTime(event.occurredAt),
    action: event.action,
    actor: {
      type: event.actorType,
      id: id(event.actorId),
      displayName: actorName,
      role: event.actorRole,
    },
    impersonatorId: id(event.impersonatorId),
    organizationId: id(event.organizationId),
    target: { type: event.targetType, id: event.targetId },
    // Some actions, a suspension among them, record why in their details.
    reason: event.reason ?? (typeof recorded === 'string' ? recorded : null),
    correlationId: event.correlationId,
  };
}

/** Staff looking across the platform. Read only. ADM-004, ADM-008, ADM-033. */
@ApiTags('Administration')
@ApiSession()
@Controller('admin')
export class BackOfficeController {
  constructor(
    private readonly overview: PlatformOverviewUseCase,
    private readonly auditEvents: ListAuditEventsUseCase,
  ) {}

  @Get('overview')
  @Roles(...Object.values(PlatformRole))
  @ApiOperation({
    summary: 'The platform at a glance',
    description:
      'How many people, organizations, listings and reservations there are in each state, and what waits in each ' +
      'staff queue and since when, all as of one instant. Counts only, naming no one, so any staff role may read ' +
      'it, the read-only analyst included. Money is not here: see the revenue report.',
  })
  @ApiOkResponse({ type: PlatformOverviewViewDto })
  @ApiErrors(STAFF_REFUSALS)
  getOverview(@CurrentUser() subject: UserSubject): Promise<PlatformOverviewView> {
    return this.overview.execute(subject);
  }

  @Get('audit-events')
  @Roles(PlatformRole.Administrator)
  @ApiOperation({
    summary: 'The audit trail',
    description:
      'Who did what, to what, when and why, newest first, by action, person, organization, target or time. Cursor ' +
      'paginated. Nobody can change or delete an entry. Platform administrators only.',
  })
  @ApiOkResponse({ type: AuditEventPageDto })
  @ApiErrors(STAFF_REFUSALS, [422, 'An unknown filter, an invalid id or instant, or a bad cursor'])
  async listAuditEvents(
    @CurrentUser() subject: UserSubject,
    @Query() query: AuditEventsQueryDto,
  ): Promise<CursorPage<AuditEventView>> {
    const page = await this.auditEvents.execute(subject, query);
    return { items: page.items.map(presentAuditEvent), pageInfo: { ...page.pageInfo } };
  }
}
