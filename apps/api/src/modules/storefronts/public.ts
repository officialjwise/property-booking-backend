/**
 * The storefronts module's public surface. Nothing else reads a storefront:
 * it is a public page, served by this module alone.
 */
export { StorefrontsModule } from './storefronts.module';
// Exported as values: the data source registry needs the constructors.
export { STOREFRONTS_ENTITIES } from './infrastructure/storefront.entities';
