import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  type ListingMap,
  type MapCluster,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { validationFailed } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { StaySearch } from '@/modules/rates/public';
import {
  DISPLAY_CELLS_PER_DEGREE,
  POINT_ZOOM,
  cellCentre,
  cellsTouching,
  clusterSpan,
} from '../domain/map-grid';
import type { SearchCriteria } from '../domain/search-criteria';
import { SearchTables } from '../infrastructure/search-tables';
import { GeoStrategies } from './geo-strategies';
import { D, applyCriteria, resolveLocalities } from './search-query';
import { resultLocation } from './search-listings.use-case';

const PUBLIC = OrganizationScope.forSystem('search-index');

/**
 * `GET /published-listing-clusters`. The map. SEA-014 to SEA-017.
 *
 * The viewport is widened to the whole grid cells it touches (`map-grid.ts`
 * says why that, and cell-centre positions, make clusters irreversible),
 * then the same filters as search select what is counted. From the point
 * zoom, a viewport with few enough listings shows them singly, each at its
 * display precision; otherwise it shows clusters at the finest grid.
 */
@Injectable()
export class ListingMapUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly geo: GeoStrategies,
    private readonly listings: ListingDirectory,
    private readonly stays: StaySearch,
  ) {}

  async execute(criteria: SearchCriteria, zoom: number): Promise<ListingMap> {
    const viewport = criteria.box!;
    const points = zoom >= POINT_ZOOM;
    const span = clusterSpan(zoom);
    const cells = cellsTouching(viewport, span);
    if (cells.cells > this.config.search.mapMaxCells) {
      throw validationFailed([
        {
          field: 'bbox',
          rule: 'max_cells',
          message: `the viewport spans ${cells.cells} map cells at zoom ${zoom}; at most ${this.config.search.mapMaxCells}. Zoom out or narrow it`,
        },
      ]);
    }
    const covered: SearchCriteria = { ...criteria, box: cells.covered };
    const manager = this.dataSource.manager;
    const available = criteria.stay ? this.stays.condition(`${D}.listing_id`, criteria.stay) : null;
    const localities = await resolveLocalities(manager, criteria);
    if (localities?.length === 0) {
      return { zoom, mode: points ? 'points' : 'clusters', clusters: [], points: [] };
    }

    if (points) {
      const max = this.config.search.mapMaxPoints;
      const documents = await applyCriteria(
        SearchTables.documents.createQueryBuilder(manager, PUBLIC, D),
        covered,
        this.geo.active,
        available,
        localities,
      )
        .orderBy(`${D}.listing_id`, 'ASC')
        .limit(max + 1)
        .getMany();
      if (documents.length <= max) {
        const visible = await this.listings.publicAmong(
          manager,
          documents.map((document) => document.listingId),
        );
        return {
          zoom,
          mode: 'points',
          clusters: [],
          points: documents
            .filter((document) => visible.has(document.listingId))
            .map((document) => ({
              listingId: document.listingId as Uuid,
              location: resultLocation(document),
            })),
        };
      }
    }

    const latitudeCell = `floor(floor(${D}.display_latitude * ${DISPLAY_CELLS_PER_DEGREE}) / :span)`;
    const longitudeCell = `floor(floor(${D}.display_longitude * ${DISPLAY_CELLS_PER_DEGREE}) / :span)`;
    const rows = await applyCriteria(
      SearchTables.documents.createQueryBuilder(manager, PUBLIC, D),
      covered,
      this.geo.active,
      available,
      localities,
    )
      .select(`${latitudeCell}::integer`, 'lat_cell')
      .addSelect(`${longitudeCell}::integer`, 'lng_cell')
      .addSelect('count(*)::integer', 'members')
      .setParameter('span', span)
      .groupBy('lat_cell')
      .addGroupBy('lng_cell')
      .orderBy('lat_cell')
      .addOrderBy('lng_cell')
      .getRawMany<{ lat_cell: number; lng_cell: number; members: number }>();
    const degrees = span / DISPLAY_CELLS_PER_DEGREE;
    const clusters: MapCluster[] = rows.map((row) => ({
      latitude: cellCentre(row.lat_cell, span),
      longitude: cellCentre(row.lng_cell, span),
      cellDegrees: degrees,
      count: row.members,
    }));
    return { zoom, mode: 'clusters', clusters, points: [] };
  }
}
