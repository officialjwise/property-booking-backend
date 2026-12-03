import { Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiExtraModels,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  PreciseAddressRelease,
  PublicListing,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Public, type UserSubject } from '@/modules/authorization/public';
import {
  GetPublishedListingUseCase,
  ReleasePreciseAddressUseCase,
} from '../application/public-listings';
import {
  ApproximateAreaLocationDto,
  FullAddressLocationDto,
  PreciseAddressReleaseDto,
  PublicListingDto,
  StreetOnlyLocationDto,
} from './public-listing.dto';

/** What anyone may see of a listing, and the precise address for those entitled to it. */
@ApiTags('Published listings')
@ApiExtraModels(FullAddressLocationDto, StreetOnlyLocationDto, ApproximateAreaLocationDto)
@Controller('published-listings')
export class PublishedListingsController {
  constructor(
    private readonly published: GetPublishedListingUseCase,
    private readonly release: ReleasePreciseAddressUseCase,
  ) {}

  @Get(':listingId')
  @Public()
  @ApiOperation({
    summary: 'A published listing',
    description:
      'Public. Only while the listing is published, its organization active, and nothing taken ' +
      'down. Its location is given only at the precision its display policy allows: a precise ' +
      'coordinate appears for full_address alone, and is otherwise absent, not rounded.',
  })
  @ApiOkResponse({ type: PublicListingDto })
  @ApiErrors([404, 'No such listing, or not public now'], [422, 'listingId is not a UUID'])
  async get(@Param('listingId', uuidParam('listingId')) listingId: string): Promise<PublicListing> {
    return this.published.execute(listingId);
  }

  @Post(':listingId/address-releases')
  @ApiSession()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Release a listing’s precise address to you',
    description:
      'Only on an accepted viewing or a confirmed booking, and every release is logged. Viewings ' +
      'and bookings are not yet available, so this is refused for everyone until they are.',
  })
  @ApiCreatedResponse({ type: PreciseAddressReleaseDto })
  @ApiErrors(
    [403, 'FORBIDDEN: no accepted viewing or confirmed booking of this listing'],
    [404, 'No such listing'],
    [422, 'listingId is not a UUID'],
  )
  async releaseAddress(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<PreciseAddressRelease> {
    return this.release.execute(subject, listingId);
  }
}
