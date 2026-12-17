import { Controller, Delete, Get, HttpCode, HttpStatus, Param, Put, Query } from '@nestjs/common';
import { ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { CursorPage, SavedListingView } from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { SavedListings } from '../application/saved-listings.use-cases';
import { SavedListingPageDto, SavedListingViewDto, SavedListingsQueryDto } from './search.dto';

/** A person's own shortlist. SEA-034. */
@ApiTags('Saved listings')
@ApiSession()
@Controller('me/saved-listings')
export class SavedListingsController {
  constructor(private readonly saved: SavedListings) {}

  @Get()
  @ApiOperation({
    summary: 'My saved listings',
    description:
      'Newest first. Cursor paginated. `listing` is the listing as public search shows it now, or null once it ' +
      'has left public view. With `intent`, only listings of that intent that are public now, for comparing ' +
      'side by side.',
  })
  @ApiOkResponse({ type: SavedListingPageDto })
  @ApiErrors([422, 'An unknown intent, or an invalid cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: SavedListingsQueryDto,
  ): Promise<CursorPage<SavedListingView>> {
    return this.saved.list(subject, query);
  }

  @Put(':listingId')
  @ApiOperation({
    summary: 'Save a listing',
    description: 'A published listing. Saving one already saved changes nothing.',
  })
  @ApiOkResponse({ type: SavedListingViewDto })
  @ApiErrors(
    [403, 'FORBIDDEN while impersonating'],
    [404, 'LISTING_NOT_PUBLISHED'],
    [422, 'listingId is not a UUID'],
  )
  async save(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<SavedListingView> {
    return this.saved.save(subject, listingId);
  }

  @Delete(':listingId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove a saved listing',
    description: 'Removing one that is not saved changes nothing.',
  })
  @ApiNoContentResponse()
  @ApiErrors([403, 'FORBIDDEN while impersonating'], [422, 'listingId is not a UUID'])
  async remove(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<void> {
    await this.saved.remove(subject, listingId);
  }
}
