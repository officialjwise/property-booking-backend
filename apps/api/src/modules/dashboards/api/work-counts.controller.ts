import { Controller, Get, Param } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  MyWorkCounts,
  OrganizationWorkCounts,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  MyWorkCountsUseCase,
  OrganizationWorkCountsUseCase,
} from '../application/work-counts.use-cases';
import { MyWorkCountsDto, OrganizationWorkCountsDto } from './work-counts.dto';

/**
 * The numbers on a dashboard's tabs and sidebar badges, read now and never
 * cached. Each count is the rows its list shows, to whoever may list them.
 */
@ApiTags('Dashboards')
@ApiSession()
@Controller()
export class WorkCountsController {
  constructor(
    private readonly organizationCounts: OrganizationWorkCountsUseCase,
    private readonly myCounts: MyWorkCountsUseCase,
  ) {}

  @Get('organizations/:organizationId/work-counts')
  @ApiOperation({
    summary: 'An organization’s tab and badge counts',
    description:
      'Reservations and listings by status, unread conversations, new leads, viewings to confirm and offers to ' +
      'answer, from one snapshot. Members and staff who may read the organization; a count is null when the ' +
      'caller may not list what it counts. Ask again after a change: nothing pushes these.',
  })
  @ApiOkResponse({ type: OrganizationWorkCountsDto })
  @ApiErrors(
    [404, 'No such organization, or you are not a member of it'],
    [422, 'organizationId is not a UUID'],
  )
  async organization(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<OrganizationWorkCounts> {
    return this.organizationCounts.execute(subject, organizationId);
  }

  @Get('me/work-counts')
  @ApiOperation({
    summary: 'Your tab and badge counts',
    description:
      'Your reservations by status, unread conversations, offers and viewing times waiting for your answer, ' +
      'and unread notifications. Ask again after a change: nothing pushes these.',
  })
  @ApiOkResponse({ type: MyWorkCountsDto })
  @ApiErrors()
  async mine(@CurrentUser() subject: UserSubject): Promise<MyWorkCounts> {
    return this.myCounts.execute(subject);
  }
}
