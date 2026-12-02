import {
  asIsoDateTime,
  asUuid,
  type CurrentUserResponse,
  type SessionView,
} from '@officialjwise/property-booking-contracts';
import type { AccountView } from '../application/account/account-view';
import type { SessionEntity } from '../infrastructure/entities/session.entity';

/**
 * Response builders. Every field is chosen here by name, so a column added to
 * an entity is never exposed until someone decides it should be.
 */

export function presentAccount({ user, platformRoles }: AccountView): CurrentUserResponse {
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
    createdAt: asIsoDateTime(user.createdAt),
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
