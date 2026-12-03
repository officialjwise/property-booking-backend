/**
 * The tracking module's public surface. Nothing outside reads a position:
 * other modules end sessions through their own hooks, which this module
 * registers on.
 */
export { TrackingModule } from './tracking.module';
// Exported as values: the data source registry needs the constructors.
export { TRACKING_ENTITIES } from './infrastructure/tracking.entities';
