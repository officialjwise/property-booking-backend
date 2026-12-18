import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { LeadsModule } from '@/modules/leads/public';
import { ListingsModule } from '@/modules/listings/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PropertiesModule } from '@/modules/properties/public';
import { ViewingsController } from './api/viewings.controller';
import { ViewingCounts } from './application/viewing-counts';
import {
  ListTravelStatusesUseCase,
  RecordTravelStatusUseCase,
} from './application/travel.use-cases';
import { ViewingAddressRelease } from './application/viewing-address-release';
import { ViewingMemberRemovalHandler } from './application/viewing-reactions';
import {
  GetViewingSettingsUseCase,
  UpdateViewingSettingsUseCase,
  ViewingSettingsReader,
} from './application/viewing-settings.use-cases';
import {
  Attendance,
  ViewingDirectory,
  ViewingSlots,
  ViewingTaskHooks,
} from './application/viewing-support';
import {
  AssignViewingUseCase,
  CancelViewingUseCase,
  CompleteViewingUseCase,
  ConfirmViewingUseCase,
  CreateViewingUseCase,
  GetViewingUseCase,
  ListViewingAssignmentsUseCase,
  ListViewingsUseCase,
  ProposeViewingTimeUseCase,
  RequestViewingUseCase,
  UpdateViewingUseCase,
  ViewingNames,
} from './application/viewing.use-cases';

import { ViewingNotifications } from './application/viewing-notifications';
/**
 * Viewings (TRK-001 to TRK-015): an appointment to see a property, arranged
 * inside a lead's conversation. Attendees' calendars are held by a database
 * exclusion constraint. Live tracking is bounded by a viewing and learns of
 * every change to it through `ViewingTaskHooks`.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    OrganizationsModule,
    OutboxModule,
    PropertiesModule,
    ListingsModule,
    LeadsModule,
  ],
  controllers: [ViewingsController],
  providers: [
    ViewingCounts,
    ViewingSlots,
    ViewingTaskHooks,
    ViewingNotifications,
    ViewingDirectory,
    Attendance,
    ViewingNames,
    ViewingSettingsReader,
    ViewingAddressRelease,
    RequestViewingUseCase,
    CreateViewingUseCase,
    GetViewingUseCase,
    ListViewingsUseCase,
    UpdateViewingUseCase,
    ProposeViewingTimeUseCase,
    ConfirmViewingUseCase,
    CancelViewingUseCase,
    CompleteViewingUseCase,
    AssignViewingUseCase,
    ListViewingAssignmentsUseCase,
    RecordTravelStatusUseCase,
    ListTravelStatusesUseCase,
    GetViewingSettingsUseCase,
    UpdateViewingSettingsUseCase,
    ViewingMemberRemovalHandler,
  ],
  exports: [ViewingCounts, ViewingTaskHooks, ViewingDirectory],
})
export class ViewingsModule {}
