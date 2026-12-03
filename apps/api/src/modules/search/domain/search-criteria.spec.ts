import { ErrorCode, ListingIntent, SearchSort } from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
import { criteriaFrom, type RawSearchInput } from './search-criteria';

/** SEA-003, SEA-005, SEA-009, SEA-010: the rules across parameters. */
describe('search criteria', () => {
  const sale: RawSearchInput = { intent: ListingIntent.Sale };

  function refusal(input: RawSearchInput): Array<{ field: string; rule: string }> {
    try {
      criteriaFrom(input);
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe(ErrorCode.VALIDATION_FAILED);
      return ((error as AppError).details ?? []).map(({ field, rule }) => ({ field, rule }));
    }
    throw new Error('expected a refusal');
  }

  it('defaults to relevance and normalises lists and text', () => {
    const criteria = criteriaFrom({
      ...sale,
      q: '  garden flat ',
      propertyType: ['single_dwelling', 'apartment_block', 'single_dwelling'],
    });
    expect(criteria.sort).toBe(SearchSort.Relevance);
    expect(criteria.text).toBe('garden flat');
    expect(criteria.propertyTypes).toEqual(['apartment_block', 'single_dwelling']);
    expect(criteria.price).toBeNull();
    expect(criteria.box).toBeNull();
  });

  it('needs a currency for a price filter or a price order: prices in different currencies are not compared', () => {
    expect(refusal({ ...sale, minPrice: 100 })).toEqual([{ field: 'currency', rule: 'required' }]);
    expect(refusal({ ...sale, sort: SearchSort.PriceAscending })).toEqual([
      { field: 'currency', rule: 'required' },
    ]);
    expect(criteriaFrom({ ...sale, minPrice: 100, currency: 'GHS' }).price).toEqual({
      min: 100,
      max: null,
    });
  });

  it('refuses a minimum above its maximum', () => {
    expect(
      refusal({
        ...sale,
        currency: 'GHS',
        minPrice: 9,
        maxPrice: 1,
        minFloorAreaSqm: 90,
        maxFloorAreaSqm: 10,
      }),
    ).toEqual([
      { field: 'minPrice', rule: 'range' },
      { field: 'minFloorAreaSqm', rule: 'range' },
    ]);
  });

  it('accepts guests and dates for short stay only, both dates or neither, a real range (SEA-005)', () => {
    expect(refusal({ ...sale, guests: 2 })).toEqual([{ field: 'guests', rule: 'short_stay_only' }]);
    const stay = { intent: ListingIntent.ShortStay };
    expect(refusal({ ...stay, arrival: '2027-01-10' })).toEqual([
      { field: 'departure', rule: 'together' },
    ]);
    expect(refusal({ ...stay, arrival: '2027-02-30', departure: '2027-03-02' })).toEqual([
      { field: 'arrival', rule: 'date' },
    ]);
    expect(refusal({ ...stay, arrival: '2027-01-10', departure: '2027-01-10' })).toEqual([
      { field: 'departure', rule: 'after_arrival' },
    ]);
    expect(refusal({ ...stay, arrival: '2027-01-01', departure: '2027-06-01' })).toEqual([
      { field: 'departure', rule: 'max_nights' },
    ]);
    expect(
      criteriaFrom({ ...stay, guests: 3, arrival: '2027-01-10', departure: '2027-01-14' }).stay,
    ).toEqual({ arrival: '2027-01-10', departure: '2027-01-14' });
  });

  it('parses a point and a viewport, and refuses anything else (SEA-010)', () => {
    const criteria = criteriaFrom({
      ...sale,
      near: '5.6037,-0.187',
      radiusKm: 2.5,
      bbox: '5.5,-0.3,5.7,-0.1',
    });
    expect(criteria.near).toEqual({ latitude: 5.6037, longitude: -0.187 });
    expect(criteria.radiusMetres).toBe(2500);
    expect(criteria.box).toEqual({
      minLatitude: 5.5,
      minLongitude: -0.3,
      maxLatitude: 5.7,
      maxLongitude: -0.1,
    });
    expect(refusal({ ...sale, near: '95,0' })).toEqual([{ field: 'near', rule: 'coordinates' }]);
    expect(refusal({ ...sale, near: '5.6;-0.1' })).toEqual([
      { field: 'near', rule: 'coordinates' },
    ]);
    expect(refusal({ ...sale, radiusKm: 2 })).toEqual([{ field: 'radiusKm', rule: 'needs_near' }]);
    expect(refusal({ ...sale, near: '5.6,-0.1', radiusKm: 500 })).toEqual([
      { field: 'radiusKm', rule: 'max' },
    ]);
    expect(refusal({ ...sale, sort: SearchSort.Distance })).toEqual([
      { field: 'sort', rule: 'needs_near' },
    ]);
    expect(refusal({ ...sale, bbox: '5.7,-0.3,5.5,-0.1' })).toEqual([
      { field: 'bbox', rule: 'order' },
    ]);
    expect(refusal({ ...sale, bbox: '1,2,3' })).toEqual([{ field: 'bbox', rule: 'coordinates' }]);
  });

  it('reports every problem at once', () => {
    expect(refusal({ ...sale, minPrice: 1, guests: 2, radiusKm: 1 })).toHaveLength(3);
  });
});
