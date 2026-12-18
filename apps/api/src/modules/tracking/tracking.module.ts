import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { IdentityModule } from '@/modules/identity/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { PropertiesModule } from '@/modules/properties/public';
import { ViewingsModule } from '@/modules/viewings/public';
import { SettingsModule } from '@/modules/settings/public';
import { TrackingController } from './api/tracking.controller';
import { LiveLocations } from './application/live-location';
import { TrackingExpirySweepJob, TrackingSamplePurgeJob } from './application/tracking-jobs';
import { TrackingStreams } from './application/tracking-stream';
import { TrackingSessions } from './application/tracking-support';
import {
  DeclineTrackingConsentUseCase,
  GetTrackingSessionUseCase,
  GrantTrackingConsentUseCase,
  ListViewingTrackingSessionsUseCase,
  OpenTrackingSessionUseCase,
  RevokeTrackingConsentUseCase,
  SessionAccess,
  SubmitLocationSampleUseCase,
} from './application/tracking.use-cases';
import { TrackingBroker } from './infrastructure/tracking-broker';
import { TrackingAccessLog, TrackingSamples } from './infrastructure/tracking-store';

/**
 * Consented live location for a viewing (TRK-016 to TRK-042, INV-C). A
 * session is bounded by its viewing and ends in the same transaction as
 * whatever ends it: a revoked consent, a viewing completed, cancelled, moved
 * or reassigned, an account or organization suspended; expiry by the sweep.
 * Nodes tell each other through Postgres (ADR-0009).
 */
@Module({
  imports: [
    JobsModule,
    AuditModule,
    AuthorizationModule,
    IdentityModule,
    OrganizationsModule,
    PropertiesModule,
    ViewingsModule,
    SettingsModule,
  ],
  controllers: [TrackingController],
  providers: [
    TrackingBroker,
    TrackingSamples,
    TrackingAccessLog,
    TrackingSessions,
    LiveLocations,
    SessionAccess,
    TrackingStreams,
    OpenTrackingSessionUseCase,
    GetTrackingSessionUseCase,
    ListViewingTrackingSessionsUseCase,
    GrantTrackingConsentUseCase,
    DeclineTrackingConsentUseCase,
    RevokeTrackingConsentUseCase,
    SubmitLocationSampleUseCase,
    TrackingExpirySweepJob,
    TrackingSamplePurgeJob,
  ],
})
export class TrackingModule {}
