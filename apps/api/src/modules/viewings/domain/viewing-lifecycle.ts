import {
  TravelStatus,
  ViewingSide,
  ViewingStatus,
} from '@officialjwise/property-booking-contracts';

/**
 * TRK-002: a viewing's lifecycle. Requested by the person, or proposed by the
 * organization; confirmed by the person; then en route, arrived, in progress
 * as the attendee reports it by hand; and finally completed, a no-show, or
 * cancelled by either side before it happens.
 */

/** Not yet over: can still be moved, cancelled or attended. */
export const OPEN_VIEWING_STATUSES: readonly ViewingStatus[] = [
  ViewingStatus.Requested,
  ViewingStatus.Proposed,
  ViewingStatus.Confirmed,
  ViewingStatus.AgentEnRoute,
  ViewingStatus.Arrived,
  ViewingStatus.InProgress,
];

/** Agreed by both sides and not yet over: a live task, the only kind tracking may attach to (TRK-016). */
export const LIVE_VIEWING_STATUSES: readonly ViewingStatus[] = [
  ViewingStatus.Confirmed,
  ViewingStatus.AgentEnRoute,
  ViewingStatus.Arrived,
  ViewingStatus.InProgress,
];

/** On these, a precise address is released to the person viewing (PROP-037). */
export const ADDRESS_RELEASING_STATUSES: readonly ViewingStatus[] = [
  ...LIVE_VIEWING_STATUSES,
  ViewingStatus.Completed,
];

export function isOpenViewing(status: ViewingStatus): boolean {
  return OPEN_VIEWING_STATUSES.includes(status);
}

export function isLiveViewing(status: ViewingStatus): boolean {
  return LIVE_VIEWING_STATUSES.includes(status);
}

/** A new slot may be proposed until the attendee is on the way. */
export function mayPropose(status: ViewingStatus): boolean {
  return (
    status === ViewingStatus.Requested ||
    status === ViewingStatus.Proposed ||
    status === ViewingStatus.Confirmed
  );
}

/**
 * TRK-006: a time is confirmed by the side that did not suggest it. A
 * requested viewing carries the seeker's time, so the organization confirms
 * it; a proposed one carries the organization's, so the seeker does. Null
 * when the viewing is not awaiting confirmation.
 */
export function confirmingSide(status: ViewingStatus): ViewingSide | null {
  return status === ViewingStatus.Requested
    ? ViewingSide.Organization
    : status === ViewingStatus.Proposed
      ? ViewingSide.Seeker
      : null;
}

export function mayComplete(status: ViewingStatus): boolean {
  return LIVE_VIEWING_STATUSES.includes(status);
}

/** Travel status is reported only for a live viewing, and never depends on location (TRK-013). */
export function mayReportTravel(status: ViewingStatus): boolean {
  return LIVE_VIEWING_STATUSES.includes(status);
}

/**
 * The viewing's status after a travel report. Forward only: a late report of
 * "on the way" never moves an arrived viewing back.
 */
export function statusAfterTravel(current: ViewingStatus, travel: TravelStatus): ViewingStatus {
  const order: readonly ViewingStatus[] = [
    ViewingStatus.Confirmed,
    ViewingStatus.AgentEnRoute,
    ViewingStatus.Arrived,
    ViewingStatus.InProgress,
  ];
  const target: ViewingStatus | null =
    travel === TravelStatus.OnTheWay
      ? ViewingStatus.AgentEnRoute
      : travel === TravelStatus.Arrived
        ? ViewingStatus.Arrived
        : travel === TravelStatus.ViewingStarted
          ? ViewingStatus.InProgress
          : null;
  if (target === null) {
    return current;
  }
  return order.indexOf(target) > order.indexOf(current) ? target : current;
}
