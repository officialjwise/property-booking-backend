import { Controller, Get, Query } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  ListingMap,
  ListingSearchPage,
  PromotedListingsPage,
} from '@officialjwise/property-booking-contracts';
import { ApiErrors } from '@/common/http/openapi';
import { RequestViewerOf, type RequestViewer } from '@/common/http/viewer.decorator';
import { SearchRateLimit } from '@/common/throttling/search-rate-limit';
import { Public } from '@/modules/authorization/public';
import { criteriaFrom } from '../domain/search-criteria';
import { ListingMapUseCase } from '../application/listing-map.use-case';
import { PromotedListingsUseCase } from '../application/promoted-listings.use-case';
import { SearchListingsUseCase } from '../application/search-listings.use-case';
import {
  AreaResultLocationDto,
  FullAddressResultLocationDto,
  ListingMapDto,
  ListingMapQueryDto,
  ListingSearchPageDto,
  PromotedListingsPageDto,
  PromotedListingsQueryDto,
  SearchListingsQueryDto,
} from './search.dto';

const TOO_MANY = [429, 'Too many search requests from this address in the window'] as const;

/**
 * Public search and the map. No account needed, and none changes the answer
 * (SEA-001, SEA-023).
 */
@ApiTags('Search')
@ApiExtraModels(FullAddressResultLocationDto, AreaResultLocationDto)
@Public()
@SearchRateLimit()
@Controller()
export class SearchController {
  constructor(
    private readonly search: SearchListingsUseCase,
    private readonly map: ListingMapUseCase,
    private readonly promotedListings: PromotedListingsUseCase,
  ) {}

  @Get('published-listings')
  @ApiOperation({
    summary: 'Search published listings',
    description:
      'Public. One intent per result set. Each result is public at the moment of the query and located only ' +
      'at the precision its address policy allows. Default order: text relevance when q is given, then the ' +
      'listing’s quality score, then newest, then listing id. Promoted results, labelled placement=promoted, ' +
      'may open the first page, at most the configured share of it; organic order is never changed by payment. ' +
      'A promoted result an advertiser paid for carries a clickToken for POST /ad-clicks; no parameter removes ' +
      'the label. With arrival and departure, only short stays that can be had for every night are returned, each ' +
      'with the stay’s whole price, and how many are left when few are. At most 50 per page and 1000 in all for one query. An unknown or malformed parameter is a 422.',
  })
  @ApiOkResponse({ type: ListingSearchPageDto })
  @ApiErrors(
    [
      422,
      'VALIDATION_FAILED: an unknown, malformed or contradictory parameter, or a cursor from another query',
    ],
    TOO_MANY,
  )
  async list(
    @Query() query: SearchListingsQueryDto,
    @RequestViewerOf() viewer: RequestViewer,
  ): Promise<ListingSearchPage> {
    const { cursor, limit, ...filters } = query;
    return this.search.execute(criteriaFrom(filters), { cursor, limit }, viewer);
  }

  @Get('promoted-listings')
  @ApiOperation({
    summary: 'A feature slot’s promoted listings',
    description:
      'Public. The homepage feature (at most 4) or a locality’s feature (at most 3), each result labelled ' +
      'placement=promoted and carrying a clickToken for POST /ad-clicks. Only listings public now. An ' +
      'automated client is served none. No parameter removes the label; an unknown parameter is a 422.',
  })
  @ApiOkResponse({ type: PromotedListingsPageDto })
  @ApiErrors(
    [422, 'VALIDATION_FAILED: an unknown or malformed parameter, or a locality where none belongs'],
    TOO_MANY,
  )
  async promoted(
    @Query() query: PromotedListingsQueryDto,
    @RequestViewerOf() viewer: RequestViewer,
  ): Promise<PromotedListingsPage> {
    return this.promotedListings.execute(query.placement, query.locality ?? null, viewer);
  }

  @Get('published-listing-clusters')
  @ApiOperation({
    summary: 'The map: published listings in a viewport, clustered',
    description:
      'Public. The same filters as search, plus the viewport and zoom. Below zoom 15, or when a viewport holds ' +
      'too many to show singly, listings are counted in cells of a fixed global grid, each cluster placed at its ' +
      'cell’s centre and counting the whole cell. From zoom 15, a viewport with few enough listings shows each ' +
      'at its display precision. Nothing is located more finely than its address policy allows.',
  })
  @ApiOkResponse({ type: ListingMapDto })
  @ApiErrors(
    [
      422,
      'VALIDATION_FAILED: an unknown or malformed parameter, or a viewport wider than the cap at that zoom',
    ],
    TOO_MANY,
  )
  async clusters(@Query() query: ListingMapQueryDto): Promise<ListingMap> {
    const { zoom, ...filters } = query;
    return this.map.execute(criteriaFrom(filters), zoom);
  }
}
