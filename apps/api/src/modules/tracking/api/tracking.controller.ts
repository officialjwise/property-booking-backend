import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import type {
  CursorPage,
  LocationSampleResult,
  TrackingSessionView,
} from '@officialjwise/property-booking-contracts';
import type { Request, Response } from 'express';
import { writeEventStream } from '@/common/http/event-stream';
import { ApiErrors, ApiSession } from '@/common/http/openapi';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { uuidParam } from '@/common/validation/uuid.pipe';
import { CurrentUser, type UserSubject } from '@/modules/authorization/public';
import { TrackingStreams } from '../application/tracking-stream';
import {
  DeclineTrackingConsentUseCase,
  GetTrackingSessionUseCase,
  GrantTrackingConsentUseCase,
  ListViewingTrackingSessionsUseCase,
  OpenTrackingSessionUseCase,
  RevokeTrackingConsentUseCase,
  SubmitLocationSampleUseCase,
} from '../application/tracking.use-cases';
import { presentTrackingSession } from './presenters';
import {
  CreateTrackingSessionRequestDto,
  LocationSampleRequestDto,
  LocationSampleResultDto,
  TrackingConsentRequestDto,
  TrackingSessionPageDto,
  TrackingSessionViewDto,
} from './tracking.dto';

const DISABLED = [403, 'FEATURE_DISABLED while live tracking is switched off'] as const;
const CONCEALED = [404, 'No such session, or you are not one of its viewing’s people'] as const;
const ENDED = [410, 'TRACKING_SESSION_TERMINATED: the session has ended'] as const;
const NOT_SHARER = [
  403,
  'TRACKING_NOT_PARTICIPANT: only the person whose position would be shared; FEATURE_DISABLED',
] as const;

/**
 * Consented live location for a viewing. TRK-016 to TRK-042, ADR-0003,
 * ADR-0009. Behind `FEATURE_LIVE_TRACKING`. A position reaches only the
 * people its sharer named, only while the session is live, and every one
 * that does is logged. Manual travel status on the viewing never depends on
 * any of this.
 */
@ApiTags('Live tracking')
@ApiSession()
@Controller()
export class TrackingController {
  constructor(
    private readonly openSession: OpenTrackingSessionUseCase,
    private readonly getSession: GetTrackingSessionUseCase,
    private readonly listSessions: ListViewingTrackingSessionsUseCase,
    private readonly grantConsent: GrantTrackingConsentUseCase,
    private readonly declineConsent: DeclineTrackingConsentUseCase,
    private readonly revokeConsent: RevokeTrackingConsentUseCase,
    private readonly submitSample: SubmitLocationSampleUseCase,
    private readonly streams: TrackingStreams,
  ) {}

