import { Controller, Get, Query } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ListingMap, ListingSearchPage } from '@officialjwise/property-booking-contracts';
import { ApiErrors } from '@/common/http/openapi';
import { SearchRateLimit } from '@/common/throttling/search-rate-limit';
import { Public } from '@/modules/authorization/public';
import { criteriaFrom } from '../domain/search-criteria';
import { ListingMapUseCase } from '../application/listing-map.use-case';
import { SearchListingsUseCase } from '../application/search-listings.use-case';
import {
  AreaResultLocationDto,
  FullAddressResultLocationDto,
  ListingMapDto,
  ListingMapQueryDto,
  ListingSearchPageDto,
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
  ) {}

  @Get('published-listings')
  @ApiOperation({
    summary: 'Search published listings',
    description:
      'Public. One intent per result set. Each result is public at the moment of the query and located only ' +
      'at the precision its address policy allows. Default order: text relevance when q is given, then the ' +
      'listing’s quality score, then newest, then listing id. Promoted results, labelled placement=promoted, ' +
      'may open the first page, at most the configured share of it; organic order is never changed by payment. ' +
      'At most 50 per page and 1000 in all for one query. An unknown or malformed parameter is a 422.',
  })
  @ApiOkResponse({ type: ListingSearchPageDto })
  @ApiErrors(
    [
      422,
      'VALIDATION_FAILED: an unknown, malformed or contradictory parameter, or a cursor from another query',
    ],
    TOO_MANY,
  )
  async list(@Query() query: SearchListingsQueryDto): Promise<ListingSearchPage> {
    const { cursor, limit, ...filters } = query;
    return this.search.execute(criteriaFrom(filters), { cursor, limit });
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
