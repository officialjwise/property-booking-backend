import { RANKING_WEIGHTS, rankScore, type RankingInputs } from './ranking';

/** SEA-020: the quality score is a pure function of the listing, documented in its weights. */
describe('ranking score', () => {
  const bare: RankingInputs = {
    descriptionLength: 0,
    bedrooms: false,
    bathrooms: false,
    floorArea: false,
    land: false,
    photos: 0,
    links: 0,
    verified: true,
    engagement: 0,
  };

  it('scores a bare public listing at its verification alone', () => {
    expect(rankScore(bare)).toBe(RANKING_WEIGHTS.verified);
  });

  it('rewards completeness and media, each capped', () => {
    const full = rankScore({
      ...bare,
      descriptionLength: 400,
      bedrooms: true,
      bathrooms: true,
      floorArea: true,
      land: true,
      photos: 25,
      links: 2,
    });
    expect(full).toBe(200 + 150 + 300 + 50 + 100);
    expect(rankScore({ ...bare, descriptionLength: 50 })).toBe(100 + 100);
    expect(rankScore({ ...bare, photos: 10 })).toBe(rankScore({ ...bare, photos: 40 }));
  });

  it('is deterministic and ignores engagement until it is measured', () => {
    const inputs = { ...bare, descriptionLength: 120, photos: 3 };
    expect(rankScore(inputs)).toBe(rankScore({ ...inputs }));
    expect(rankScore({ ...inputs, engagement: 1_000 })).toBe(rankScore(inputs));
  });
});
