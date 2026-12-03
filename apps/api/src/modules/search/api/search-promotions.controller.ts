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
  type SearchPromotionView,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, Roles, type UserSubject } from '@/modules/authorization/public';
import {
  CreateSearchPromotionUseCase,
  EndSearchPromotionUseCase,
  ListSearchPromotionsUseCase,
} from '../application/search-promotions.use-cases';
import {
  CreateSearchPromotionRequestDto,
  SearchPromotionPageDto,
  SearchPromotionViewDto,
} from './search.dto';

const STAFF_REFUSALS = [
  403,
  'FORBIDDEN without the platform administrator role, or when impersonating; MFA_ENROLMENT_REQUIRED when the role is held but this session is not multi-factor',
] as const;

/** Paid placement in search, sold and ended by platform administrators. SEA-021, SEA-022. */
@ApiTags('Administration')
@ApiSession()
@Roles(PlatformRole.Administrator)
@Controller('admin/search-promotions')
export class SearchPromotionsController {
  constructor(
    private readonly createPromotion: CreateSearchPromotionUseCase,
    private readonly listPromotions: ListSearchPromotionsUseCase,
    private readonly endPromotion: EndSearchPromotionUseCase,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Promote a published listing for a period',
    description:
      'While it lasts and the listing stays public, the listing may take a slot at the top of the first page ' +
      'of any search it matches, labelled placement=promoted. Its organic position does not change.',
  })
  @ApiCreatedResponse({ type: SearchPromotionViewDto })
  @ApiErrors(
    STAFF_REFUSALS,
    [404, 'No such listing'],
    [409, 'LISTING_STATE_INVALID: the listing is not public now'],
    [422, 'A malformed body, or a period that is not in the future or runs past 90 days'],
  )
  async create(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateSearchPromotionRequestDto,
  ): Promise<SearchPromotionView> {
    return this.createPromotion.execute(subject, {
      listingId: body.listingId,
      startsAt: new Date(body.startsAt),
      endsAt: new Date(body.endsAt),
      reason: body.reason,
    });
  }

  @Get()
  @ApiOperation({ summary: 'Every promotion, newest first' })
  @ApiOkResponse({ type: SearchPromotionPageDto })
  @ApiErrors(STAFF_REFUSALS, [422, 'A malformed cursor or limit'])
  async list(
    @CurrentUser() subject: UserSubject,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<SearchPromotionView>> {
    return this.listPromotions.execute(subject, query);
  }

  @Delete(':promotionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'End a promotion now',
    description:
      'The promotion is kept, with who ended it and when. Ending one already ended changes nothing.',
  })
  @ApiNoContentResponse()
  @ApiErrors(STAFF_REFUSALS, [404, 'No such promotion'], [422, 'promotionId is not a UUID'])
  async end(
    @CurrentUser() subject: UserSubject,
    @Param('promotionId', uuidParam('promotionId')) promotionId: string,
  ): Promise<void> {
    await this.endPromotion.execute(subject, promotionId);
  }
}
