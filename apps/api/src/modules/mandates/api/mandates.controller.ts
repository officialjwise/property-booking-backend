import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CommissionBasis,
  asCurrencyCode,
  asIsoDateTime,
  type CommissionTerms,
  type CursorPage,
  type EligibilityView,
  type IsoDateTime,
  type MandateVersionView,
  type MandateView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  CheckPublishingEligibilityUseCase,
  type Eligibility,
} from '../application/authority.queries';
import {
  AcceptMandateUseCase,
  GetMandateUseCase,
  GrantMandateUseCase,
  ListMandateVersionsUseCase,
  ListMandatesUseCase,
  ReviseMandateUseCase,
  RevokeMandateUseCase,
  type MandateRecord,
} from '../application/mandate.use-cases';
import type { MandateVersionEntity } from '../infrastructure/mandate.entities';
import {
  EligibilityQueryDto,
  EligibilityViewDto,
  GrantMandateRequestDto,
  ListMandatesQueryDto,
  MandatePageDto,
  MandateVersionPageDto,
  MandateViewDto,
  ReviseMandateRequestDto,
  RevokeMandateRequestDto,
  type CommissionTermsDto,
} from './mandate.dto';

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

function commissionOf(version: MandateVersionEntity): CommissionTerms {
  return version.commissionBasis === CommissionBasis.Percentage
    ? { basis: CommissionBasis.Percentage, rateBasisPoints: version.commissionRateBasisPoints ?? 0 }
    : {
        basis: CommissionBasis.FixedAmount,
        amount: {
          amountMinor: Number(version.commissionAmountMinor),
          currency: asCurrencyCode(version.commissionCurrency ?? ''),
        },
      };
}

function presentVersion(version: MandateVersionEntity): MandateVersionView {
  return {
    version: version.version,
    startsAt: asIsoDateTime(version.startsAt),
    endsAt: asIsoDateTime(version.endsAt),
    commission: commissionOf(version),
    effectiveFrom: asIsoDateTime(version.effectiveFrom),
    createdAt: asIsoDateTime(version.createdAt),
  };
}

function presentMandate(record: MandateRecord): MandateView {
  const { mandate } = record;
  return {
    id: uuid(mandate.id),
    grantingOrganizationId: uuid(mandate.grantingOrganizationId),
    receivingOrganizationId: uuid(mandate.receivingOrganizationId),
    propertyIds: [...new Set(record.coverages.map((coverage) => coverage.propertyId))].map(uuid),
    intents: [...new Set(record.coverages.map((coverage) => coverage.intent))],
    isExclusive: mandate.isExclusive,
    status: mandate.status,
    current: presentVersion(record.current),
    grantedAt: asIsoDateTime(mandate.grantedAt),
    acceptedAt: instant(mandate.acceptedAt),
    revokedAt: instant(mandate.revokedAt),
    revocationReason: mandate.revocationReason,
    expiredAt: instant(mandate.expiredAt),
  };
}

function toTerms(dto: CommissionTermsDto): CommissionTerms {
  return {
    basis: dto.basis,
    ...(dto.rateBasisPoints !== undefined ? { rateBasisPoints: dto.rateBasisPoints } : {}),
    ...(dto.amount
      ? {
          amount: {
            amountMinor: dto.amount.amountMinor,
            currency: asCurrencyCode(dto.amount.currency),
          },
        }
      : {}),
  };
}

const CONCEALED = [404, 'No such mandate, or your organization is not a party to it'] as const;

