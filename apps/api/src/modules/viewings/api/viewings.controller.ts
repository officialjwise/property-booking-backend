import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  CursorPage,
  TravelStatusEventView,
  ViewingAssignmentView,
  ViewingSettingsView,
  ViewingView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  ListTravelStatusesUseCase,
  RecordTravelStatusUseCase,
} from '../application/travel.use-cases';
import {
  GetViewingSettingsUseCase,
  UpdateViewingSettingsUseCase,
} from '../application/viewing-settings.use-cases';
import {
  AssignViewingUseCase,
  CancelViewingUseCase,
  CompleteViewingUseCase,
  ConfirmViewingUseCase,
  CreateViewingUseCase,
  GetViewingUseCase,
  ListViewingAssignmentsUseCase,
  ListViewingsUseCase,
  ProposeViewingTimeUseCase,
  RequestViewingUseCase,
  UpdateViewingUseCase,
} from '../application/viewing.use-cases';
import {
  presentAssignment,
  presentTravel,
  presentViewing,
  presentViewingSettings,
} from './presenters';
import {
  AssignViewingRequestDto,
  CancelViewingRequestDto,
  CompleteViewingRequestDto,
  CreateViewingRequestDto,
  ListViewingsQueryDto,
  MyViewingsQueryDto,
  ProposeViewingRequestDto,
  RecordTravelStatusRequestDto,
  RequestViewingRequestDto,
  TravelStatusEventPageDto,
  TravelStatusEventViewDto,
  UpdateViewingRequestDto,
  UpdateViewingSettingsRequestDto,
  ViewingAssignmentPageDto,
  ViewingClockQueryDto,
  ViewingPageDto,
  ViewingSettingsViewDto,
  ViewingViewDto,
} from './viewing.dto';

const VIEWING_CONCEALED = [404, 'No such viewing, or you are on neither side of it'] as const;
const STATE = [409, 'VIEWING_STATE_INVALID: not possible in the viewing’s current state'] as const;
const CLASH = [409, 'ATTENDEE_UNAVAILABLE: someone named already attends a viewing then'] as const;
const INELIGIBLE = [
  422,
  'ASSIGNEE_NOT_ELIGIBLE with `unmetConditions`; VALIDATION_FAILED, including a time the property’s clock skips or shows twice, or one in the past',
] as const;

/**
 * Viewings: an appointment to see a property. TRK-001 to TRK-015. A viewing
 * is an appointment and nothing more: it sets nothing aside and involves no
 * money (TRK-004). Times are wall-clock times on the property's clock.
 */
@ApiTags('Viewings')
@ApiSession()
@Controller()
export class ViewingsController {
  constructor(
    private readonly requestViewing: RequestViewingUseCase,
    private readonly createViewing: CreateViewingUseCase,
    private readonly getViewing: GetViewingUseCase,
    private readonly listViewings: ListViewingsUseCase,
    private readonly updateViewing: UpdateViewingUseCase,
    private readonly proposeTime: ProposeViewingTimeUseCase,
    private readonly confirmViewing: ConfirmViewingUseCase,
    private readonly cancelViewing: CancelViewingUseCase,
    private readonly completeViewing: CompleteViewingUseCase,
    private readonly assignViewing: AssignViewingUseCase,
    private readonly listAssignments: ListViewingAssignmentsUseCase,
    private readonly recordTravel: RecordTravelStatusUseCase,
    private readonly listTravel: ListTravelStatusesUseCase,
    private readonly getSettings: GetViewingSettingsUseCase,
    private readonly updateSettings: UpdateViewingSettingsUseCase,
  ) {}

