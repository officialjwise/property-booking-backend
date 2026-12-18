import { Inject, Injectable, Logger } from '@nestjs/common';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import type { Action } from '../domain/actions';
import { DenialReason, type Decision, type Denial } from '../domain/decision';
import { evaluate } from '../domain/evaluate';
import type { ResourceFor, ResourceType } from '../domain/resources';
import type { Subject } from '../domain/subject';

const RESOURCE_NAMES: Readonly<Record<ResourceType, string>> = {
  user: 'Account',
  session: 'Session',
  mfa_factor: 'Factor',
  managed_account: 'Account',
  mfa_reset_request: 'Reset request',
  support_case: 'Support case',
  impersonation: 'Impersonation',
  setting_change: 'Setting change',
  platform_role_assignment: 'Role assignment',
  organization: 'Organization',
  organization_membership: 'Membership',
  organization_invitation: 'Invitation',
  agent_profile: 'Agent profile',
  verification_case: 'Verification case',
  work_queue: 'Queue',
  mandate: 'Mandate',
  moderated_content: 'Content',
  moderation_flag: 'Flag',
  moderation_decision: 'Decision',
  moderation_appeal: 'Appeal',
  property: 'Property',
  unit: 'Unit',
  listing: 'Listing',
  media: 'Media',
  listing_review: 'Review',
  storefront_review: 'Storefront revision',
  search_promotion: 'Promotion',
  lead: 'Lead',
  conversation: 'Conversation',
  offer: 'Offer',
  viewing: 'Viewing',
  tracking_session: 'Tracking session',
  platform_setting: 'Setting',
  booking: 'Booking',
};

/**
 * The check every use-case makes before it acts.
 *
 * Route guards may reject early, but this is the decision that counts: it
 * runs against the specific resource the use-case loaded, at the moment it is
 * about to change it.
 */
@Injectable()
export class AuthorizationService {
  private readonly logger = new Logger(AuthorizationService.name);

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /**
   * Throws an `AppError` unless the subject may perform the action on the
   * resource: `UNAUTHENTICATED`, `STEP_UP_REQUIRED`, `MFA_ENROLMENT_REQUIRED`,
   * `FORBIDDEN`, or `NOT_FOUND` where the resource's existence is privileged.
   */
  ensure<A extends Action>(subject: Subject, action: A, resource: ResourceFor<A>): void {
    const decision = this.decide(subject, action, resource);
    if (decision.allowed) {
      return;
    }
    this.logger.log(
      `denied ${action} on ${resource.type} for ${describe(subject)}: ${decision.reason}`,
    );
    throw toAppError(decision, resource.type);
  }

  can<A extends Action>(subject: Subject, action: A, resource: ResourceFor<A>): boolean {
    return this.decide(subject, action, resource).allowed;
  }

  private decide<A extends Action>(
    subject: Subject,
    action: A,
    resource: ResourceFor<A>,
  ): Decision {
    return evaluate(subject, action, resource, this.clock.now());
  }
}

function toAppError(decision: Denial, resourceType: ResourceType): AppError {
  if (decision.concealExistence) {
    return new AppError(ErrorCode.NOT_FOUND, `${RESOURCE_NAMES[resourceType]} does not exist.`);
  }
  switch (decision.reason) {
    case DenialReason.Unauthenticated:
      return new AppError(ErrorCode.UNAUTHENTICATED);
    case DenialReason.StepUpRequired:
      return new AppError(ErrorCode.STEP_UP_REQUIRED);
    case DenialReason.MfaEnrolmentRequired:
      return new AppError(ErrorCode.MFA_ENROLMENT_REQUIRED);
    case DenialReason.MfaMandatory:
      return new AppError(
        ErrorCode.FORBIDDEN,
        'Two-step verification is required while the account holds a staff role.',
      );
    default:
      return new AppError(ErrorCode.FORBIDDEN);
  }
}

function describe(subject: Subject): string {
  switch (subject.kind) {
    case 'user':
      return `user ${subject.userId}`;
    case 'partner':
      return `partner ${subject.partnerId}`;
    default:
      return 'anonymous';
  }
}
