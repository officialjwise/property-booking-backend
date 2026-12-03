import {
  TravelStatus,
  ViewingSide,
  ViewingStatus,
} from '@officialjwise/property-booking-contracts';
import {
  ADDRESS_RELEASING_STATUSES,
  confirmingSide,
  mayComplete,
  mayPropose,
  mayReportTravel,
  statusAfterTravel,
} from './viewing-lifecycle';

const ALL = Object.values(ViewingStatus);

describe('the viewing lifecycle (TRK-003 to TRK-015)', () => {
  it('is confirmed by the side that did not suggest the time, and only while one is awaiting it', () => {
    expect(confirmingSide(ViewingStatus.Requested)).toBe(ViewingSide.Organization);
    expect(confirmingSide(ViewingStatus.Proposed)).toBe(ViewingSide.Seeker);
    for (const status of ALL.filter(
      (status) => status !== ViewingStatus.Requested && status !== ViewingStatus.Proposed,
    )) {
      expect(confirmingSide(status)).toBeNull();
    }
  });

  it('takes a new time until the attendee sets off, and never after it is over', () => {
    expect(ALL.filter(mayPropose)).toEqual([
      ViewingStatus.Requested,
      ViewingStatus.Proposed,
      ViewingStatus.Confirmed,
    ]);
  });

  it('takes travel status and completion only while agreed and not over', () => {
    const live = [
      ViewingStatus.Confirmed,
      ViewingStatus.AgentEnRoute,
      ViewingStatus.Arrived,
      ViewingStatus.InProgress,
    ];
    expect(ALL.filter(mayReportTravel)).toEqual(live);
    expect(ALL.filter(mayComplete)).toEqual(live);
  });

  it('moves forward with travel and never back (TRK-011, TRK-012)', () => {
    expect(statusAfterTravel(ViewingStatus.Confirmed, TravelStatus.OnTheWay)).toBe(
      ViewingStatus.AgentEnRoute,
    );
    expect(statusAfterTravel(ViewingStatus.AgentEnRoute, TravelStatus.RunningLate)).toBe(
      ViewingStatus.AgentEnRoute,
    );
    expect(statusAfterTravel(ViewingStatus.Confirmed, TravelStatus.Arrived)).toBe(
      ViewingStatus.Arrived,
    );
    expect(statusAfterTravel(ViewingStatus.Arrived, TravelStatus.OnTheWay)).toBe(
      ViewingStatus.Arrived,
    );
    expect(statusAfterTravel(ViewingStatus.Arrived, TravelStatus.ViewingStarted)).toBe(
      ViewingStatus.InProgress,
    );
    // Finishing is said in person; completion is a separate, deliberate act.
    expect(statusAfterTravel(ViewingStatus.InProgress, TravelStatus.ViewingFinished)).toBe(
      ViewingStatus.InProgress,
    );
  });

  it('releases the address once agreed, and keeps it released after the visit', () => {
    expect(ADDRESS_RELEASING_STATUSES).toContain(ViewingStatus.Completed);
    for (const status of [
      ViewingStatus.Requested,
      ViewingStatus.Proposed,
      ViewingStatus.Cancelled,
      ViewingStatus.NoShow,
    ]) {
      expect(ADDRESS_RELEASING_STATUSES).not.toContain(status);
    }
  });
});
