import {
  asIsoDateTime,
  asUuid,
  type AccountStatusChangeResponse,
  type AccountWarningView,
  type MyWarningView,
  type ConsentRecordView,
  type ConsentState,
  type ConsentStateResponse,
  type CurrentUserResponse,
  type MfaFactorView,
  type MfaResetView,
  type PersonDetailView,
  type PersonView,
  type PlatformRoleAssignmentView,
  type SessionView,
} from '@officialjwise/property-booking-contracts';
import type { AccountView } from '../application/account/account-view';
import type { AccountStatusChange } from '../application/administration/account-status-changer';
import type { MfaResetRecord } from '../application/administration/mfa-resets';
import type {
  PersonDetailRecord,
  PersonRecord,
} from '../application/administration/people-directory';
import type { PurposeState } from '../application/consent/get-consent-state.use-case';
import { LAWFUL_BASIS_BY_PURPOSE, isWithdrawable } from '../domain/account';
import type { ConsentRecordEntity } from '../infrastructure/entities/consent-record.entity';
import type { MfaFactorEntity } from '../infrastructure/entities/mfa-factor.entity';
import type { AccountWarningEntity } from '../infrastructure/entities/account-warning.entity';
import type { SessionEntity } from '../infrastructure/entities/session.entity';
import type { UserPlatformRoleEntity } from '../infrastructure/entities/user-platform-role.entity';

/**
 * Response builders. Every field is chosen here by name, so a column added to
 * an entity is never exposed until someone decides it should be.
 */

export function presentAccount({ user, platformRoles, mfa }: AccountView): CurrentUserResponse {
  return {
    id: asUuid(user.id),
    status: user.status,
    email: required(user.email, 'email'),
    emailVerifiedAt: asIsoDateTime(required(user.emailVerifiedAt, 'emailVerifiedAt')),
    displayName: required(user.displayName, 'displayName'),
    phone: user.phone,
    locale: user.locale,
    timeZone: user.timeZone,
    acceptedTermsVersion: required(user.acceptedTermsVersion, 'acceptedTermsVersion'),
    acceptedPrivacyVersion: required(user.acceptedPrivacyVersion, 'acceptedPrivacyVersion'),
    platformRoles: [...platformRoles],
    mfa: { isEnabled: mfa.isEnabled, recoveryCodesRemaining: mfa.recoveryCodesRemaining },
    createdAt: asIsoDateTime(user.createdAt),
  };
}

/** An account as staff see it. Never its phone number, sessions or credentials. */
export function presentPerson({
  user,
  platformRoles,
  hasTwoStepVerification,
}: PersonRecord): PersonView {
  const instant = (value: Date | null) => (value ? asIsoDateTime(value) : null);
  return {
    id: asUuid(user.id),
    displayName: user.displayName,
    email: user.email,
    status: user.status,
    emailVerifiedAt: instant(user.emailVerifiedAt),
    platformRoles: [...platformRoles],
    hasTwoStepVerification,
    createdAt: asIsoDateTime(user.createdAt),
    suspendedAt: instant(user.suspendedAt),
    closedAt: instant(user.closedAt),
  };
}

export function presentPersonDetail(record: PersonDetailRecord): PersonDetailView {
  return {
    ...presentPerson(record),
    lastSignedInAt: record.lastSignedInAt ? asIsoDateTime(record.lastSignedInAt) : null,
    openSessions: record.openSessions,
  };
}

export function presentSession(session: SessionEntity, currentSessionId: string): SessionView {
  return {
    id: asUuid(session.id),
    isCurrent: session.id === currentSessionId,
    assuranceLevel: session.assuranceLevel,
    authenticationMethods: [...session.authenticationMethods],
    createdAt: asIsoDateTime(session.createdAt),
    lastRefreshedAt: session.lastRefreshedAt ? asIsoDateTime(session.lastRefreshedAt) : null,
    expiresAt: asIsoDateTime(session.expiresAt),
    userAgent: session.userAgent,
    sourceAddress: session.sourceAddress,
  };
}

/** The secret is never part of a view: it is shown once, by enrolment. */
export function presentMfaFactor(factor: MfaFactorEntity): MfaFactorView {
  return {
    id: asUuid(factor.id),
    type: factor.type,
    status: factor.status,
    createdAt: asIsoDateTime(factor.createdAt),
    activatedAt: factor.activatedAt ? asIsoDateTime(factor.activatedAt) : null,
  };
}

