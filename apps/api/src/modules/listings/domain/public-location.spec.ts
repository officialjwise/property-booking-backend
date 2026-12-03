import { AddressDisplayPolicy } from '@officialjwise/property-booking-contracts';
import { approximateArea, publicLocation, type LocatedProperty } from './public-location';

const HOME: LocatedProperty = {
  houseNumber: '14',
  streetLine: 'Liberation Road',
  streetLine2: null,
  locality: 'Airport Residential Area',
  administrativeArea: 'Greater Accra',
  postalCode: null,
  country: 'GH',
  nationalAddressCode: 'GA-183-8164',
  latitude: 5.603717,
  longitude: -0.186964,
};

/** PROP-034 to PROP-036. */
describe('address privacy', () => {
  it('derives the same approximate location every time for the same place (PROP-036)', () => {
    const first = approximateArea(HOME.latitude, HOME.longitude);
    for (let request = 0; request < 1000; request += 1) {
      expect(approximateArea(HOME.latitude, HOME.longitude)).toEqual(first);
    }
    expect(first).toEqual({ latitude: 5.605, longitude: -0.185, radiusMetres: 800 });
  });

  it('cannot be reversed by repeated queries: the mean of many answers is the cell, not the home', () => {
    const answers = Array.from({ length: 500 }, () =>
      approximateArea(HOME.latitude, HOME.longitude),
    );
    const mean = answers.reduce((sum, area) => sum + area.latitude, 0) / answers.length;
    expect(mean).toBeCloseTo(5.605, 9);
    expect(Math.abs(mean - HOME.latitude)).toBeGreaterThan(0.001);
  });

  it('gives every place in a cell the same answer, so a neighbour narrows nothing', () => {
    const answers = new Set(
      Array.from({ length: 200 }, (_, index) =>
        JSON.stringify(
          approximateArea(
            5.6 + (index % 20) * 0.0004999,
            -0.19 + Math.floor(index / 20) * 0.0004999,
          ),
        ),
      ),
    );
    expect(answers.size).toBe(1);
  });

  it('handles both hemispheres and the cell edge', () => {
    expect(approximateArea(-33.9249, 18.4241)).toEqual({
      latitude: -33.925,
      longitude: 18.425,
      radiusMetres: 800,
    });
    expect(approximateArea(5.61, -0.19).latitude).toBe(5.615);
  });

  it('withholds the precise coordinate, by leaving it out, for every policy but the full address (PROP-035)', () => {
    for (const policy of [AddressDisplayPolicy.StreetOnly, AddressDisplayPolicy.ApproximateArea]) {
      const location = publicLocation(HOME, policy);
      const serialised = JSON.stringify(location);
      expect(serialised).not.toContain('5.603717');
      expect(serialised).not.toContain('0.186964');
      expect(serialised).not.toContain('"14"');
      expect(serialised).not.toContain('GA-183-8164');
      expect(location).not.toHaveProperty('coordinates');
      expect(location).not.toHaveProperty('address');
    }
    expect(publicLocation(HOME, AddressDisplayPolicy.StreetOnly)).toMatchObject({
      streetLine: 'Liberation Road',
    });
    expect(publicLocation(HOME, AddressDisplayPolicy.ApproximateArea)).not.toHaveProperty(
      'streetLine',
    );
  });

  it('gives the full address and coordinates only when the policy says so', () => {
    expect(publicLocation(HOME, AddressDisplayPolicy.FullAddress)).toMatchObject({
      address: { houseNumber: '14', streetLine: 'Liberation Road' },
      coordinates: { latitude: 5.603717, longitude: -0.186964 },
    });
  });
});
