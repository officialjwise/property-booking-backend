export { PropertiesModule } from './properties.module';
export {
  PropertyDirectory,
  type PropertyFacts,
  type UnitFacts,
} from './application/property-directory';
export {
  PropertyChangeHooks,
  type PropertyChange,
  type PropertyChangeHook,
  type PropertyPart,
  type UnitArchived,
  type UnitUpdated,
  type UnitArchivedHook,
} from './application/property-change-hooks';
export { fromNumeric } from './domain/property-model';
export type { PropertyEntity, UnitEntity } from './infrastructure/property.entities';
// Exported as values: the data source registry needs the constructors.
export { PROPERTIES_ENTITIES } from './infrastructure/property.entities';
export { PropertyGallery, type GalleryPhoto } from './application/property-image.use-cases';
