/**
 * The moderation module's public surface: the registry through which other
 * modules make their content reportable, the question every public surface
 * asks before serving content (is it taken down), and the events it
 * publishes when a take-down or an appeal is decided.
 *
 * Moderation holds no identity evidence, payment details or locations, and
 * imports no module that does (SRS 3.1, INV-D7).
 */
export { ModerationModule } from './moderation.module';
export { ModerationQueries } from './application/moderation-queries';
export { appealsWaiting, moderationWaiting } from './application/moderation-waiting';
export { TakedownHooks, type TakedownHook, type TakenDown } from './application/takedown-hooks';
export { lockContent } from './application/moderation-support';
export {
  MODERATION_AGGREGATE,
  ModerationEvent,
  ModeratedContentRegistry,
  type AppealDecidedPayload,
  type ContentResolver,
  type ContentTakenDownPayload,
  type ModeratedContent,
} from './application/moderation-support';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata. Every one is organization-owned
// and reachable only as the lint rule allows.
export { MODERATION_ENTITIES } from './infrastructure/moderation.entities';
