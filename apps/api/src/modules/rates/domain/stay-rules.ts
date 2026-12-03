import {
  addDays,
  daysBetween,
  localDateAt,
  nightsOf,
  percentageOf,
  type LocalDate,
} from './stay-pricing';

/** One date of a unit's calendar, as its host keeps it. RATE-016 to RATE-018, RATE-026 to RATE-028. */
export interface CalendarDay {
  readonly date: LocalDate;
  readonly capacity: number;
  readonly availableCount: number;
  readonly closed: boolean;
  readonly minStay: number | null;
  readonly maxStay: number | null;
  readonly closedToArrival: boolean;
  readonly closedToDeparture: boolean;
}

export type StayProblemCode =
  | 'not_offered'
  | 'unavailable'
  | 'beyond_horizon'
  | 'minimum_stay'
  | 'maximum_stay'
  | 'closed_to_arrival'
  | 'closed_to_departure';

export interface StayProblem {
  readonly code: StayProblemCode;
  readonly date: LocalDate | null;
}

/**
 * Why a stay cannot be had, from the unit's calendar: every reason, not the
 * first. A night with no row is not offered (RATE-024): a gap in what the
 * host maintains never sells. Restrictions are read on the property's
 * dates: minimum and maximum stay and closed-to-arrival from the arrival
 * date, closed-to-departure from the departure date (RATE-026 to RATE-029).
 * `counted` is false when availability is checked elsewhere, under
 * serialization (RATE-021): restrictions still apply.
 */
export function stayProblems(
  calendar: ReadonlyMap<LocalDate, CalendarDay>,
  stay: { readonly arrival: LocalDate; readonly departure: LocalDate },
  horizonEnd: LocalDate,
  counted = true,
): StayProblem[] {
  const problems: StayProblem[] = [];
  const nights = nightsOf(stay.arrival, stay.departure);
  if (nights.at(-1)! > horizonEnd) {
    problems.push({ code: 'beyond_horizon', date: horizonEnd });
  }
  for (const night of nights) {
    const day = calendar.get(night);
    if (!day) {
      problems.push({ code: 'not_offered', date: night });
    } else if (counted && (day.closed || day.availableCount <= 0)) {
      problems.push({ code: 'unavailable', date: night });
    }
  }
  const first = calendar.get(stay.arrival);
  if (first) {
    if (first.minStay !== null && nights.length < first.minStay) {
      problems.push({ code: 'minimum_stay', date: stay.arrival });
    }
    if (first.maxStay !== null && nights.length > first.maxStay) {
      problems.push({ code: 'maximum_stay', date: stay.arrival });
    }
    if (first.closedToArrival) {
      problems.push({ code: 'closed_to_arrival', date: stay.arrival });
    }
  }
  if (calendar.get(stay.departure)?.closedToDeparture) {
    problems.push({ code: 'closed_to_departure', date: stay.departure });
  }
  return problems;
}

/** A refund tier: cancel at least this many days before arrival, get this share back. */
export interface RefundTier {
  readonly daysBeforeArrival: number;
  /** Whole percent, 0 to 100. */
  readonly refundPercent: number;
}

export interface RefundOutcome {
  /** The date it was on the property's clock when the cancellation was made. */
  readonly localDate: LocalDate;
  readonly daysBeforeArrival: number;
  readonly tier: RefundTier | null;
  readonly refundableMinor: number;
  readonly retainedMinor: number;
  /** For each tier, the last local date on which cancelling still earns it. */
  readonly deadlines: ReadonlyArray<{ readonly tier: RefundTier; readonly lastDay: LocalDate }>;
}

/**
 * BOOK-034, BOOK-035, BOOK-038: what a cancellation refunds under a
 * captured policy, as a pure function of the policy, the arrival date, the
 * property's zone, the moment of cancelling and the amount paid. Deadlines
 * are local calendar dates on the property's clock, never instants and
 * never the server's zone. The share is taken at the single rounding point.
 */
export function refundOutcome(input: {
  readonly tiers: readonly RefundTier[];
  readonly arrival: LocalDate;
  readonly timeZone: string;
  readonly at: Date;
  readonly paidMinor: number;
}): RefundOutcome {
  const localDate = localDateAt(input.at, input.timeZone);
  const daysBeforeArrival = daysBetween(localDate, input.arrival);
  const ordered = [...input.tiers].sort((a, b) => b.daysBeforeArrival - a.daysBeforeArrival);
  const tier =
    ordered.find((candidate) => daysBeforeArrival >= candidate.daysBeforeArrival) ?? null;
  const refundableMinor = tier ? percentageOf(input.paidMinor, tier.refundPercent * 100) : 0;
  return {
    localDate,
    daysBeforeArrival,
    tier,
    refundableMinor,
    retainedMinor: input.paidMinor - refundableMinor,
    deadlines: ordered.map((candidate) => ({
      tier: candidate,
      lastDay: addDays(input.arrival, -candidate.daysBeforeArrival),
    })),
  };
}

/** Tiers a policy may hold: distinct days, percentages that never rise as arrival nears. */
export function tierProblems(tiers: readonly RefundTier[]): string[] {
  const problems: string[] = [];
  const ordered = [...tiers].sort((a, b) => b.daysBeforeArrival - a.daysBeforeArrival);
  if (new Set(tiers.map((tier) => tier.daysBeforeArrival)).size !== tiers.length) {
    problems.push('each tier needs its own daysBeforeArrival');
  }
  for (let index = 1; index < ordered.length; index += 1) {
    if (ordered[index]!.refundPercent > ordered[index - 1]!.refundPercent) {
      problems.push('a refund never grows as arrival nears');
      break;
    }
  }
  return problems;
}

const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * BOOK-022: `XXXX-XXXX` from Crockford's alphabet, which has no I, L, O or
 * U to misread on the phone. Random, so it says nothing about how many
 * bookings exist or when this one was made; unique by constraint.
 */
export function bookingReference(randomBytes: (size: number) => Uint8Array): string {
  const bytes = randomBytes(8);
  let reference = '';
  for (let index = 0; index < 8; index += 1) {
    reference += REFERENCE_ALPHABET[bytes[index]! % 32];
    if (index === 3) {
      reference += '-';
    }
  }
  return reference;
}
