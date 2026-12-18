import { Module } from '@nestjs/common';
import { JobsModule } from '@/common/jobs/jobs.module';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { BookingsModule } from '@/modules/bookings/public';
import { IdentityModule } from '@/modules/identity/public';
import { ListingsModule } from '@/modules/listings/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { OutboxModule } from '@/modules/outbox/public';
import { PropertiesModule } from '@/modules/properties/public';
import { SettingsModule } from '@/modules/settings/public';
import {
  AcceptanceNoticeController,
  ConversationsController,
  EnquiriesController,
  LeadsController,
  OffersController,
} from './api/leads.controller';
import { RealtimeGateway } from './api/realtime.gateway';
import {
  ConversationReader,
  GetConversationUseCase,
  ListConversationMessagesUseCase,
  ListMyConversationsUseCase,
  ListOrganizationConversationsUseCase,
  MarkConversationReadUseCase,
  OpenBookingConversationUseCase,
  SendMessageUseCase,
} from './application/conversation.use-cases';
import { DiscloseContactUseCase } from './application/disclosure.use-cases';
import { CreateEnquiryUseCase, ListMyEnquiriesUseCase } from './application/enquiry.use-cases';
import { LiveConversations } from './application/live-conversations';
import { ConversationNotifications } from './application/conversation-notifications';
import { LeadCounts } from './application/lead-counts';
import { LeadDirectory } from './application/lead-directory';
import {
  LeadEscalationNoticeHandler,
  LeadMemberRemovalHandler,
  LeadSweepJob,
} from './application/lead-jobs';
import { ContactPolicies, LeadWorkers } from './application/lead-support';
import {
  AssignLeadUseCase,
  GetLeadSettingsUseCase,
  GetLeadStatisticsUseCase,
  GetLeadUseCase,
  LeadNames,
  ListLeadEnquiriesUseCase,
  ListLeadEventsUseCase,
  ListLeadsUseCase,
  UpdateLeadSettingsUseCase,
  UpdateLeadUseCase,
} from './application/lead.use-cases';
import {
  AcceptanceNotices,
  AddAcceptanceNoticeUseCase,
  CounterOfferUseCase,
  CreateOfferUseCase,
  GetAcceptanceNoticeUseCase,
  GetOfferUseCase,
  ListOffersUseCase,
  RespondToOfferUseCase,
  WithdrawOfferUseCase,
} from './application/offer.use-cases';

/**
 * Enquiries, leads, conversations, offers and contact disclosure (LEAD-001
 * to LEAD-026, MSG-001 to MSG-011). Nothing here reserves anything: an
 * enquiry is a question, a lead is the organization's working of it, and an
 * accepted offer is the start of a process subject to contract.
 */
@Module({
  imports: [
    JobsModule,
    AuditModule,
    AuthorizationModule,
    OutboxModule,
    IdentityModule,
    OrganizationsModule,
    PropertiesModule,
    ListingsModule,
    BookingsModule,
    SettingsModule,
  ],
  controllers: [
    EnquiriesController,
    LeadsController,
    ConversationsController,
    OffersController,
    AcceptanceNoticeController,
  ],
  providers: [
    ContactPolicies,
    LeadCounts,
    LeadWorkers,
    LeadDirectory,
    LeadNames,
    CreateEnquiryUseCase,
    ListMyEnquiriesUseCase,
    DiscloseContactUseCase,
    ListLeadsUseCase,
    GetLeadUseCase,
    UpdateLeadUseCase,
    AssignLeadUseCase,
    ListLeadEventsUseCase,
    ListLeadEnquiriesUseCase,
    GetLeadSettingsUseCase,
    UpdateLeadSettingsUseCase,
    GetLeadStatisticsUseCase,
    ConversationReader,
    GetConversationUseCase,
    OpenBookingConversationUseCase,
    ListOrganizationConversationsUseCase,
    ListMyConversationsUseCase,
    ListConversationMessagesUseCase,
    ConversationNotifications,
    SendMessageUseCase,
    MarkConversationReadUseCase,
    LiveConversations,
    RealtimeGateway,
    AcceptanceNotices,
    CreateOfferUseCase,
    GetOfferUseCase,
    ListOffersUseCase,
    RespondToOfferUseCase,
    CounterOfferUseCase,
    WithdrawOfferUseCase,
    AddAcceptanceNoticeUseCase,
    GetAcceptanceNoticeUseCase,
    LeadSweepJob,
    LeadEscalationNoticeHandler,
    LeadMemberRemovalHandler,
  ],
  exports: [LeadCounts, LeadDirectory, LeadWorkers],
})
export class LeadsModule {}
