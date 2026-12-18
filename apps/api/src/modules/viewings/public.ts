/**
 * The viewings module's public surface. Live tracking is bounded by a
 * viewing: it reads the task through the directory and learns of every
 * change through the hooks, in the transaction that made it.
 */
export { ViewingsModule } from './viewings.module';
// Viewings waiting on an answer, for a dashboard's badges.
export { ViewingCounts } from './application/viewing-counts';
export {
  ViewingDirectory,
  ViewingTaskHooks,
  type ViewingTaskChange,
  type ViewingTaskFacts,
  type ViewingTaskHook,
} from './application/viewing-support';
// Exported as values: the data source registry needs the constructors.
export { VIEWINGS_ENTITIES } from './infrastructure/viewing.entities';
