/**
 * The identity module's public surface. Other modules reach accounts through
 * the authorization subject, not through identity's tables, so very little is
 * exported here.
 */
export { IdentityModule } from './identity.module';
export { AccessTokenGuard } from './api/access-token.guard';
export { IdentityEvent } from './application/notifications/identity-events';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata.
export { IDENTITY_ENTITIES } from './infrastructure/entities/identity-entities';
// Local development only: the seed runner refuses production.
export { IDENTITY_SEED, seedIdentity } from './identity.seed';
