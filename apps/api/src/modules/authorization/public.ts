/**
 * The authorization module's public surface: the subject model, the action
 * catalogue, the decision function, the route decorators for early rejection,
 * and tenant scoping for the data access layer.
 */
export { AuthorizationModule } from './authorization.module';
export { AuthorizationService } from './application/authorization.service';
export {
  MembershipResolverRegistry,
  type MembershipResolver,
} from './application/membership-resolver.registry';

export { Action, ALL_ACTIONS } from './domain/actions';
export { DenialReason, type Decision, type Denial } from './domain/decision';
export { evaluate } from './domain/evaluate';
export { OrganizationScope, type SystemTask } from './domain/organization-scope';
export {
  ACTION_RESOURCE_TYPES,
  type AgentProfileResource,
  type BookingResource,
  type ConversationResource,
  type LeadResource,
  type OfferResource,
  type TrackingSessionResource,
  type ViewingResource,
  type InvitationResource,
  type ManagedAccountResource,
  type MandateResource,
  type MembershipResource,
  type MfaFactorResource,
  type ModeratedContentResource,
  type ModerationAppealResource,
  type ModerationDecisionResource,
  type ModerationFlagResource,
  type OrganizationResource,
  type PlatformRoleAssignmentResource,
  type Resource,
  type ResourceFor,
  type ResourceType,
  type SessionResource,
  type SupportCaseResource,
  type ImpersonationResource,
  type UserResource,
  type VerificationCaseResource,
  type WorkQueueResource,
} from './domain/resources';
export {
  STEP_UP_ACTIONS,
  STEP_UP_WINDOW_SECONDS,
  isStepUpFresh,
  stepUpValidUntil,
} from './domain/step-up';
export {
  ANONYMOUS,
  holdsEffectiveRole,
  holdsInertRole,
  userSubject,
  type AnonymousSubject,
  type OrganizationMembership,
  type PartnerSubject,
  type Subject,
  type SubjectAuthentication,
  type UserSubject,
  type UserSubjectInput,
} from './domain/subject';

export {
  CurrentSubject,
  CurrentUser,
  IS_PUBLIC_KEY,
  OPTIONAL_SESSION_KEY,
  OptionalSession,
  Public,
  RequireStepUp,
  Roles,
} from './api/decorators';
export { RolesGuard, StepUpGuard } from './api/guards';
export { attachSubject, subjectFrom } from './api/subject-request';

export {
  TenantScopedRepository,
  type ScopedFindOptions,
  type ScopedLock,
} from './infrastructure/tenant-scoped-repository';
