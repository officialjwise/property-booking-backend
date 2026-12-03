import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
import {
  PlatformRole,
  type CursorPage,
  type ListingReviewQueueItem,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  ClaimListingReviewUseCase,
  DecideListingReviewUseCase,
  ListingReviewQueueUseCase,
  ReleaseListingReviewUseCase,
} from '../application/review.use-cases';
import { presentReviewItem } from './presenters';
import {
  DecideListingReviewRequestDto,
  ListingReviewPageDto,
  ListingReviewQueueItemDto,
} from './review.dto';

const MODERATORS_ONLY = [
  403,
  'FORBIDDEN unless a moderator; MFA_ENROLMENT_REQUIRED when the role is held in a password-only session',
] as const;
const NO_REVIEW = [404, 'No such review'] as const;

/**
 * Reviews of listings before publication: the publish gate's condition 7
 * where the intent is reviewed, and every material change (PROP-015).
 * Moderators claim one, decide it, or let it go. ADM-006 to ADM-010.
 */
@ApiTags('Moderation')
@ApiSession()
@Controller('listing-reviews')
export class ListingReviewsController {
  constructor(
    private readonly queue: ListingReviewQueueUseCase,
    private readonly claim: ClaimListingReviewUseCase,
    private readonly release: ReleaseListingReviewUseCase,
    private readonly decide: DecideListingReviewUseCase,
  ) {}

  @Get()
  @Roles(PlatformRole.Moderator)
  @ApiOperation({
    summary: 'Listings waiting for review',
    description:
      'Oldest first, with what is to be reviewed: the listing’s content and the area it is in, ' +
      'never its street, coordinates or a title reference.',
  })
  @ApiOkResponse({ type: ListingReviewPageDto })
  @ApiErrors(MODERATORS_ONLY, [422, 'An invalid cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<ListingReviewQueueItem>> {
    const page = await this.queue.execute(subject, query);
    return { items: page.items.map(presentReviewItem), pageInfo: { ...page.pageInfo } };
  }

  @Post(':reviewId/claims')
  @Roles(PlatformRole.Moderator)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Claim a review',
    description: 'Exclusive while it lasts; it lapses back to the queue if not decided.',
  })
  @ApiCreatedResponse({ type: ListingReviewQueueItemDto })
  @ApiErrors(NO_REVIEW, MODERATORS_ONLY, [409, 'QUEUE_ITEM_CLAIMED, or the review is not pending'])
  async take(
    @CurrentUser() subject: UserSubject,
    @Param('reviewId', uuidParam('reviewId')) reviewId: string,
  ): Promise<ListingReviewQueueItem> {
    return presentReviewItem(await this.claim.execute(subject, reviewId));
  }

  @Delete(':reviewId/claims/current')
  @Roles(PlatformRole.Moderator)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Let a review go back to the queue' })
  @ApiNoContentResponse({ description: 'Released.' })
  @ApiErrors(NO_REVIEW, MODERATORS_ONLY, [409, 'QUEUE_ITEM_CLAIMED: you do not hold it'])
  async letGo(
    @CurrentUser() subject: UserSubject,
    @Param('reviewId', uuidParam('reviewId')) reviewId: string,
  ): Promise<void> {
    await this.release.execute(subject, reviewId);
  }

  @Post(':reviewId/decisions')
  @Roles(PlatformRole.Moderator)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Decide a review',
    description:
      'By the moderator holding its claim. Approval readies the listing for the publish gate; ' +
      'rejection returns it to draft with the reason, which the organization is told.',
  })
  @ApiCreatedResponse({ type: ListingReviewQueueItemDto })
  @ApiErrors(
    NO_REVIEW,
    MODERATORS_ONLY,
    [409, 'QUEUE_ITEM_CLAIMED, the review is not pending, or the listing changed since'],
    [422, 'A rejection without a reason'],
  )
  async decision(
    @CurrentUser() subject: UserSubject,
    @Param('reviewId', uuidParam('reviewId')) reviewId: string,
    @Body() body: DecideListingReviewRequestDto,
  ): Promise<ListingReviewQueueItem> {
    return presentReviewItem(await this.decide.execute(subject, reviewId, body));
  }
}