/** Mandates: the only authority over a property its holder does not own. ORG-016 to ORG-023. */
@ApiTags('Mandates')
@ApiSession()
@Controller('mandates')
export class MandatesController {
  constructor(
    private readonly grantMandate: GrantMandateUseCase,
    private readonly getMandate: GetMandateUseCase,
    private readonly listMandates: ListMandatesUseCase,
    private readonly acceptMandate: AcceptMandateUseCase,
    private readonly reviseMandate: ReviseMandateUseCase,
    private readonly listVersions: ListMandateVersionsUseCase,
    private readonly revokeMandate: RevokeMandateUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Offer a mandate',
    description:
      'An administrator of the owning organization, over properties it owns. It confers no authority until the ' +
      'receiving organization accepts it. A live mandate overlapping an exclusive one for the same property and ' +
      'intent is refused with EXCLUSIVE_MANDATE_CONFLICT, naming each conflict.',
  })
  @ApiCreatedResponse({ type: MandateViewDto })
  @ApiErrors(
    [
      403,
      'FORBIDDEN: not an administrator of the granting organization; ORGANIZATION_INACTIVE when a party is suspended or closed',
    ],
    [404, 'No such granting or receiving organization, or not yours'],
    [409, 'EXCLUSIVE_MANDATE_CONFLICT'],
    [
      422,
      'VALIDATION_FAILED, including a property the grantor does not own, a period that ends before it starts, or malformed commission',
    ],
  )
  async grant(
    @CurrentUser() subject: UserSubject,
    @Body() body: GrantMandateRequestDto,
  ): Promise<MandateView> {
    return presentMandate(
      await this.grantMandate.execute(subject, {
        grantingOrganizationId: body.grantingOrganizationId,
        receivingOrganizationId: body.receivingOrganizationId,
        propertyIds: body.propertyIds,
        intents: body.intents,
        isExclusive: body.isExclusive,
        startsAt: new Date(body.startsAt),
        endsAt: new Date(body.endsAt),
        commission: toTerms(body.commission),
      }),
    );
  }

  @Get()
  @ApiOperation({
    summary: 'An organization’s mandates',
    description:
      'Those it granted and those it holds, newest first. Members only. Cursor paginated.',
  })
  @ApiOkResponse({ type: MandatePageDto })
  @ApiErrors(
    [404, 'You are not a member of that organization'],
    [422, 'organizationId missing or malformed, or an invalid cursor or limit'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: ListMandatesQueryDto,
  ): Promise<CursorPage<MandateView>> {
    const { organizationId, ...page } = query;
    const result = await this.listMandates.execute(subject, organizationId, page);
    return { items: result.items.map(presentMandate), pageInfo: { ...result.pageInfo } };
  }

  @Get(':mandateId')
  @ApiOperation({
    summary: 'A mandate',
    description: 'Both parties may read it, with the terms in force now.',
  })
  @ApiOkResponse({ type: MandateViewDto })
  @ApiErrors(CONCEALED, [422, 'mandateId is not a UUID'])
  async read(
    @CurrentUser() subject: UserSubject,
    @Param('mandateId', uuidParam('mandateId')) mandateId: string,
  ): Promise<MandateView> {
    return presentMandate(await this.getMandate.execute(subject, mandateId));
  }

  @Post(':mandateId/acceptances')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Accept a mandate',
    description:
      'An administrator of the receiving organization. From now, within its period, it confers authority.',
  })
  @ApiCreatedResponse({ type: MandateViewDto })
  @ApiErrors(
    CONCEALED,
    [
      403,
      'FORBIDDEN: a party, but not an administrator of the receiving organization; MANDATE_EXPIRED when its period has ended',
    ],
    [409, 'MANDATE_STATE_INVALID: not an open offer'],
    [422, 'mandateId is not a UUID'],
  )
  async accept(
    @CurrentUser() subject: UserSubject,
    @Param('mandateId', uuidParam('mandateId')) mandateId: string,
  ): Promise<MandateView> {
    return presentMandate(await this.acceptMandate.execute(subject, mandateId));
  }

  @Post(':mandateId/versions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Change a mandate’s terms',
    description:
      'An administrator of the granting organization. A new version, effective now; earlier versions are kept ' +
      'unchanged, so the terms in force on any past date can be read back.',
  })
  @ApiCreatedResponse({ type: MandateViewDto })
  @ApiErrors(
    CONCEALED,
    [403, 'FORBIDDEN: a party, but not an administrator of the granting organization'],
    [
      409,
      'MANDATE_STATE_INVALID: no longer live; EXCLUSIVE_MANDATE_CONFLICT when a longer period would overlap',
    ],
    [422, 'VALIDATION_FAILED'],
  )
  async revise(
    @CurrentUser() subject: UserSubject,
    @Param('mandateId', uuidParam('mandateId')) mandateId: string,
    @Body() body: ReviseMandateRequestDto,
  ): Promise<MandateView> {
    return presentMandate(
      await this.reviseMandate.execute(subject, mandateId, {
        ...(body.endsAt ? { endsAt: new Date(body.endsAt) } : {}),
        ...(body.commission ? { commission: toTerms(body.commission) } : {}),
      }),
    );
  }

  @Get(':mandateId/versions')
  @ApiOperation({
    summary: 'Every version of a mandate’s terms',
    description: 'Newest first. Cursor paginated.',
  })
  @ApiOkResponse({ type: MandateVersionPageDto })
  @ApiErrors(CONCEALED, [422, 'mandateId is not a UUID, or an invalid cursor or limit'])
  async versions(
    @CurrentUser() subject: UserSubject,
    @Param('mandateId', uuidParam('mandateId')) mandateId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<MandateVersionView>> {
    const page = await this.listVersions.execute(subject, mandateId, query);
    return { items: page.items.map(presentVersion), pageInfo: { ...page.pageInfo } };
  }

  @Post(':mandateId/revocations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Revoke a mandate',
    description:
      'The owner, at any time, with immediate effect on publishing and viewing authority. What rested on it is ' +
      'withdrawn by reaction to the revocation, within the relay’s bounded delay; the receiving organization is ' +
      'told with the reason. Confirmed bookings and payments are untouched: settlement follows the terms in force ' +
      'when each transaction occurred.',
  })
  @ApiCreatedResponse({ type: MandateViewDto })
  @ApiErrors(
    CONCEALED,
    [403, 'FORBIDDEN: a party, but not an administrator of the granting organization'],
    [409, 'MANDATE_STATE_INVALID: it has already ended'],
    [422, 'mandateId is not a UUID, or the reason is missing'],
  )
  async revoke(
    @CurrentUser() subject: UserSubject,
    @Param('mandateId', uuidParam('mandateId')) mandateId: string,
    @Body() body: RevokeMandateRequestDto,
  ): Promise<MandateView> {
    return presentMandate(await this.revokeMandate.execute(subject, mandateId, body.reason));
  }
}

