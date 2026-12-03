/**
 * The search module's public surface. Nothing reads search's tables but
 * search: other modules reach it only through the events it follows and the
 * hooks it registers.
 */
export { SearchModule } from './search.module';
// Exported as values: the data source registry needs the constructors.
export { SEARCH_ENTITIES } from './infrastructure/search.entities';
