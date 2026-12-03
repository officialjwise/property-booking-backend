import { DateTime, IANAZone } from 'luxon';

/**
 * A viewing slot, on the property's clock (TRK-005).
 *
 * The person arranging it names a wall-clock start in the property's zone
 * and a duration. The instants follow from those and never the reverse, and
 * the server's own zone plays no part. A wall-clock time the property's clock
 * skips (spring forward) or shows twice (fall back) is refused rather than
 * guessed, so the time agreed is the time meant: the database derives the
 * same instants from the same reading and refuses a row where they differ.
 */
export interface Slot {
  readonly timeZone: string;
  /** `YYYY-MM-DDTHH:mm` on the property's clock. */
  readonly localStart: string;
  readonly durationMinutes: number;
  readonly startsAt: Date;
  /** Elapsed time from the start, so a slot across a clock change lasts what it says. */
  readonly endsAt: Date;
}

export type SlotProblem =
  | 'not_a_local_time'
  | 'unknown_time_zone'
  | 'time_does_not_exist'
  | 'time_is_ambiguous'
  | 'duration_out_of_range';

export const SLOT_DURATION_MINUTES = { min: 15, max: 240 } as const;

const LOCAL_FORMAT = "yyyy-LL-dd'T'HH:mm";
const LOCAL_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

export function resolveSlot(
  localStart: string,
  timeZone: string,
  durationMinutes: number,
): Slot | { readonly problem: SlotProblem } {
  if (!IANAZone.isValidZone(timeZone)) {
    return { problem: 'unknown_time_zone' };
  }
  if (
    !Number.isInteger(durationMinutes) ||
    durationMinutes < SLOT_DURATION_MINUTES.min ||
    durationMinutes > SLOT_DURATION_MINUTES.max
  ) {
    return { problem: 'duration_out_of_range' };
  }
  if (!LOCAL_PATTERN.test(localStart)) {
    return { problem: 'not_a_local_time' };
  }
  const reading = DateTime.fromFormat(localStart, LOCAL_FORMAT, { zone: timeZone });
  if (!reading.isValid) {
    return { problem: 'not_a_local_time' };
  }
  const candidates = reading.getPossibleOffsets();
  if (candidates.length === 0 || reading.toFormat(LOCAL_FORMAT) !== localStart) {
    return { problem: 'time_does_not_exist' };
  }
  if (candidates.length > 1) {
    return { problem: 'time_is_ambiguous' };
  }
  const startsAt = reading.toJSDate();
  return {
    timeZone,
    localStart,
    durationMinutes,
    startsAt,
    endsAt: new Date(startsAt.getTime() + durationMinutes * 60_000),
  };
}

/** The slot's start and end on a clock, the zone named by the caller. */
export function onClock(
  slot: Pick<Slot, 'startsAt' | 'endsAt'>,
  timeZone: string,
): { readonly localStart: string; readonly localEnd: string } {
  return {
    localStart: DateTime.fromJSDate(slot.startsAt, { zone: timeZone }).toFormat(LOCAL_FORMAT),
    localEnd: DateTime.fromJSDate(slot.endsAt, { zone: timeZone }).toFormat(LOCAL_FORMAT),
  };
}

/** Two slots overlap when their instants do, whatever their clocks say. Half-open. */
export function slotsOverlap(
  a: Pick<Slot, 'startsAt' | 'endsAt'>,
  b: Pick<Slot, 'startsAt' | 'endsAt'>,
): boolean {
  return a.startsAt.getTime() < b.endsAt.getTime() && b.startsAt.getTime() < a.endsAt.getTime();
}

/** A `tstzrange` literal for a slot, half-open. */
export function periodOf(slot: Pick<Slot, 'startsAt' | 'endsAt'>): string {
  return `[${slot.startsAt.toISOString()},${slot.endsAt.toISOString()})`;
}

export function isKnownTimeZone(timeZone: string): boolean {
  return IANAZone.isValidZone(timeZone);
}

/** Why a slot was refused, in words for the person who asked. */
export const SLOT_PROBLEM_MESSAGES: Readonly<Record<SlotProblem, string>> = {
  not_a_local_time: 'must be a wall-clock time, YYYY-MM-DDTHH:mm',
  unknown_time_zone: 'the property has no known time zone',
  time_does_not_exist: 'that time does not occur on the property’s clock that day',
  time_is_ambiguous: 'that time occurs twice on the property’s clock that day; choose another',
  duration_out_of_range: `must be ${SLOT_DURATION_MINUTES.min} to ${SLOT_DURATION_MINUTES.max} minutes`,
};
