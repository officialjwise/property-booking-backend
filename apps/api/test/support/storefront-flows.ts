import {
  StorefrontAssetKind,
  StorefrontReviewOutcome,
} from '@officialjwise/property-booking-contracts';
import {
  DecideStorefrontRevisionUseCase,
  SubmitStorefrontRevisionUseCase,
  type RevisionInput,
} from '../../src/modules/storefronts/application/storefront-revisions.use-cases';
import { UploadStorefrontAssetUseCase } from '../../src/modules/storefronts/application/storefront-assets.use-cases';
import { CreateStorefrontUseCase } from '../../src/modules/storefronts/application/storefront.use-cases';
import { jpegWithLocation } from './evidence-files';
import type { ApplicationHarness } from './identity-harness';
import type { Person } from './organization-flows';

/** Content no rule refuses. */
export const STOREFRONT_CONTENT: RevisionInput = {
  tagline: 'Homes to rent and buy across Greater Accra',
  about:
    'We help families find long-term rentals and homes for sale in Accra, ' +
    'with viewings arranged on weekdays and Saturdays.',
  accentColour: '#1f6feb',
  logoAssetId: null,
  bannerAssetId: null,
};

/** A scanned asset of `kind`, uploaded through the use-case. Returns its id. */
export async function storefrontAsset(
  harness: ApplicationHarness,
  administrator: Person,
  organizationId: string,
  kind: StorefrontAssetKind = StorefrontAssetKind.Logo,
): Promise<string> {
  const asset = await harness.moduleRef
    .get(UploadStorefrontAssetUseCase)
    .execute(await administrator.subject(), organizationId, kind, jpegWithLocation());
  return asset.id;
}

/** Submits `content` and has `moderator` decide it. Returns the revision id. */
export async function reviewedRevision(
  harness: ApplicationHarness,
  administrator: Person,
  moderator: Person,
  organizationId: string,
  content: Partial<RevisionInput> = {},
  outcome: StorefrontReviewOutcome = StorefrontReviewOutcome.Approved,
): Promise<string> {
  const revision = await harness.moduleRef
    .get(SubmitStorefrontRevisionUseCase)
    .execute(await administrator.subject(), organizationId, {
      ...STOREFRONT_CONTENT,
      ...content,
    });
  await harness.moduleRef
    .get(DecideStorefrontRevisionUseCase)
    .execute(await moderator.subject(), revision.id, {
      outcome,
      reason:
        outcome === StorefrontReviewOutcome.Approved
          ? 'Meets the content standard.'
          : 'Makes a claim it cannot substantiate.',
    });
  return revision.id;
}

/**
 * A storefront at `slug`, its content approved by `moderator`: public, if
 * the organization meets the rest.
 */
export async function liveStorefront(
  harness: ApplicationHarness,
  administrator: Person,
  moderator: Person,
  organizationId: string,
  slug: string,
  content: Partial<RevisionInput> = {},
): Promise<string> {
  await harness.moduleRef
    .get(CreateStorefrontUseCase)
    .execute(await administrator.subject(), organizationId, slug);
  return reviewedRevision(harness, administrator, moderator, organizationId, content);
}
