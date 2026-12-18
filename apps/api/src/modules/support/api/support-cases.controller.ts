import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import {
  PlatformRole,
  type CursorPage,
  type SupportCaseEntryView,
  type SupportCaseView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  GetSupportCaseUseCase,
  ListMySupportCasesUseCase,
  ListSupportCaseEntriesUseCase,
  ListSupportCasesUseCase,
  OpenSupportCaseUseCase,
  UpdateSupportCaseUseCase,
  WriteSupportCaseEntryUseCase,
} from '../application/support-cases';
import { presentSupportCase, presentSupportCaseEntry } from './presenters';
import {
  MySupportCasesQueryDto,
  OpenSupportCaseRequestDto,
  SupportCaseEntryPageDto,
  SupportCaseEntryViewDto,
  SupportCaseMessageRequestDto,
  SupportCasePageDto,
  SupportCasesQueryDto,
  SupportCaseViewDto,
  UpdateSupportCaseRequestDto,
} from './support.dto';

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

const page = <Row, Item>(
  result: CursorPage<Row>,
  present: (row: Row) => Item,
): CursorPage<Item> => ({ items: result.items.map(present), pageInfo: { ...result.pageInfo } });

/**
 * Support cases, as the requester and support staff share them (ADM-024).
 * Anyone signed in opens one about something of theirs; to anyone else, a
 * case does not exist.
 */
@ApiTags('Support')
@ApiSession()
@Controller('support-cases')
export class SupportCasesController {
  constructor(
    private readonly openCase: OpenSupportCaseUseCase,
    private readonly getCase: GetSupportCaseUseCase,
    private readonly writeEntry: WriteSupportCaseEntryUseCase,
    private readonly listEntries: ListSupportCaseEntriesUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Open a support case',
    description:
      'ADM-024. About your own account unless `subject` names an organization you belong to, a reservation you ' +
      'made or your organization received, or a warning you were given. To appeal a warning (ADM-022), send ' +
      '`category: appeal` and the warning as the subject; a warning has one open appeal at a time.',
  })
  @ApiCreatedResponse({ type: SupportCaseViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating'],
    [404, 'The subject is not yours, or does not exist'],
    [409, 'The warning already has an appeal open'],
    [422, 'A missing or unknown field, or an appeal that does not name a warning'],
  )
  async open(
    @CurrentUser() subject: UserSubject,
    @Body() body: OpenSupportCaseRequestDto,
  ): Promise<SupportCaseView> {
    return presentSupportCase(
      await this.openCase.execute(subject, {
        category: body.category,
        subject: body.subject && { type: body.subject.type, id: body.subject.id },
        title: body.title,
        message: body.message,
      }),
    );
  }

  @Get(':caseId')
  @ApiOperation({
    summary: 'A support case',
    description: 'Your own, or any case to support staff. Only staff see who on staff has it.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiOkResponse({ type: SupportCaseViewDto })
  @ApiErrors([404, 'No such case, or not yours'], [422, 'caseId is not a UUID'])
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
  ): Promise<SupportCaseView> {
    return presentSupportCase(await this.getCase.execute(subject, caseId));
  }

  @Get(':caseId/entries')
  @ApiOperation({
    summary: 'A support case’s history',
    description:
      'Oldest first, never edited or removed. The requester sees messages and changes of state; support staff ' +
      'also see notes and assignments, and who on staff wrote each entry.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiOkResponse({ type: SupportCaseEntryPageDto })
  @ApiErrors([404, 'No such case, or not yours'], [422, 'caseId is not a UUID, or a bad cursor'])
  async entries(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<SupportCaseEntryView>> {
    return page(await this.listEntries.execute(subject, caseId, query), presentSupportCaseEntry);
  }

  @Post(':caseId/entries')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Write on a support case',
    description:
      'A message from the requester or support staff. `internal: true` writes a note the requester never sees: ' +
      'support staff only, never on their own case. A message from the requester on a case waiting for them, or ' +
      'resolved, opens it again, and carries `details.state: open`.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiCreatedResponse({ type: SupportCaseEntryViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN for a note without the role or on your own case, or while impersonating'],
    [404, 'No such case, or not yours'],
    [422, 'caseId is not a UUID, or the body is missing or too long'],
  )
  async write(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
    @Body() body: SupportCaseMessageRequestDto,
  ): Promise<SupportCaseEntryView> {
    return presentSupportCaseEntry(
      await this.writeEntry.execute(subject, caseId, body.body, body.internal ?? false),
    );
  }
}

/** The signed-in person's own support cases (ADM-024). */
@ApiTags('Support')
@ApiSession()
@Controller('me/support-cases')
export class MySupportCasesController {
  constructor(private readonly listMine: ListMySupportCasesUseCase) {}

  @Get()
  @ApiOperation({ summary: 'My support cases', description: 'Newest first.' })
  @ApiOkResponse({ type: SupportCasePageDto })
  @ApiErrors([422, 'An unknown state, or a bad cursor'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: MySupportCasesQueryDto,
  ): Promise<CursorPage<SupportCaseView>> {
    return page(await this.listMine.execute(subject, query), presentSupportCase);
  }
}

/** Every support case, for the staff who work them (ADM-024). */
@ApiTags('Administration')
@ApiSession()
@Controller('admin/support-cases')
export class AdminSupportCasesController {
  constructor(
    private readonly listCases: ListSupportCasesUseCase,
    private readonly updateCase: UpdateSupportCaseUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Support cases',
    description:
      'Oldest first: the queue. `unassigned=true` lists the cases nobody has. Administrators and support agents.',
  })
  @ApiOkResponse({ type: SupportCasePageDto })
  @ApiErrors(STAFF_REFUSALS, [
    422,
    'An unknown state, category or subject type, a bad id, or a bad cursor',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: SupportCasesQueryDto,
  ): Promise<CursorPage<SupportCaseView>> {
    return page(await this.listCases.execute(subject, query), presentSupportCase);
  }

  @Patch(':caseId')
  @Roles(PlatformRole.Administrator, PlatformRole.SupportAgent)
  @ApiOperation({
    summary: 'Move a support case, or give it to someone',
    description:
      'Administrators and support agents, never on their own case. Each change is an event in the case’s ' +
      'history and a line in the audit trail. `assigneeId: null` takes the case back.',
  })
  @ApiParam({ name: 'caseId', format: 'uuid' })
  @ApiOkResponse({ type: SupportCaseViewDto })
  @ApiErrors(
    [403, `${STAFF_REFUSALS[1]}; FORBIDDEN on your own case`],
    [404, 'No such case'],
    [422, 'An unknown state, or an assignee who is not active support staff, or is the requester'],
  )
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('caseId', uuidParam('caseId')) caseId: string,
    @Body() body: UpdateSupportCaseRequestDto,
  ): Promise<SupportCaseView> {
    return presentSupportCase(
      await this.updateCase.execute(subject, caseId, {
        state: body.state,
        assigneeId: body.assigneeId,
      }),
    );
  }
}
