import {
  Body,
  Controller,
  Delete,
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
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  CursorPage,
  ListingRevisionView,
  ListingView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import {
  ArchiveListingUseCase,
  CompleteListingUseCase,
  CreateListingUseCase,
  GetListingUseCase,
  ListListingRevisionsUseCase,
  ListListingsUseCase,
  PauseListingUseCase,
  SubmitListingUseCase,
  UpdateListingUseCase,
  WithdrawListingUseCase,
} from '../application/listing.use-cases';
import { PublishListingUseCase } from '../application/publish-gate';
import {
  CompleteListingRequestDto,
  CreateListingRequestDto,
  ListingPageDto,
  OrganizationListingsQueryDto,
  ListingRevisionPageDto,
  ListingViewDto,
  UpdateListingRequestDto,
  WithdrawListingRequestDto,
} from './listing.dto';
import { presentListing, presentRevision } from './presenters';

const NO_ORGANIZATION = [404, 'No such organization, or you are not a member of it'] as const;
const NO_LISTING = [404, 'No such listing, or it is not your organization’s'] as const;
const NOT_EDITOR = [403, 'FORBIDDEN: a member, but not an administrator or agent'] as const;
const STATE = [409, 'LISTING_STATE_INVALID: the lifecycle does not permit it from here'] as const;

/**
 * Listings: one intent each, with their own lifecycle. PROP-010 to PROP-019.
 * No route here sets a status directly, and none can publish: publication is
 * `POST /listings/{listingId}/publications`, the publish gate, alone.
 */
@ApiTags('Listings')
@ApiSession()
@Controller()
export class ListingsController {
  constructor(
    private readonly createListing: CreateListingUseCase,
    private readonly updateListing: UpdateListingUseCase,
    private readonly submitListing: SubmitListingUseCase,
    private readonly pauseListing: PauseListingUseCase,
    private readonly withdrawListing: WithdrawListingUseCase,
    private readonly completeListing: CompleteListingUseCase,
    private readonly archiveListing: ArchiveListingUseCase,
    private readonly getListing: GetListingUseCase,
    private readonly listListings: ListListingsUseCase,
    private readonly listRevisions: ListListingRevisionsUseCase,
    private readonly publishListing: PublishListingUseCase,
  ) {}

  /** The listing as `GET /listings/{listingId}` shows it, after a change. */
  private async view(subject: UserSubject, listingId: string): Promise<ListingView> {
    return presentListing(await this.getListing.execute(subject, listingId));
  }

  @Post('listings/:listingId/publications')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Publish a listing: the publish gate',
    description:
      'The only way to published. One evaluation of every condition, in one transaction: the ' +
      'organization active and verified, a valid licence where the market requires one, ' +
      'ownership or an in-date mandate for the property and intent, a complete listing, an ' +
      'approved photo or link, a moderator’s approval of this version where the intent is ' +
      'reviewed, no takedown, and for a short stay a rate plan and availability (not yet ' +
      'available, so a short stay is refused). Restores a withdrawn, paused or expired listing ' +
      'without re-entering it. Starts a publication that expires unless renewed.',
  })
  @ApiCreatedResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE, [
    422,
    'PUBLISH_GATE_FAILED: every unmet condition in unmetConditions, and what the listing lacks in details',
  ])
  async publish(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<ListingView> {
    await this.publishListing.execute(subject, listingId);
    return this.view(subject, listingId);
  }

  @Post('organizations/:organizationId/listings')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Draft a listing',
    description:
      'Administrators and agents of an organization that owns the property, or holds an accepted ' +
      'mandate over it for this intent. Exactly one intent. A price is a figure and its basis, and ' +
      'the basis must fit the intent. Residential supply never defaults to its full address.',
  })
  @ApiCreatedResponse({ type: ListingViewDto })
  @ApiErrors(
    [404, 'No such organization or property, or no authority over the property'],
    NOT_EDITOR,
    [409, 'The property or unit is archived, or the organization is closed'],
    [
      422,
      'A price basis that does not fit the intent, an intent the property type cannot take, or a unit of another property',
    ],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Body() body: CreateListingRequestDto,
  ): Promise<ListingView> {
    return presentListing(await this.createListing.execute(subject, organizationId, body));
  }

  @Get('organizations/:organizationId/listings')
  @ApiOperation({
    summary: 'The listings',
    description:
      'Every status, newest first unless sorted otherwise. Filter by status, intent or property, and search ' +
      'by title. A cursor belongs to its sort.',
  })
  @ApiOkResponse({ type: ListingPageDto })
  @ApiErrors(NO_ORGANIZATION, [
    422,
    'organizationId is not a UUID, an unknown filter value or sort, or a cursor from another sort',
  ])
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('organizationId', uuidParam('organizationId')) organizationId: string,
    @Query() query: OrganizationListingsQueryDto,
  ): Promise<CursorPage<ListingView>> {
    const page = await this.listListings.execute(subject, organizationId, query);
    return { items: page.items.map(presentListing), pageInfo: { ...page.pageInfo } };
  }

  @Get('listings/:listingId')
  @ApiOperation({ summary: 'A listing', description: 'Members of its organization, and support.' })
  @ApiOkResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, [422, 'listingId is not a UUID'])
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<ListingView> {
    return presentListing(await this.getListing.execute(subject, listingId));
  }

  @Patch('listings/:listingId')
  @ApiOperation({
    summary: 'Change a listing',
    description:
      'Administrators and agents. There is no status here. On a published listing, a change to ' +
      'its title, description or price writes a revision with the previous values; a price change ' +
      'past the configured threshold takes it out of publication and back to review.',
  })
  @ApiOkResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE, [
    422,
    'A price basis that does not fit the intent, or an unknown field such as status',
  ])
  async update(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body() body: UpdateListingRequestDto,
  ): Promise<ListingView> {
    await this.updateListing.execute(subject, listingId, body);
    return this.view(subject, listingId);
  }

  @Delete('listings/:listingId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Archive a listing',
    description: 'Archives, never deletes. A published listing is withdrawn or completed first.',
  })
  @ApiNoContentResponse({ description: 'Archived.' })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE)
  async archive(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<void> {
    await this.archiveListing.execute(subject, listingId);
  }

  @Post('listings/:listingId/submissions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Submit a draft',
    description:
      'Where the intent is reviewed, it goes to a moderator first; otherwise it waits for the publish gate.',
  })
  @ApiCreatedResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE)
  async submit(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<ListingView> {
    await this.submitListing.execute(subject, listingId);
    return this.view(subject, listingId);
  }

  @Post('listings/:listingId/pauses')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Pause a published listing',
    description: 'Out of public view until republished through the gate.',
  })
  @ApiCreatedResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE)
  async pause(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
  ): Promise<ListingView> {
    await this.pauseListing.execute(subject, listingId);
    return this.view(subject, listingId);
  }

  @Post('listings/:listingId/withdrawals')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Withdraw a listing',
    description:
      'From publication or a pause, with a reason. The content stays: it can be restored through ' +
      'the gate without re-entering it.',
  })
  @ApiCreatedResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE, [422, 'The reason is missing'])
  async withdraw(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body() body: WithdrawListingRequestDto,
  ): Promise<ListingView> {
    await this.withdrawListing.execute(subject, listingId, body);
    return this.view(subject, listingId);
  }

  @Post('listings/:listingId/completions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Mark a published listing let or sold' })
  @ApiCreatedResponse({ type: ListingViewDto })
  @ApiErrors(NO_LISTING, NOT_EDITOR, STATE, [422, 'The outcome is missing'])
  async complete(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Body() body: CompleteListingRequestDto,
  ): Promise<ListingView> {
    await this.completeListing.execute(subject, listingId, body);
    return this.view(subject, listingId);
  }

  @Get('listings/:listingId/revisions')
  @ApiOperation({
    summary: 'A listing’s revisions',
    description:
      'Every change made while it was published, with the previous values. Oldest first.',
  })
  @ApiOkResponse({ type: ListingRevisionPageDto })
  @ApiErrors(NO_LISTING, [422, 'listingId is not a UUID, or an invalid cursor or limit'])
  async revisions(
    @CurrentUser() subject: UserSubject,
    @Param('listingId', uuidParam('listingId')) listingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ListingRevisionView>> {
    const page = await this.listRevisions.execute(subject, listingId, query);
    return { items: page.items.map(presentRevision), pageInfo: { ...page.pageInfo } };
  }
}
