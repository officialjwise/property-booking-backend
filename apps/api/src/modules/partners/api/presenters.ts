import {
  asIsoDateTime,
  type PartnerAccessLogEntryView,
  type PartnerCredentialView,
  type PartnerScopeView,
  type PartnerView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { AccessLogRecord, PartnerRecord } from '../application/partner-registry.use-cases';
import { credentialStatus, normalisedScope } from '../domain/partner-rules';
import type {
  PartnerCredentialEntity,
  PartnerScopeEntity,
} from '../infrastructure/partner.entities';

/* Every view is built field by field: no entity is returned or spread. */

export function presentScope(scope: PartnerScopeEntity): PartnerScopeView {
  const facts = normalisedScope(scope.fields, scope.intents);
  return {
    version: scope.version,
    fields: facts.fields,
    intents: facts.intents,
    approvedAt: asIsoDateTime(scope.approvedAt),
    reason: scope.reason,
  };
}

export function presentPartner(record: PartnerRecord): PartnerView {
  const { partner, scope, accessRefusal } = record;
  return {
    id: partner.id as Uuid,
    legalName: partner.legalName,
    type: partner.type,
    contactName: partner.contactName,
    contactEmail: partner.contactEmail,
    contractReference: partner.contractReference,
    contractStartsAt: partner.contractStartsAt ? asIsoDateTime(partner.contractStartsAt) : null,
    contractEndsAt: partner.contractEndsAt ? asIsoDateTime(partner.contractEndsAt) : null,
    scope: scope ? presentScope(scope) : null,
    rateLimitPerMinute: partner.rateLimitPerMinute,
    dailyItemVolume: partner.dailyItemVolume,
    state: partner.state,
    accessRefusal,
    createdAt: asIsoDateTime(partner.createdAt),
    version: partner.version,
  };
}

/** Never the secret, never its hash. */
export function presentCredential(
  credential: PartnerCredentialEntity,
  now: Date,
): PartnerCredentialView {
  return {
    id: credential.id as Uuid,
    partnerId: credential.partnerId as Uuid,
    environment: credential.environment,
    integration: credential.integration,
    keyId: credential.keyId,
    status: credentialStatus(credential, now),
    createdAt: asIsoDateTime(credential.createdAt),
    retiresAt: credential.retiresAt ? asIsoDateTime(credential.retiresAt) : null,
    revokedAt: credential.revokedAt ? asIsoDateTime(credential.revokedAt) : null,
    replacesCredentialId: (credential.replacesCredentialId as Uuid | null) ?? null,
  };
}

export function presentAccessLogEntry(record: AccessLogRecord): PartnerAccessLogEntryView {
  const { entry } = record;
  return {
    id: entry.id as Uuid,
    credentialKeyId: record.keyId,
    method: entry.method,
    route: entry.route,
    statusCode: entry.statusCode,
    refusal: entry.refusal,
    itemsServed: entry.itemsServed,
    correlationId: entry.correlationId,
    at: asIsoDateTime(entry.at),
  };
}
