/**
 * The analytics module's public surface: the module, and the recorder, for
 * the tests that deliver the outbox to it. Nothing else reads an analytics
 * event but this module's use-cases.
 */
export { AnalyticsModule } from './analytics.module';
export { AnalyticsRecorder } from './application/analytics-recorder';
// Exported as values: the data source registry needs the constructors.
export { ANALYTICS_ENTITIES } from './infrastructure/analytics.entities';
