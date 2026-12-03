import type { DataSource } from 'typeorm';

/**
 * Synthetic search documents, written straight into the index: the volume
 * the performance budget is measured at (NFR-001, NFR-002), and the rows the
 * pagination tests walk. Deterministic: row `n` is always the same row.
 *
 * No listing stands behind them, so a served page filters them out unless
 * the test stubs the per-listing visibility check; what they exercise is
 * the index, its filters, its order and its cursor. Ranks and timestamps
 * repeat on purpose, so the listing-id tiebreak is exercised, and
 * timestamps carry microseconds, so a cursor must keep them.
 */
export interface SeedOptions {
  /** Every row this intent; otherwise the four in turn. */
  readonly intent?: string;
  /** First row number minus one, so a second call adds different rows. */
  readonly offset?: number;
}

const LOCALITIES = [
  'Osu',
  'Cantonments',
  'East Legon',
  'Airport Residential Area',
  'Labone',
  'Dzorwulu',
  'Tesano',
  'Achimota',
  'Spintex',
  'Madina',
  'Adenta',
  'Teshie',
  'Nungua',
  'Dansoman',
  'Kaneshie',
  'Asylum Down',
  'Ridge',
  'Roman Ridge',
  'Abelemkpe',
  'North Kaneshie',
  'Adum',
  'Asokwa',
  'Nhyiaso',
  'Ahodwo',
  'Bantama',
  'Beach Road',
  'Anaji',
  'Tamale Central',
  'Cape Coast',
  'Ho',
];

export async function seedSearchDocuments(
  dataSource: DataSource,
  count: number,
  options: SeedOptions = {},
): Promise<string[]> {
  const rows = await dataSource.query<Array<{ listing_id: string }>>(
    `
    WITH s AS (
      SELECT n,
             COALESCE($3::text, (ARRAY['sale','long_term_rent','commercial_lease','short_stay'])[1 + n % 4]) AS intent,
             ($4::text[])[1 + n % 30] AS locality,
             n % 30 AS place,
             5.50 + ((n::bigint * 7919) % 2000) / 10000.0 AS lat,
             -0.30 + ((n::bigint * 104729) % 2500) / 10000.0 AS lng
        FROM generate_series($1::int + 1, $1::int + $2::int) AS n
    ), t AS (
      SELECT s.*,
             CASE s.intent
               WHEN 'commercial_lease' THEN (ARRAY['retail','office','industrial','mixed_use'])[1 + (n / 4) % 4]
               WHEN 'sale' THEN (ARRAY['single_dwelling','apartment_block','land','residential_building'])[1 + (n / 4) % 4]
               ELSE (ARRAY['single_dwelling','apartment_block','residential_building'])[1 + (n / 4) % 3]
             END AS property_type
        FROM s
    )
    INSERT INTO search_documents (
      listing_id, organization_id, intent, title, description,
      price_amount_minor, price_currency, price_basis, property_type,
      bedrooms, bathrooms, floor_area_value, floor_area_unit, floor_area_sqm, max_occupancy,
      land_parcel_sqm, land_tenure, locality, administrative_area, country,
      display_precision, display_latitude, display_longitude, rank_score, published_at, indexed_at
    )
    SELECT md5('search-volume-' || n)::uuid,
           md5('search-org-' || (n % 50))::uuid,
           intent,
           (ARRAY['Bright','Spacious','Quiet','Modern','Renovated','Furnished','Garden','Corner'])[1 + n % 8]
             || ' ' || replace(property_type, '_', ' ') || ' in ' || locality,
           'Close to schools, shops and transport. '
             || repeat('Well kept, with secure parking and reliable water. ', 1 + n % 4)
             || (ARRAY['Sea views.','A large garden.','Newly tiled.','Borehole on site.'])[1 + n % 4],
           CASE intent
             WHEN 'sale' THEN (50000 + (n * 37) % 950000) * 100
             WHEN 'long_term_rent' THEN (1000 + n % 20000) * 100
             WHEN 'commercial_lease' THEN (10000 + n % 90000) * 100
             ELSE (200 + n % 3000) * 100
           END,
           CASE WHEN n % 10 = 0 THEN 'USD' ELSE 'GHS' END,
           CASE intent
             WHEN 'sale' THEN 'total_sale_price'
             WHEN 'long_term_rent' THEN 'per_month'
             WHEN 'commercial_lease' THEN 'per_annum'
             ELSE 'per_night'
           END,
           property_type,
           CASE WHEN property_type IN ('land','retail','office','industrial') THEN NULL ELSE 1 + n % 5 END,
           CASE WHEN property_type IN ('land','retail','office','industrial') THEN NULL ELSE 1 + n % 3 END,
           CASE WHEN property_type = 'land' THEN NULL ELSE 40 + n % 400 END,
           CASE WHEN property_type = 'land' THEN NULL ELSE 'sqm' END,
           CASE WHEN property_type = 'land' THEN NULL ELSE 40 + n % 400 END,
           CASE WHEN intent = 'short_stay' THEN 1 + n % 8 END,
           CASE WHEN property_type = 'land' THEN 300 + n % 5000 END,
           CASE WHEN property_type = 'land' THEN (ARRAY['freehold','leasehold','customary','state'])[1 + n % 4] END,
           locality,
           CASE WHEN place < 20 THEN 'Greater Accra' WHEN place < 25 THEN 'Ashanti' WHEN place < 27 THEN 'Western'
                WHEN place = 27 THEN 'Northern' WHEN place = 28 THEN 'Central' ELSE 'Volta' END,
           'GH',
           CASE WHEN n % 5 = 0 THEN 'full_address' ELSE 'approximate_area' END,
           CASE WHEN n % 5 = 0 THEN round(lat, 6) ELSE floor(lat * 100) / 100 + 0.005 END,
           CASE WHEN n % 5 = 0 THEN round(lng, 6) ELSE floor(lng * 100) / 100 + 0.005 END,
           ((n * 7) % 9) * 100,
           '2026-01-01T00:00:00Z'::timestamptz + (n % 5000) * interval '1 minute' + (n % 7) * interval '1 microsecond',
           now()
      FROM t
    RETURNING listing_id
    `,
    [options.offset ?? 0, count, options.intent ?? null, LOCALITIES],
  );
  return rows.map((row) => row.listing_id);
}
