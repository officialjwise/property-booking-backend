import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { IdentityModule } from '@/modules/identity/public';
import { ListingsModule } from '@/modules/listings/public';
import { MandatesModule } from '@/modules/mandates/public';
import { ModerationModule } from '@/modules/moderation/public';
import { OrganizationsModule } from '@/modules/organizations/public';
import { VerificationModule } from '@/modules/verification/public';
import {
  PublicStorefrontsController,
  StorefrontContentStandardController,
  StorefrontReviewsController,
  StorefrontsController,
} from './api/storefronts.controller';
import {
  AddStorefrontContentStandardUseCase,
  GetStorefrontContentStandardUseCase,
  StorefrontContentStandards,
} from './application/content-standards';
import {
  GetPublicStorefrontUseCase,
  ListStorefrontListingsUseCase,
  ServePublicStorefrontAssetUseCase,
} from './application/public-storefront.use-cases';
import {
  ServeStorefrontAssetUseCase,
  UploadStorefrontAssetUseCase,
} from './application/storefront-assets.use-cases';
import {
  DecideStorefrontRevisionUseCase,
  ListStorefrontReviewsUseCase,
  SubmitStorefrontRevisionUseCase,
} from './application/storefront-revisions.use-cases';
import { StorefrontVisibility } from './application/storefront-visibility';
import {
  ChangeStorefrontSlugUseCase,
  CreateStorefrontUseCase,
  GetStorefrontUseCase,
} from './application/storefront.use-cases';

/**
 * Storefronts (ADS-001 to ADS-006): an organization's public page, its slug,
 * its moderated branding and content, and the content standard its claims
 * are screened against. Whether a storefront is public is the publish
 * gate's organization conditions and its own, read on every request. It
 * reaches no partner and feeds no index.
 */
@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    IdentityModule,
    ListingsModule,
    MandatesModule,
    ModerationModule,
    OrganizationsModule,
    VerificationModule,
  ],
  controllers: [
    StorefrontsController,
    PublicStorefrontsController,
    StorefrontReviewsController,
    StorefrontContentStandardController,
  ],
  providers: [
    StorefrontVisibility,
    StorefrontContentStandards,
    GetStorefrontContentStandardUseCase,
    AddStorefrontContentStandardUseCase,
    CreateStorefrontUseCase,
    ChangeStorefrontSlugUseCase,
    GetStorefrontUseCase,
    UploadStorefrontAssetUseCase,
    ServeStorefrontAssetUseCase,
    SubmitStorefrontRevisionUseCase,
    ListStorefrontReviewsUseCase,
    DecideStorefrontRevisionUseCase,
    GetPublicStorefrontUseCase,
    ListStorefrontListingsUseCase,
    ServePublicStorefrontAssetUseCase,
  ],
})
export class StorefrontsModule {}
