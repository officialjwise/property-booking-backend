/**
 * The listing quality score, as a pure function of the listing alone.
 * SEA-018, SEA-020, SEA-023.
 *
 * Default order (`sort=relevance`) is, in turn: text relevance when the
 * query has text, ranked on how well the title, place and property type
 * match (a match in the description alone still finds the listing, and
 * ranks after those, by what follows); this score, highest first; publication time, newest
 * first; the listing id, descending. The id makes the order total, so a
 * page boundary never repeats or skips a listing; it runs in the same
 * direction as the keys before it in every order.
 *
 * The inputs, documented here as SEA-020 asks:
 *
 * | Input        | Points | Measured as                                                  |
 * | ------------ | ------ | ------------------------------------------------------------ |
 * | Completeness | ≤ 350  | a description (100, or 200 past 300 characters); each of     |
 * |              |        | bedrooms, bathrooms, floor area, or the land's parcel and    |
 * |              |        | tenure (50 each, at most 150)                                 |
 * | Media        | ≤ 350  | 30 per approved photo up to ten; 50 for a video or tour link |
 * | Verification | 100    | every public listing has passed the publish gate's           |
 * |              |        | verification conditions, so today this is the same for all; |
 * |              |        | a tier above the gate's minimum would be scored here         |
 * | Freshness    | —      | not in the score: publication time is the next sort key, so  |
 * |              |        | the score never decays and a re-index never reorders it      |
 * | Engagement   | 0      | nothing is measured until leads and analytics exist (phases  |
 * |              |        | 5 and 10); the weight is reserved, at zero                    |
 *
 * Nothing about the person searching is an input: search is anonymous and
 * a signed-in request gets the same order and the same prices (SEA-023).
 * Payment is not an input either: a promotion buys a labelled slot, never a
 * better organic position (SEA-021).
 */
export interface RankingInputs {
  readonly descriptionLength: number;
  readonly bedrooms: boolean;
  readonly bathrooms: boolean;
  readonly floorArea: boolean;
  readonly land: boolean;
  readonly photos: number;
  readonly links: number;
  readonly verified: boolean;
  readonly engagement: number;
}

export const RANKING_WEIGHTS = {
  longDescription: 200,
  description: 100,
  longDescriptionFrom: 300,
  detail: 50,
  maxDetail: 150,
  photo: 30,
  maxPhotos: 10,
  link: 50,
  verified: 100,
  engagement: 0,
} as const;

export function rankScore(inputs: RankingInputs): number {
  const w = RANKING_WEIGHTS;
  const description =
    inputs.descriptionLength >= w.longDescriptionFrom
      ? w.longDescription
      : inputs.descriptionLength > 0
        ? w.description
        : 0;
  const details = Math.min(
    w.maxDetail,
    [inputs.bedrooms, inputs.bathrooms, inputs.floorArea, inputs.land].filter(Boolean).length *
      w.detail,
  );
  const media =
    Math.min(Math.max(0, Math.floor(inputs.photos)), w.maxPhotos) * w.photo +
    (inputs.links > 0 ? w.link : 0);
  return (
    description +
    details +
    media +
    (inputs.verified ? w.verified : 0) +
    Math.max(0, Math.floor(inputs.engagement)) * w.engagement
  );
}
