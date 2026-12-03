import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import {
  PayoutSchedule,
  PlatformRole,
  asIsoDateTime,
  type CommercialTermsView,
  type CursorPage,
  type IsoDateTime,
  type SetCommercialTermsRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn, IsInt, Max, Min } from 'class-validator';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  ListCommercialTermsUseCase,
  SetCommercialTermsUseCase,
} from '../application/commercial-terms/commercial-terms.use-cases';
import type { CommercialTermsEntity } from '../infrastructure/organization.entities';

export class SetCommercialTermsRequestDto implements SetCommercialTermsRequest {
  @ApiProperty({
    example: 1000,
    minimum: 0,
    maximum: 10_000,
    description: 'Basis points: 1000 is 10%.',
  })
  @IsInt()
  @Min(0)
  @Max(10_000)
  commissionRateBasisPoints!: number;

  @ApiProperty({ enum: Object.values(PayoutSchedule) })
  @IsIn(Object.values(PayoutSchedule))
  payoutSchedule!: PayoutSchedule;
}

export class CommercialTermsViewDto implements CommercialTermsView {
  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ example: 2 })
  version!: number;

  @ApiProperty({ example: 1000 })
  commissionRateBasisPoints!: number;

  @ApiProperty({ enum: Object.values(PayoutSchedule) })
  payoutSchedule!: PayoutSchedule;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  effectiveFrom!: IsoDateTime;
}

export class CommercialTermsPageDto implements CursorPage<CommercialTermsView> {
  @ApiProperty({ type: [CommercialTermsViewDto] })
  items!: CommercialTermsViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

function present(terms: CommercialTermsEntity): CommercialTermsView {
  return {
    organizationId: terms.organizationId as Uuid,
    version: terms.version,
    commissionRateBasisPoints: terms.commissionRateBasisPoints,
    payoutSchedule: terms.payoutSchedule,
    effectiveFrom: asIsoDateTime(terms.effectiveFrom),
  };
}

/** An organization's commercial terms with the platform. ORG-024 to ORG-027. */
@ApiTags('Organizations')
@ApiSession()
@Controller()
export class CommercialTermsController {
  constructor(
    private readonly setTerms: SetCommercialTermsUseCase,
    private readonly listTerms: ListCommercialTermsUseCase,
  ) {}

  @Post('admin/organizations/:organizationId/commercial-terms')
  @HttpCode(HttpStatus.CREATED)
  @Roles(PlatformRole.Administrator, PlatformRole.FinanceOperator)
  @ApiOperation({
    summary: 'Set an organization’s commercial terms',
    description:
      'Platform administrators and finance operators. A new version, effective now; earlier versions are never ' +
      'edited, so the terms in force at any past instant can be read back for settlement.',
  })
  @ApiCreatedResponse({ type: CommercialTermsViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN without the role; MFA_ENROLMENT_REQUIRED in a password-only session'],
    [404, 'No such organization'],
    [422, 'organizationId is not a UUID, or terms out of range'],
  )
  async set(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: SetCommercialTermsRequestDto,
  ): Promise<CommercialTermsView> {
    return present(await this.setTerms.execute(subject, organizationId, body));
  }

  @Get('organizations/:organizationId/commercial-terms')
  @ApiOperation({
    summary: 'An organization’s commercial terms',
    description:
      'Every version, newest first: the first is in force. Its administrators and finance members, and platform ' +
      'administrators and finance operators. Cursor paginated.',
  })
  @ApiOkResponse({ type: CommercialTermsPageDto })
  @ApiErrors(
    [403, 'FORBIDDEN: a member without the administrator or finance role'],
    [404, 'No such organization, or not yours'],
    [422, 'organizationId is not a UUID, or an invalid cursor or limit'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<CommercialTermsView>> {
    const page = await this.listTerms.execute(subject, organizationId, query);
    return { items: page.items.map(present), pageInfo: { ...page.pageInfo } };
  }
}
