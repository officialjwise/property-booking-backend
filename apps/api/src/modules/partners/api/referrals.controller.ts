import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import {
  Header,
  type PartnerReferralReport,
  type ReferralArrivalView,
  type ReferralClaimView,
  type ReferralLinkView,
  type ReferralTermsView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import {
  CurrentSubject,
  CurrentUser,
  OptionalSession,
  Public,
  RequireStepUp,
  type Subject,
  type UserSubject,
} from '@/modules/authorization/public';
import { PARTNER_ROUTES } from '../application/partner-support';
import {
  ApproveReferralTermsUseCase,
  ClaimReferralArrivalUseCase,
  GetPartnerReferralReportUseCase,
  IssueReferralLinkUseCase,
  RecordReferralArrivalUseCase,
} from '../application/referral.use-cases';
import { PartnerSurface } from './partner-surface.guard';
import {
  ApproveReferralTermsRequestDto,
  ClaimReferralArrivalRequestDto,
  IssueReferralLinkRequestDto,
  PartnerReferralReportDto,
  RecordReferralArrivalRequestDto,
  ReferralArrivalViewDto,
  ReferralClaimViewDto,
  ReferralLinkViewDto,
  ReferralReportQueryDto,
  ReferralTermsViewDto,
} from './referrals.dto';

const INVALID = [422, 'VALIDATION_FAILED'] as const;
const TRACKING_OFF = [
  403,
  'FEATURE_DISABLED while referral tracking is switched off ([GATE-DPIA])',
] as const;
const ADMIN_IN_PERSON = [
  403,
  'FORBIDDEN for anyone but a platform administrator in person; STEP_UP_REQUIRED when the last re-authentication is more than five minutes old; FEATURE_DISABLED while referral tracking is off',
] as const;
const NO_PARTNER = [404, 'NOT_FOUND: no such partner'] as const;

/**
 * A partner's referral terms and signed links (PRT-015, PRT-016, PRT-019).
 * Platform administrators only, in person, freshly re-authenticated, and
 * audited, as every other partner change is.
 */
@ApiTags('Partners')
@ApiSession()
@Controller('admin/partners/:partnerId')
export class ReferralsAdminController {
  constructor(
    private readonly approveTerms: ApproveReferralTermsUseCase,
    private readonly issueLink: IssueReferralLinkUseCase,
  ) {}

  @Post('referral-terms')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Record what a partner’s agreement counts as a conversion',
    description:
      'PRT-019: an enquiry, a confirmed viewing or an accepted reservation. A new version, in force from ' +
      'now; earlier versions stay, and each credit records the version it was made under. Audited.',
  })
  @ApiCreatedResponse({ type: ReferralTermsViewDto })
  @ApiErrors(ADMIN_IN_PERSON, NO_PARTNER, INVALID)
  approve(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Body() body: ApproveReferralTermsRequestDto,
  ): Promise<ReferralTermsView> {
    return this.approveTerms.execute(subject, partnerId, body);
  }

  @Post('referral-links')
  @HttpCode(HttpStatus.CREATED)
  @RequireStepUp()
  @ApiOperation({
    summary: 'Issue a partner a signed link to a listing, a search or a storefront',
    description:
      'PRT-015, PRT-016: the partner, an optional campaign and the target, signed so that changing any ' +
      'of them, or making one up, records nothing on arrival. For a partner whose contract is in force ' +
      'and whose referral terms are recorded. Audited.',
  })
  @ApiCreatedResponse({ type: ReferralLinkViewDto })
  @ApiErrors(
    ADMIN_IN_PERSON,
    NO_PARTNER,
    [
      409,
      'REFERRAL_TERMS_REQUIRED when the partner is not active with its contract in force, or has no referral terms',
    ],
    INVALID,
  )
  issue(
    @CurrentUser() subject: UserSubject,
    @Param('partnerId', uuidParam('partnerId')) partnerId: string,
    @Body() body: IssueReferralLinkRequestDto,
  ): Promise<ReferralLinkView> {
    return this.issueLink.execute(subject, partnerId, body);
  }
}

