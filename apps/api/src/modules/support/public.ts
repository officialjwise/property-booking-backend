/**
 * The support module's public surface. Nothing outside it reads a case.
 */
export { SupportModule } from './support.module';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata.
export { SUPPORT_ENTITIES } from './infrastructure/support.entities';