export function presentAccountStatusChange(
  change: AccountStatusChange,
): AccountStatusChangeResponse {
  return {
    userId: asUuid(change.userId),
    status: change.status,
    changedAt: asIsoDateTime(change.changedAt),
  };
}

export function presentRoleAssignment(
  assignment: UserPlatformRoleEntity,
): PlatformRoleAssignmentView {
  return {
    userId: asUuid(assignment.userId),
    role: assignment.role,
    grantedAt: asIsoDateTime(assignment.grantedAt),
    grantedBy: assignment.grantedBy ? asUuid(assignment.grantedBy) : null,
  };
}

export function presentConsentRecord(record: ConsentRecordEntity): ConsentRecordView {
  return {
    id: asUuid(record.id),
    purpose: record.purpose,
    decision: record.decision,
    lawfulBasis: record.lawfulBasis,
    noticeVersion: record.noticeVersion,
    captureMechanism: record.captureMechanism,
    recordedAt: asIsoDateTime(record.recordedAt),
  };
}

export function presentConsentState(states: readonly PurposeState[]): ConsentStateResponse {
  const byPurpose = new Map(states.map((state) => [state.purpose, state]));
  const present = (purpose: PurposeState['purpose']): ConsentState => {
    const state = byPurpose.get(purpose);
    if (!state) {
      throw new Error(`No consent state was loaded for ${purpose}`);
    }
    return {
      decision: state.latest?.decision ?? null,
      noticeVersion: state.latest?.noticeVersion ?? null,
      decidedAt: state.latest ? asIsoDateTime(state.latest.recordedAt) : null,
      lawfulBasis: LAWFUL_BASIS_BY_PURPOSE[purpose],
      currentNoticeVersion: state.currentNoticeVersion,
      isWithdrawable: isWithdrawable(purpose),
    };
  };
  return {
    termsOfService: present('terms_of_service'),
    privacyNotice: present('privacy_notice'),
    marketingEmail: present('marketing_email'),
  };
}

/**
 * The database guarantees these for an active account (constraint
 * `users_verified_account_complete`), so a null here is a bug worth a 500.
 */
function required<T>(value: T | null, field: string): T {
  if (value === null) {
    throw new Error(`An active account is missing ${field}`);
  }
  return value;
}

/** A reset request, field by field: never a factor, a secret or a code. */
export function presentMfaReset({ request, status }: MfaResetRecord): MfaResetView {
  return {
    id: asUuid(request.id),
    userId: asUuid(request.userId),
    status,
    reason: request.reason,
    requestedBy: asUuid(request.requestedBy),
    requestedAt: asIsoDateTime(request.requestedAt),
    expiresAt: asIsoDateTime(request.expiresAt),
    decidedBy: request.decidedBy ? asUuid(request.decidedBy) : null,
    decidedAt: request.decidedAt ? asIsoDateTime(request.decidedAt) : null,
    identityCheck: request.identityCheck,
    refusalReason: request.refusalReason,
  };
}

/** A warning, as staff see it (ADM-019). */
export function presentWarning(warning: AccountWarningEntity): AccountWarningView {
  return {
    id: asUuid(warning.id),
    userId: asUuid(warning.userId),
    reasonCode: warning.reasonCode,
    reason: warning.reason,
    issuedBy: asUuid(warning.issuedBy),
    issuedAt: asIsoDateTime(warning.issuedAt),
    withdrawnAt: warning.withdrawnAt ? asIsoDateTime(warning.withdrawnAt) : null,
    withdrawnBy: warning.withdrawnBy ? asUuid(warning.withdrawnBy) : null,
    withdrawalReason: warning.withdrawalReason,
  };
}

/** A warning, as the person given it sees it (ADM-022): no member of staff is named. */
export function presentMyWarning(warning: AccountWarningEntity): MyWarningView {
  return {
    id: asUuid(warning.id),
    reasonCode: warning.reasonCode,
    reason: warning.reason,
    issuedAt: asIsoDateTime(warning.issuedAt),
    withdrawnAt: warning.withdrawnAt ? asIsoDateTime(warning.withdrawnAt) : null,
    withdrawalReason: warning.withdrawalReason,
  };
}