  @Post('tracking-sessions')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Ask for the attendee’s live location on a viewing',
    description:
      'By someone on a confirmed viewing, from shortly before it starts until it ends. Nothing is shared until ' +
      'the attendee consents on the session. One open session per viewing.',
  })
  @ApiCreatedResponse({ type: TrackingSessionViewDto })
  @ApiErrors(
    DISABLED,
    [404, 'No such viewing, or you are not on it'],
    [409, 'TRACKING_TASK_NOT_LIVE; CONFLICT when the viewing already has an open session'],
  )
  async open(
    @CurrentUser() subject: UserSubject,
    @Body() body: CreateTrackingSessionRequestDto,
  ): Promise<TrackingSessionView> {
    return presentTrackingSession(await this.openSession.execute(subject, body.viewingId));
  }

  @Get('viewings/:viewingId/tracking-sessions')
  @ApiOperation({
    summary: 'A viewing’s live location sessions',
    description: 'Newest first, for the viewing’s people. Cursor paginated.',
  })
  @ApiOkResponse({ type: TrackingSessionPageDto })
  @ApiErrors(
    DISABLED,
    [404, 'No such viewing, or you are not on it'],
    [422, 'An invalid cursor or limit'],
  )
  async list(
    @CurrentUser() subject: UserSubject,
    @Param('viewingId', uuidParam('viewingId')) viewingId: string,
    @Query() query: CursorPageQueryDto,
  ): Promise<CursorPage<TrackingSessionView>> {
    const page = await this.listSessions.execute(subject, viewingId, query);
    return { items: page.items.map(presentTrackingSession), pageInfo: { ...page.pageInfo } };
  }

  @Get('tracking-sessions/:sessionId')
  @ApiOperation({
    summary: 'A live location session',
    description:
      'A named recipient still on the viewing gets the newest position with its age, and an arrival range while ' +
      'the attendee is on the way; anyone else is told why there is none. Each position returned is logged.',
  })
  @ApiOkResponse({ type: TrackingSessionViewDto })
  @ApiErrors(DISABLED, CONCEALED)
  async get(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
  ): Promise<TrackingSessionView> {
    return presentTrackingSession(await this.getSession.execute(subject, sessionId));
  }

  @Post('tracking-sessions/:sessionId/consents')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Consent to share your position on this session',
    description:
      'By the attendee only, affirmatively, for this session only, naming who on the viewing may see it. It ' +
      'ends at the earliest of what you ask for, the server’s maximum, and the viewing’s end plus a grace period.',
  })
  @ApiCreatedResponse({ type: TrackingSessionViewDto })
  @ApiErrors(
    NOT_SHARER,
    CONCEALED,
    [409, 'CONFLICT when consent was already given; TRACKING_TASK_NOT_LIVE'],
    ENDED,
    [422, 'VALIDATION_FAILED, including a recipient who is not on the viewing'],
  )
  async consent(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
    @Body() body: TrackingConsentRequestDto,
  ): Promise<TrackingSessionView> {
    return presentTrackingSession(await this.grantConsent.execute(subject, sessionId, body));
  }

  @Post('tracking-sessions/:sessionId/refusals')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Decline to share your position',
    description: 'By the attendee, before consenting. The session ends; nothing was shared.',
  })
  @ApiCreatedResponse({ type: TrackingSessionViewDto })
  @ApiErrors(
    NOT_SHARER,
    CONCEALED,
    [409, 'CONFLICT when consent was already given: revoke it instead'],
    ENDED,
  )
  async decline(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
  ): Promise<TrackingSessionView> {
    return presentTrackingSession(await this.declineConsent.execute(subject, sessionId));
  }

  @Post('tracking-sessions/:sessionId/revocations')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Stop sharing your position',
    description:
      'Withdraws the consent. The session ends at once, every open stream is told, and no position is accepted ' +
      'or shown for it again.',
  })
  @ApiCreatedResponse({ type: TrackingSessionViewDto })
  @ApiErrors(
    NOT_SHARER,
    CONCEALED,
    [409, 'CONFLICT when nothing was consented: decline instead'],
    ENDED,
  )
  async revoke(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
  ): Promise<TrackingSessionView> {
    return presentTrackingSession(await this.revokeConsent.execute(subject, sessionId));
  }

  @Post('tracking-sessions/:sessionId/samples')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Send a position reading',
    description:
      'By the attendee’s device while the session is live. A reading less accurate than the threshold is ' +
      'refused; a replayed, out-of-order or already stale one is discarded and the response says why.',
  })
  @ApiCreatedResponse({ type: LocationSampleResultDto })
  @ApiErrors(
    [403, 'TRACKING_CONSENT_REQUIRED before consent; TRACKING_NOT_PARTICIPANT; FEATURE_DISABLED'],
    CONCEALED,
    ENDED,
    [
      422,
      'VALIDATION_FAILED, including a reading less accurate than the threshold or dated in the future',
    ],
  )
  async sample(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
    @Body() body: LocationSampleRequestDto,
  ): Promise<LocationSampleResult> {
    return this.submitSample.execute(subject, sessionId, body);
  }

  @Get('tracking-sessions/:sessionId/stream')
  @ApiProduces('text/event-stream')
  @ApiOperation({
    summary: 'Follow a session as it happens',
    description:
      'Server-sent events named `position`, `unavailable` and `terminated`, each carrying a TrackingStreamEvent ' +
      'as JSON. Every event is decided on the session as it then stands, on whichever server sends it; the ' +
      'stream closes after `terminated`, or once you may no longer see the session. Send the bearer token as on ' +
      'any other request.',
  })
  @ApiOkResponse({ description: 'A `text/event-stream` of TrackingStreamEvent.' })
  @ApiErrors(DISABLED, CONCEALED)
  async stream(
    @CurrentUser() subject: UserSubject,
    @Param('sessionId', uuidParam('sessionId')) sessionId: string,
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    // Authorized before a byte is written: a refusal is an ordinary error response.
    writeEventStream(request, response, await this.streams.open(subject, sessionId));
  }
}
