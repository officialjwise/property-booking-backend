/**
 * The storefronts module's public surface. Nothing else reads a storefront:
 * it is a public page, served by this module alone. How many revisions await
 * review is all that leaves it.
 */
export { StorefrontsModule } from './storefronts.module';
export { storefrontReviewsWaiting } from './application/storefront-reviews-waiting';
// Exported as values: the data source registry needs the constructors.
export { STOREFRONTS_ENTITIES } from './infrastructure/storefront.entities';
