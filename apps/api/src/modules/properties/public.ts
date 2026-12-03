/** The properties module's public surface: who owns a property. */
export { PropertiesModule } from './properties.module';
export { PropertyDirectory } from './application/property-directory';
// Exported as values: the data source registry needs the constructors.
export { PROPERTIES_ENTITIES } from './infrastructure/property.entities';
