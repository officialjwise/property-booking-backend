import { boxAround, haversineMetres } from './geo';

/** SEA-010, SEA-013: the fallback's geometry. */
describe('great-circle geometry', () => {
  it('measures a known distance', () => {
    // One degree of latitude on the mean sphere.
    expect(
      haversineMetres({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 }),
    ).toBeCloseTo(111_195.08, 1);
    expect(
      haversineMetres({ latitude: 5.6, longitude: -0.2 }, { latitude: 5.6, longitude: -0.2 }),
    ).toBe(0);
  });

  it('bounds every point of the circle with its box', () => {
    const centre = { latitude: 5.6037, longitude: -0.187 };
    const box = boxAround(centre, 5_000);
    for (let bearing = 0; bearing < 360; bearing += 5) {
      // A point 4,999 m away along each bearing, by small steps.
      const rad = (bearing * Math.PI) / 180;
      const dLat = (4_999 / 111_195) * Math.cos(rad);
      const dLng =
        ((4_999 / 111_195) * Math.sin(rad)) / Math.cos((centre.latitude * Math.PI) / 180);
      const point = { latitude: centre.latitude + dLat, longitude: centre.longitude + dLng };
      if (haversineMetres(centre, point) <= 5_000) {
        expect(point.latitude).toBeGreaterThanOrEqual(box.minLatitude);
        expect(point.latitude).toBeLessThanOrEqual(box.maxLatitude);
        expect(point.longitude).toBeGreaterThanOrEqual(box.minLongitude);
        expect(point.longitude).toBeLessThanOrEqual(box.maxLongitude);
      }
    }
  });

  it('opens to every longitude near a pole', () => {
    const box = boxAround({ latitude: 89.99, longitude: 10 }, 5_000);
    expect(box.minLongitude).toBe(-180);
    expect(box.maxLongitude).toBe(180);
  });
});
