import { Controller, Get, Headers, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import {
  Header,
  type PartnerFeedPage,
  type PartnerProfileView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { Public } from '@/modules/authorization/public';
import {
  GetPartnerProfileUseCase,
  ReadPartnerFeedUseCase,
} from '../application/partner-feed.use-cases';
import { PARTNER_ROUTES } from '../application/partner-support';
import { PartnerSurface } from './partner-surface.guard';
import { PartnerFeedPageDto, PartnerProfileViewDto } from './partners.dto';

const PARTNER_ERRORS = [
  [401, 'UNAUTHENTICATED without a partner key that is live: unknown, wrong, revoked or retired'],
  [
    403,
    'PARTNER_ACCESS_REFUSED when the partner may not read now: suspended, no contract, a contract not started or ended, or an empty scope; FEATURE_DISABLED while the partner feed is switched off',
  ],
  [
    429,
    'RATE_LIMITED past the partner’s requests a minute; PARTNER_VOLUME_EXCEEDED past its agreed listings a day, which also raises an alert. Both carry retryAfterSeconds',
  ],
] as const;

/**
 * The partner surface (PRT-004, PRT-008 to PRT-014). Authenticated by the
 * partner's own key, never a session: a user's access token here is not a
 * key, and a partner key anywhere else is refused by `PartnerSurfaceGuard`.
 */
@ApiTags('Partners')
@ApiSecurity('partnerKey')
@Public()
@PartnerSurface()
@Controller('partner')
export class PartnerFeedController {
  constructor(
    private readonly readFeed: ReadPartnerFeedUseCase,
    private readonly getProfile: GetPartnerProfileUseCase,
  ) {}

  @Get('listing-changes')
  @ApiOperation({
    summary: 'The calling partner’s listing changes, after its cursor',
    description:
      'PRT-008 to PRT-013. Read-only. The partner’s own changes, oldest first, at most 100 a page and never ' +
      'more than is left of its agreed daily volume. An upsert carries the listing as it is at this read, ' +
      'with exactly the fields of the partner’s approved scope; a listing no longer offered is a delete, ' +
      'never an omission, and an upsert no longer offered at this read is served as a delete. Only ' +
      'published listings that pass the publish gate are offered, from organizations whose plan grants ' +
      'feed access, and never personal data, evidence, notes, lead data or a precise location the ' +
      'listing’s policy withholds. `nextCursor` is always set: poll again from it. Every request is ' +
      'logged against the partner.',
  })
  @ApiOkResponse({ type: PartnerFeedPageDto })
  @ApiErrors(...PARTNER_ERRORS, [
    422,
    'VALIDATION_FAILED, including a cursor this API did not issue',
  ])
  read(
    @Headers(Header.PartnerKey) key: string | undefined,
    @Query() query: CursorPageQueryDto,
  ): Promise<PartnerFeedPage> {
    return this.readFeed.execute(
      { key, method: 'GET', route: PARTNER_ROUTES.listingChanges },
      query,
    );
  }

  @Get('profile')
  @ApiOperation({
    summary: 'What the calling partner holds now',
    description:
      'PRT-001, PRT-005: its approved fields and intents, its limits and its contract’s end. Logged.',
  })
  @ApiOkResponse({ type: PartnerProfileViewDto })
  @ApiErrors(...PARTNER_ERRORS)
  profile(@Headers(Header.PartnerKey) key: string | undefined): Promise<PartnerProfileView> {
    return this.getProfile.execute({ key, method: 'GET', route: PARTNER_ROUTES.profile });
  }
}
