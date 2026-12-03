import { cellCentre, cellIndex, cellsTouching, clusterDegrees, clusterSpan } from './map-grid';

/** SEA-014, SEA-015: a fixed, aligned grid whose clusters cannot be reversed. */
describe('map grid', () => {
  it('sizes cells by zoom in whole display cells, down to the display grid', () => {
    expect(clusterSpan(14)).toBe(1);
    expect(clusterSpan(20)).toBe(1);
    expect(clusterSpan(13)).toBe(2);
    expect(clusterSpan(0)).toBe(2 ** 14);
    expect(clusterDegrees(14)).toBeCloseTo(0.01, 10);
  });

  it('puts every point of a display cell in the same cluster cell at every zoom', () => {
    // Two listings in one 0.01° display cell: their display point is shared.
    for (let zoom = 0; zoom <= 20; zoom += 1) {
      const span = clusterSpan(zoom);
      expect(cellIndex(5.6037, span)).toBe(cellIndex(5.6099, span));
      expect(cellIndex(-0.1801, span)).toBe(cellIndex(-0.1899, span));
    }
  });

  it('places a cluster at its cell centre, independent of where its members are', () => {
    const span = clusterSpan(12);
    const index = cellIndex(5.6037, span);
    expect(cellCentre(index, span)).toBe(cellCentre(cellIndex(5.6299, span), span));
    expect(cellCentre(index, span)).toBeCloseTo(((index + 0.5) * span) / 100, 9);
  });

  it('counts whole cells, so a viewport shifted inside them covers the same box', () => {
    const span = clusterSpan(12);
    const a = cellsTouching(
      { minLatitude: 5.5501, minLongitude: -0.2499, maxLatitude: 5.6401, maxLongitude: -0.1501 },
      span,
    );
    const b = cellsTouching(
      { minLatitude: 5.5502, minLongitude: -0.2498, maxLatitude: 5.6402, maxLongitude: -0.1502 },
      span,
    );
    expect(b.covered).toEqual(a.covered);
    expect(a.covered.minLatitude).toBeLessThanOrEqual(5.5501);
    expect(a.covered.maxLatitude).toBeGreaterThanOrEqual(5.6401);
    expect(a.cells).toBe(
      (a.maxLatitudeCell - a.minLatitudeCell + 1) * (a.maxLongitudeCell - a.minLongitudeCell + 1),
    );
  });
});
