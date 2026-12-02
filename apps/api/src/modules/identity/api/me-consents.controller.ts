import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  ConsentRecordView,
  ConsentStateResponse,
  CursorPage,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { GetConsentStateUseCase } from '../application/consent/get-consent-state.use-case';
import { ListConsentRecordsUseCase } from '../application/consent/list-consent-records.use-case';
import { RecordConsentDecisionUseCase } from '../application/consent/record-consent-decision.use-case';
import {
  ConsentDecisionRequestDto,
  ConsentRecordPageDto,
  ConsentRecordViewDto,
  ConsentStateResponseDto,
} from './dto/consent.dto';
import { presentConsentRecord, presentConsentState } from './presenters';

@ApiTags('Consent')
@ApiSession()
@Controller('me')
export class MeConsentsController {
  constructor(
    private readonly getConsentState: GetConsentStateUseCase,
    private readonly listConsentRecords: ListConsentRecordsUseCase,
    private readonly recordConsentDecision: RecordConsentDecisionUseCase,
  ) {}

  @Get('consents')
  @ApiOperation({
    summary: 'Where you stand on each purpose',
    description:
      'Your latest decision on the terms, the privacy notice and each kind of marketing, the version in force, ' +
      'and whether it can be withdrawn here. Location sharing is agreed per viewing and is not listed.',
  })
  @ApiOkResponse({ type: ConsentStateResponseDto })
  async state(@CurrentUser() subject: UserSubject): Promise<ConsentStateResponse> {
    return presentConsentState(await this.getConsentState.execute(subject));
  }

  @Get('consent-records')
  @ApiOperation({
    summary: 'Every consent decision you have made',
    description: 'Newest first, exactly as recorded. Records are never edited. Cursor paginated.',
  })
  @ApiOkResponse({ type: ConsentRecordPageDto })
  @ApiErrors([422, 'Invalid cursor or limit'])
  async history(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ConsentRecordView>> {
    const page = await this.listConsentRecords.execute(subject, query);
    return { items: page.items.map(presentConsentRecord), pageInfo: { ...page.pageInfo } };
  }

  @Post('consent-records')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record a consent decision',
    description:
      'Grant or withdraw marketing by email or SMS, or accept the version in force of the terms or the privacy ' +
      'notice. Each decision is a new record beside the earlier ones; withdrawing marketing leaves the account ' +
      'untouched. The terms and the privacy notice cannot be withdrawn here: they end with the account.',
  })
  @ApiCreatedResponse({ type: ConsentRecordViewDto })
  @ApiErrors([
    422,
    'VALIDATION_FAILED: an unknown or account-wide location purpose, withdrawing the terms or privacy notice, or a notice version not in force',
  ])
  async record(
    @CurrentUser() subject: UserSubject,
    @Body() body: ConsentDecisionRequestDto,
  ): Promise<ConsentRecordView> {
    return presentConsentRecord(await this.recordConsentDecision.execute(subject, body));
  }
}
