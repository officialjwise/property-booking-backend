import {
  ProfileImageStatus,
  asIsoDateTime,
  type IsoDate,
  type PublicStorefront,
  type StorefrontAssetView,
  type StorefrontContentStandardView,
  type StorefrontRevisionView,
  type StorefrontView,
  type TrustSignal,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { StorefrontRecord } from '../application/storefront.use-cases';
import type { PublicStorefrontRecord } from '../application/public-storefront.use-cases';
import type {
  StorefrontAssetEntity,
  StorefrontContentStandardEntity,
  StorefrontRevisionEntity,
} from '../infrastructure/storefront.entities';

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null) => (value ? asIsoDateTime(value) : null);

export function presentRevision(revision: StorefrontRevisionEntity): StorefrontRevisionView {
  return {
    id: uuid(revision.id),
    organizationId: uuid(revision.organizationId),
    version: revision.version,
    status: revision.status,
    tagline: revision.tagline,
    about: revision.about,
    accentColour: revision.accentColour,
    logoAssetId: revision.logoAssetId ? uuid(revision.logoAssetId) : null,
    bannerAssetId: revision.bannerAssetId ? uuid(revision.bannerAssetId) : null,
    contentStandardVersion: revision.contentStandardVersion,
    submittedAt: asIsoDateTime(revision.submittedAt),
    decidedAt: instant(revision.decidedAt),
    decisionReason: revision.decisionReason,
  };
}

export function presentStorefront(record: StorefrontRecord): StorefrontView {
  return {
    organizationId: uuid(record.storefront.organizationId),
    slug: record.slug.slug,
    live: record.standing.unmet.length === 0,
    unmetConditions: [...record.standing.unmet],
    approvedRevision: record.standing.approved ? presentRevision(record.standing.approved) : null,
    pendingRevision: record.pending ? presentRevision(record.pending) : null,
    createdAt: asIsoDateTime(record.storefront.createdAt),
  };
}

export function presentAsset(asset: StorefrontAssetEntity): StorefrontAssetView {
  return {
    id: uuid(asset.id),
    kind: asset.kind,
    status: asset.status,
    contentType: asset.contentType,
    byteSize: asset.byteSize,
    uploadedAt: asIsoDateTime(asset.uploadedAt),
    url:
      asset.status === ProfileImageStatus.Approved
        ? `/organizations/${asset.organizationId}/storefront/assets/${asset.id}`
        : null,
  };
}

/**
 * The public storefront, field by field from an allowlist (ADS-001 to
 * ADS-004). Nothing here is spread from an entity, so a column added to any
 * table this reads from cannot reach the public by default. No evidence, no
 * address or coordinate, no person's name, account or contact detail: a
 * licence is shown by its own particulars only.
 */
export function presentPublicStorefront(record: PublicStorefrontRecord): PublicStorefront {
  const { content, standing } = record;
  const assetUrl = (assetId: string | null) =>
    assetId ? `/storefronts/${record.slug}/assets/${assetId}` : null;
  return {
    slug: record.slug,
    organization: {
      id: uuid(record.organizationId),
      displayName: standing.displayName,
      type: standing.type,
      countryCode: standing.countryCode,
    },
    tagline: content.tagline,
    about: content.about,
    accentColour: content.accentColour,
    logoUrl: assetUrl(content.logoAssetId),
    bannerUrl: assetUrl(content.bannerAssetId),
    trustSignals: record.trustSignals.flatMap((summary): TrustSignal[] =>
      summary.level !== null && summary.validUntil !== null
        ? [
            {
              subjectType: summary.subjectType,
              level: summary.level,
              validUntil: summary.validUntil,
            },
          ]
        : [],
    ),
    licenceRequired: record.licenceRequired,
    licences: record.licences.map(({ profile }) => ({
      number: profile.licenceNumber ?? '',
      class: profile.licenceClass ?? '',
      issuingAuthority: profile.licenceIssuingAuthority ?? '',
      expiresOn: (profile.licenceExpiresOn ?? '') as IsoDate,
    })),
    updatedAt: asIsoDateTime(content.decidedAt ?? content.submittedAt),
  };
}

export function presentContentStandard(
  standard: StorefrontContentStandardEntity,
): StorefrontContentStandardView {
  return {
    version: standard.version,
    text: standard.text,
    screenedPhrases: [...standard.screenedPhrases],
    isPlaceholder: standard.isPlaceholder,
    createdAt: asIsoDateTime(standard.createdAt),
  };
}
