import type { MessageEvent } from '@nestjs/common';
import {
  OrganizationRole,
  TrackingCaptureMechanism,
  TrackingPurpose,
  VerificationSubjectType,
  asIsoDate,
  asIsoDateTime,
  asUuid,
  type LocationSampleRequest,
  type TrackingStreamEvent,
} from '@officialjwise/property-booking-contracts';
import { DateTime } from 'luxon';
import type { Observable } from 'rxjs';
import type { UserSubject } from '../../src/modules/authorization/domain/subject';
import { PutAgentProfileUseCase } from '../../src/modules/organizations/public';
import {
  GrantTrackingConsentUseCase,
  OpenTrackingSessionUseCase,
} from '../../src/modules/tracking/application/tracking.use-cases';
import {
  AssignViewingUseCase,
  ConfirmViewingUseCase,
  RequestViewingUseCase,
} from '../../src/modules/viewings/application/viewing.use-cases';
import type { ApplicationHarness } from './identity-harness';
import { enquire, leadWorld, type LeadWorld } from './lead-flows';
import { addMember, person, type Person } from './organization-flows';
import { approve, submittedCase } from './verification-flows';

export interface ViewingWorld extends LeadWorld {
  /** A second licensed agent at the agency, who can take a viewing over. */
  readonly colleague: Person;
  /** An agency member with no licence: attends only as the second attendee. */
  readonly assistant: Person;
}

/** The lead world with two more agency members. */
export async function viewingWorld(harness: ApplicationHarness): Promise<ViewingWorld> {
  const world = await leadWorld(harness);
  const colleague = await person(harness, 'colleague@agency.test');
  await addMember(harness, world.agent, world.agency, colleague, OrganizationRole.Agent);
  const { profile } = await harness.moduleRef
    .get(PutAgentProfileUseCase)
    .execute(await world.agent.subject(), world.agency, colleague.userId, {
      licenceNumber: 'REAC/B/2026/78',
      licenceClass: 'broker',
      issuingAuthority: 'Real Estate Agency Council',
      licenceExpiresOn: asIsoDate('2027-12-31'),
    });
  const licenceCase = await submittedCase(
    harness,
    world.agent,
    world.agency,
    VerificationSubjectType.AgencyLicence,
    profile.id,
  );
  await approve(harness, world.officer, licenceCase, 200);
  const assistant = await person(harness, 'assistant@agency.test');
  await addMember(harness, world.agent, world.agency, assistant, OrganizationRole.Agent);
  return { ...world, colleague, assistant };
}

/** A wall-clock time on the test property's clock (Africa/Accra), minutes from now. */
export function localIn(harness: ApplicationHarness, minutes: number): string {
  return DateTime.fromMillis(harness.clock.nowMs() + minutes * 60_000, { zone: 'Africa/Accra' })
    .startOf('minute')
    .toFormat("yyyy-MM-dd'T'HH:mm");
}

export interface ConfirmedViewing {
  readonly viewingId: string;
  /** Subjects read before any clock change, so they outlive their access tokens. */
  readonly seeker: UserSubject;
  readonly agent: UserSubject;
}

/**
 * The seeker enquires about a listing and asks to see it `startsInMinutes`
 * from now for an hour; the agency assigns its agent, optionally with a
 * second attendee, and confirms.
 */
export async function confirmedViewing(
  harness: ApplicationHarness,
  world: LeadWorld,
  options: {
    readonly listingId?: string;
    readonly startsInMinutes?: number;
    readonly secondAttendeeUserId?: string | null;
  } = {},
): Promise<ConfirmedViewing> {
  const seeker = await world.seeker.subject();
  const agent = await world.agent.subject();
  const listingId = options.listingId ?? world.rentListingId;
  await enquire(harness, seeker, listingId);
  const requested = await harness.moduleRef.get(RequestViewingUseCase).execute(seeker, {
    listingId,
    localStart: localIn(harness, options.startsInMinutes ?? 60),
    durationMinutes: 60,
  });
  const viewingId = requested.viewing.id;
  await harness.moduleRef.get(AssignViewingUseCase).execute(agent, viewingId, {
    assigneeUserId: world.agent.userId,
    secondAttendeeUserId: options.secondAttendeeUserId ?? null,
  });
  await harness.moduleRef.get(ConfirmViewingUseCase).execute(agent, viewingId);
  return { viewingId, seeker, agent };
}

/** The seeker asks for the agent's position; the agent consents, naming `recipients`. */
export async function liveSession(
  harness: ApplicationHarness,
  viewing: ConfirmedViewing,
  recipients: readonly string[],
  durationMinutes = 180,
): Promise<string> {
  const opened = await harness.moduleRef
    .get(OpenTrackingSessionUseCase)
    .execute(viewing.seeker, viewing.viewingId);
  const sessionId = opened.state.session.id;
  await harness.moduleRef.get(GrantTrackingConsentUseCase).execute(viewing.agent, sessionId, {
    affirmed: true,
    purpose: TrackingPurpose.ViewingJourney,
    recipients: recipients.map(asUuid),
    captureMechanism: TrackingCaptureMechanism.InAppAffirmation,
    durationMinutes,
  });
  return sessionId;
}

/**
 * Coordinates no fixture uses, so a scan for them finds only what a sample
 * put somewhere.
 */
export const SAMPLE_LATITUDE = 5.581234;
export const SAMPLE_LONGITUDE = -0.201234;
export const COORDINATE_TRACES = ['5.581234', '5.58123', '-0.201234', '-0.20123'];

/** A reading taken now, near the property. */
export function reading(
  harness: ApplicationHarness,
  sequence: number,
  overrides: Partial<LocationSampleRequest> = {},
): LocationSampleRequest {
  return {
    latitude: SAMPLE_LATITUDE,
    longitude: SAMPLE_LONGITUDE,
    accuracyMetres: 20,
    recordedAt: asIsoDateTime(harness.clock.now()),
    sequence,
    ...overrides,
  };
}

/** Collects a stream's events as they arrive. */
export interface Followed {
  readonly events: TrackingStreamEvent[];
  readonly completed: () => boolean;
  stop(): void;
}

export function follow(stream: Observable<MessageEvent>): Followed {
  const events: TrackingStreamEvent[] = [];
  let completed = false;
  const subscription = stream.subscribe({
    next: (message) => events.push(message.data as TrackingStreamEvent),
    complete: () => {
      completed = true;
    },
  });
  return { events, completed: () => completed, stop: () => subscription.unsubscribe() };
}

/** Waits, in real time, until `condition` holds; fails after `timeoutMs`. */
export async function eventually(
  condition: () => boolean,
  timeoutMs = 5_000,
  what = 'the condition',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
