import { LandTenure, PropertyType } from '@officialjwise/property-booking-contracts';
import {
  addressProblems,
  coordinateProblems,
  decimalPlaces,
  floorAreaProblems,
  fromNumeric,
  isIanaTimeZone,
  landProblems,
  timeZoneProblems,
  toNumeric,
} from './property-model';

/** PROP-001 to PROP-008: what the DTOs cannot see about a property. */
describe('property model rules', () => {
  it.each([
    [5, 0],
    [5.6, 1],
    [5.603717, 6],
    [5.6037171, 7],
    [-0.186964, 6],
    [1e-7, 7],
    [1.5e3, 0],
    [650.25, 2],
  ])('counts %s as having %s decimal places', (value, places) => {
    expect(decimalPlaces(value)).toBe(places);
  });

  it('refuses more than six decimal places of a coordinate, rather than rounding it (PROP-004)', () => {
    expect(coordinateProblems({ latitude: 5.603717, longitude: -0.186964 })).toEqual([]);
    expect(coordinateProblems({ latitude: 5.6037171, longitude: -0.1869641 })).toEqual([
      expect.objectContaining({ field: 'coordinates.latitude', rule: 'precision' }),
      expect.objectContaining({ field: 'coordinates.longitude', rule: 'precision' }),
    ]);
  });

  it.each([
    ['Africa/Accra', true],
    ['Europe/London', true],
    ['UTC', true],
    ['Etc/GMT+3', true],
    ['Mars/Olympus_Mons', false],
    ['Africa/', false],
    ['not a zone', false],
    ['', false],
  ])('knows whether %s is an IANA time zone: %s', (zone, known) => {
    expect(isIanaTimeZone(zone)).toBe(known);
    expect(timeZoneProblems(zone)).toHaveLength(known ? 0 : 1);
  });

  it('checks Ghana’s digital address code, and leaves other markets’ codes alone (PROP-003)', () => {
    const ghana = { locality: 'Osu', administrativeArea: 'Greater Accra', country: 'GH' };
    expect(addressProblems({ ...ghana, nationalAddressCode: 'GA-183-8164' })).toEqual([]);
    expect(addressProblems({ ...ghana, nationalAddressCode: 'GA1838164' })).toEqual([
      expect.objectContaining({ field: 'address.nationalAddressCode', rule: 'format' }),
    ]);
    expect(
      addressProblems({
        locality: 'Lagos',
        administrativeArea: 'Lagos',
        country: 'NG',
        nationalAddressCode: 'anything at all',
      }),
    ).toEqual([]);
  });

  it('accepts land details for land only, to the hundredth of a square metre (PROP-008)', () => {
    const land = { parcelSizeSqm: 650.5, tenure: LandTenure.Leasehold, titleReference: 'GA-T 123' };
    expect(landProblems(PropertyType.Land, land)).toEqual([]);
    expect(landProblems(PropertyType.Land, undefined)).toEqual([]);
    expect(landProblems(PropertyType.SingleDwelling, land)).toEqual([
      expect.objectContaining({ field: 'land', rule: 'land_only' }),
    ]);
    expect(landProblems(PropertyType.Land, { parcelSizeSqm: 650.505 })).toEqual([
      expect.objectContaining({ field: 'land.parcelSizeSqm', rule: 'precision' }),
    ]);
  });

  it('keeps a floor area to two decimals', () => {
    expect(floorAreaProblems({ value: 84.5, unit: 'sqm' })).toEqual([]);
    expect(floorAreaProblems(null)).toEqual([]);
    expect(floorAreaProblems({ value: 84.555, unit: 'sqm' })).toHaveLength(1);
  });

  it('writes numerics exactly and reads them back', () => {
    expect(toNumeric(5.603717)).toBe('5.603717');
    expect(toNumeric(null)).toBeNull();
    expect(toNumeric(undefined)).toBeNull();
    expect(fromNumeric('5.603700')).toBe(5.6037);
    expect(fromNumeric(null)).toBeNull();
  });
});