  @Post('viewing-requests')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ask to see a listing',
    description:
      'By the person who has enquired about it, at a time on the property’s clock. The organization confirms the ' +
      'time or proposes another. One open viewing per enquiry: propose a new time on it rather than asking again.',
  })
  @ApiCreatedResponse({ type: ViewingViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN for a member of the listing’s organization or while impersonating'],
    [404, 'LISTING_NOT_PUBLISHED: no such published listing'],
    [409, 'ENQUIRY_REQUIRED; VIEWING_STATE_INVALID when a viewing is already open'],
    [
      422,
      'VALIDATION_FAILED, including a time the property’s clock skips or shows twice, or one in the past',
    ],
  )
  async request(
    @CurrentUser() subject: UserSubject,
    @Body() body: RequestViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(await this.requestViewing.execute(subject, body));
  }

  @Post('leads/:leadId/viewings')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Propose a viewing on a lead',
    description:
      'An administrator or agent proposes a time for the person to confirm, optionally naming who attends. Each ' +
      'must be eligible and free then: the database refuses anyone already attending a viewing at that time.',
  })
  @ApiCreatedResponse({ type: ViewingViewDto })
  @ApiErrors(
    [404, 'No such lead, or not your organization’s; LISTING_NOT_PUBLISHED'],
    [
      409,
      'LEAD_STATE_INVALID; VIEWING_STATE_INVALID when a viewing is already open; ATTENDEE_UNAVAILABLE',
    ],
    INELIGIBLE,
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Param('leadId', uuidParam('leadId')) leadId: string,
    @Body() body: CreateViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(
      await this.createViewing.execute(subject, leadId, {
        localStart: body.localStart,
        durationMinutes: body.durationMinutes,
        assigneeUserId: body.assigneeUserId ?? null,
        secondAttendeeUserId: body.secondAttendeeUserId ?? null,
        accompanied: body.accompanied ?? true,
        safetyNote: body.safetyNote ?? null,
      }),
    );
  }

  @Get('me/viewings')
  @ApiOperation({
    summary: 'My viewings',
    description: 'In the order they happen. Cursor paginated. Filter by status, several at once.',
  })
  @ApiOkResponse({ type: ViewingPageDto })
  @ApiErrors([422, 'An unknown status, or an invalid cursor, limit or time zone'])
  async mine(
    @CurrentUser() subject: UserSubject,
    @Query() query: MyViewingsQueryDto,
  ): Promise<CursorPage<ViewingView>> {
    const page = await this.listViewings.mine(subject, query);
    return {
      items: page.items.map((record) => presentViewing(record, query.timeZone)),
      pageInfo: { ...page.pageInfo },
    };
  }

  @Get('organizations/:organizationId/viewings')
  @ApiOperation({
    summary: 'An organization’s viewings',
    description:
      'In the order they happen, by status, attendee or period if asked. Cursor paginated.',
  })
  @ApiOkResponse({ type: ViewingPageDto })
  @ApiErrors(
    [404, 'Not a member of that organization'],
    [422, 'A malformed filter, cursor or limit'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: ListViewingsQueryDto,
  ): Promise<CursorPage<ViewingView>> {
    const page = await this.listViewings.forOrganization(subject, organizationId, {
      ...query,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
    });
    return {
      items: page.items.map((record) => presentViewing(record, query.timeZone)),
      pageInfo: { ...page.pageInfo },
    };
  }

  @Get('viewings/:viewingId')
  @ApiOperation({
    summary: 'A viewing',
    description: 'Its slot on the property’s clock, and on yours too when `timeZone` is given.',
  })
  @ApiOkResponse({ type: ViewingViewDto })
  @ApiErrors(VIEWING_CONCEALED, [422, 'viewingId is not a UUID, or timeZone is not an IANA zone'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Query() query: ViewingClockQueryDto,
  ): Promise<ViewingView> {
    return presentViewing(await this.getViewing.execute(subject, viewingId), query.timeZone);
  }

  @Patch('viewings/:viewingId')
  @ApiOperation({
    summary: 'Change the organization’s arrangements',
    description: 'Accompanied, and the safety note.',
  })
  @ApiOkResponse({ type: ViewingViewDto })
  @ApiErrors(VIEWING_CONCEALED, [403, 'Not an administrator or agent, or impersonating'], STATE)
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Body() body: UpdateViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(await this.updateViewing.execute(subject, viewingId, body));
  }

  @Post('viewings/:viewingId/proposals')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Suggest a different time',
    description:
      'Either side, until the attendee is on the way. The other side confirms it. A confirmed viewing moved this ' +
      'way needs confirming again; live tracking on the old time ends.',
  })
  @ApiCreatedResponse({ type: ViewingViewDto })
  @ApiErrors(VIEWING_CONCEALED, STATE, CLASH, INELIGIBLE)
  async propose(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Body() body: ProposeViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(await this.proposeTime.execute(subject, viewingId, body));
  }

  @Post('viewings/:viewingId/confirmations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Confirm the time',
    description:
      'By the side that did not suggest it. Someone eligible must be assigned, and a second attendee where the ' +
      'organization requires two. Releases the precise address to the person viewing.',
  })
  @ApiCreatedResponse({ type: ViewingViewDto })
  @ApiErrors(VIEWING_CONCEALED, STATE, INELIGIBLE)
  async confirm(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
  ): Promise<ViewingView> {
    return presentViewing(await this.confirmViewing.execute(subject, viewingId));
  }

  @Post('viewings/:viewingId/cancellations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Cancel a viewing',
    description:
      'Either side, with a reason, before it is over. Attendees are freed; live tracking ends.',
  })
  @ApiCreatedResponse({ type: ViewingViewDto })
  @ApiErrors(VIEWING_CONCEALED, STATE, [422, 'VALIDATION_FAILED'])
  async cancel(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Body() body: CancelViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(
      await this.cancelViewing.execute(subject, viewingId, {
        reason: body.reason,
        note: body.note ?? null,
      }),
    );
  }

  @Post('viewings/:viewingId/completions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record how a viewing ended',
    description: 'Completed, or the person did not come. After it has started. Live tracking ends.',
  })
  @ApiCreatedResponse({ type: ViewingViewDto })
  @ApiErrors(VIEWING_CONCEALED, [403, 'Not an administrator or agent, or impersonating'], STATE)
  async complete(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Body() body: CompleteViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(await this.completeViewing.execute(subject, viewingId, body.outcome));
  }

  @Put('viewings/:viewingId/assignment')
  @ApiOperation({
    summary: 'Name who attends',
    description:
      'Replaces whoever did; every assignment is kept. Each must be eligible now and free for the slot. ' +
      'Replacing the assignee ends any live tracking they were sharing.',
  })
  @ApiOkResponse({ type: ViewingViewDto })
  @ApiErrors(
    VIEWING_CONCEALED,
    [403, 'Not an administrator or agent, or impersonating'],
    STATE,
    CLASH,
    INELIGIBLE,
  )
  async assign(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Body() body: AssignViewingRequestDto,
  ): Promise<ViewingView> {
    return presentViewing(
      await this.assignViewing.execute(subject, viewingId, {
        assigneeUserId: body.assigneeUserId,
        secondAttendeeUserId: body.secondAttendeeUserId ?? null,
      }),
    );
  }

  @Get('viewings/:viewingId/assignments')
  @ApiOperation({
    summary: 'Everyone ever assigned',
    description: 'Oldest first. Cursor paginated.',
  })
  @ApiOkResponse({ type: ViewingAssignmentPageDto })
  @ApiErrors(VIEWING_CONCEALED, [422, 'An invalid cursor or limit'])
  async assignments(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ViewingAssignmentView>> {
    const page = await this.listAssignments.execute(subject, viewingId, query);
    return { items: page.items.map(presentAssignment), pageInfo: { ...page.pageInfo } };
  }

  @Post('viewings/:viewingId/travel-statuses')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Say where you are in getting there',
    description:
      'By whoever attends, by hand, at any time, with or without live tracking. Never inferred from a position. ' +
      'Moves the viewing forward, never back.',
  })
  @ApiCreatedResponse({ type: TravelStatusEventViewDto })
  @ApiErrors(
    VIEWING_CONCEALED,
    [403, 'Not an attendee or administrator, or impersonating'],
    STATE,
    [422, 'VALIDATION_FAILED'],
  )
  async recordTravelStatus(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Body() body: RecordTravelStatusRequestDto,
  ): Promise<TravelStatusEventView> {
    return presentTravel(
      await this.recordTravel.execute(subject, viewingId, {
        status: body.status,
        minutesLate: body.minutesLate ?? null,
        note: body.note ?? null,
        geofenceConfirmed: body.geofenceConfirmed ?? null,
      }),
    );
  }

  @Get('viewings/:viewingId/travel-statuses')
  @ApiOperation({
    summary: 'Travel so far',
    description: 'Oldest first. Both sides. Cursor paginated.',
  })
  @ApiOkResponse({ type: TravelStatusEventPageDto })
  @ApiErrors(VIEWING_CONCEALED, [422, 'An invalid cursor or limit'])
  async travelStatuses(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<TravelStatusEventView>> {
    const page = await this.listTravel.execute(subject, viewingId, query);
    return { items: page.items.map(presentTravel), pageInfo: { ...page.pageInfo } };
  }

  @Get('organizations/:organizationId/viewing-settings')
  @ApiOperation({ summary: 'An organization’s viewing rules' })
  @ApiOkResponse({ type: ViewingSettingsViewDto })
  @ApiErrors([404, 'Not a member of that organization'])
  async settings(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
  ): Promise<ViewingSettingsView> {
    return presentViewingSettings(await this.getSettings.execute(subject, organizationId));
  }

  @Put('organizations/:organizationId/viewing-settings')
  @ApiOperation({
    summary: 'Set the organization’s viewing rules',
    description:
      'An administrator, in person. Two-person attendance applies from the next confirmation.',
  })
  @ApiOkResponse({ type: ViewingSettingsViewDto })
  @ApiErrors(
    [403, 'Not an administrator, or impersonating'],
    [404, 'Not a member of that organization'],
  )
  async putSettings(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: UpdateViewingSettingsRequestDto,
  ): Promise<ViewingSettingsView> {
    return presentViewingSettings(await this.updateSettings.execute(subject, organizationId, body));
  }
}