function presentEligibility(eligibility: Eligibility): EligibilityView {
  return {
    eligible: eligibility.eligible,
    unmetConditions: [...eligibility.unmetConditions],
    authority: eligibility.authority
      ? {
          basis: eligibility.authority.basis,
          mandateId: eligibility.authority.mandateId ? uuid(eligibility.authority.mandateId) : null,
        }
      : null,
    evaluatedAt: asIsoDateTime(eligibility.evaluatedAt),
  };
}

/** Whether an organization may act on a property now. INV-D3. */
@ApiTags('Mandates')
@ApiSession()
@Controller('organizations/:organizationId/publishing-eligibility')
export class EligibilityController {
  constructor(private readonly check: CheckPublishingEligibilityUseCase) {}

  @Get()
  @ApiOperation({
    summary: 'May we publish this property for this intent now?',
    description:
      'For the caller as the publishing agent: the organization is active and verified, the caller’s licence is ' +
      'valid where the market requires one, and ownership or an accepted, in-date mandate covers the property ' +
      'and intent. Every unmet condition is listed. Read at the instant asked. Phase 3’s publish gate adds its own.',
  })
  @ApiOkResponse({ type: EligibilityViewDto })
  @ApiErrors(
    [404, 'You are not a member of that organization'],
    [422, 'Malformed identifiers or intent'],
  )
  async eligibility(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: EligibilityQueryDto,
  ): Promise<EligibilityView> {
    return presentEligibility(
      await this.check.execute(subject, organizationId, query.propertyId, query.intent),
    );
  }
}