/**
 * A visitor arriving by a partner's link, and claiming the arrival once
 * signed in (PRT-017, PRT-020, PRT-022). Referral tracking sets no cookie.
 */
@ApiTags('Partners')
@Controller('referral-arrivals')
export class ReferralArrivalsController {
  constructor(
    private readonly recordArrival: RecordReferralArrivalUseCase,
    private readonly claimArrival: ClaimReferralArrivalUseCase,
  ) {}

  @Post()
  @Public()
  @OptionalSession()
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Record an arrival by a partner’s link',
    description:
      'PRT-016, PRT-017, PRT-022: send the link’s parameters as the visitor lands. A forged or altered ' +
      'link, or one for a partner whose contract is not in force, records nothing. An arrival from a ' +
      'known bot, from someone holding a platform role, or from a member of the organization the link ' +
      'leads to is recorded and excluded. A counted arrival by a signed-in visitor is theirs at once; ' +
      'otherwise it returns a token to keep in first-party storage and claim after sign-in.',
  })
  @ApiCreatedResponse({ type: ReferralArrivalViewDto })
  @ApiErrors([401, 'An access token was sent but is not valid'], TRACKING_OFF, [
    422,
    'REFERRAL_LINK_INVALID when the signature does not match the parameters or the partner may not refer now; VALIDATION_FAILED',
  ])
  record(
    @CurrentSubject() subject: Subject,
    @Headers('user-agent') userAgent: string | undefined,
    @Body() body: RecordReferralArrivalRequestDto,
  ): Promise<ReferralArrivalView> {
    return this.recordArrival.execute(subject, body, userAgent);
  }

  @Post('claims')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Claim an arrival for the signed-in visitor',
    description:
      'PRT-017: binds a counted arrival to the account, once, within its window. The token is spent by ' +
      'the claim.',
  })
  @ApiCreatedResponse({ type: ReferralClaimViewDto })
  @ApiErrors(TRACKING_OFF, [
    422,
    'REFERRAL_TOKEN_INVALID when the token is unknown, claimed already or past its window, or the claimant is excluded; VALIDATION_FAILED',
  ])
  claim(
    @CurrentUser() subject: UserSubject,
    @Body() body: ClaimReferralArrivalRequestDto,
  ): Promise<ReferralClaimView> {
    return this.claimArrival.execute(subject, body.attributionToken);
  }
}

/** The partner's own referral figures, on the partner surface (PRT-021). */
@ApiTags('Partners')
@ApiSecurity('partnerKey')
@Public()
@PartnerSurface()
@Controller('partner')
export class PartnerReferralReportController {
  constructor(private readonly report: GetPartnerReferralReportUseCase) {}

  @Get('referral-report')
  @ApiOperation({
    summary: 'The calling partner’s referrals and conversions over a period',
    description:
      'PRT-021: counted arrivals, excluded arrivals by rule, and conversions credited to this partner ' +
      'alone, by kind. Earned commission is null: none is modelled. Needs referral tracking on and the ' +
      'partner active with its contract in force; not the feed, nor a scope. Logged.',
  })
  @ApiOkResponse({ type: PartnerReferralReportDto })
  @ApiErrors(
    [401, 'UNAUTHENTICATED without a partner key that is live'],
    [
      403,
      'PARTNER_ACCESS_REFUSED when the partner is suspended or its contract is not in force; FEATURE_DISABLED while referral tracking is off',
    ],
    [429, 'RATE_LIMITED past the partner’s requests a minute'],
    INVALID,
  )
  read(
    @Headers(Header.PartnerKey) key: string | undefined,
    @Query() query: ReferralReportQueryDto,
  ): Promise<PartnerReferralReport> {
    return this.report.execute({ key, method: 'GET', route: PARTNER_ROUTES.referralReport }, query);
  }
}
