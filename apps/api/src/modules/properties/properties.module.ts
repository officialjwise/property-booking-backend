import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { VerificationModule } from '@/modules/verification/public';
import { IdentityModule } from '@/modules/identity/public';
import { PropertiesController } from './api/properties.controller';
import { PropertyImagesController } from './api/property-images.controller';
import {
  AddPropertyImageUseCase,
  GetPropertyImageUseCase,
  ListPropertyImagesUseCase,
  PropertyGallery,
  RemovePropertyImageUseCase,
  ServePropertyImageUseCase,
} from './application/property-image.use-cases';
import { PropertyChangeHooks } from './application/property-change-hooks';
import { PropertyDirectory } from './application/property-directory';
import {
  ArchivePropertyUseCase,
  CreatePropertyUseCase,
  GetPropertyUseCase,
  ListPropertiesUseCase,
  UpdatePropertyUseCase,
} from './application/property.use-cases';
import {
  ArchiveUnitUseCase,
  CreateUnitUseCase,
  GetUnitUseCase,
  ListUnitsUseCase,
  UpdateUnitUseCase,
} from './application/unit.use-cases';

/**
 * Properties and units (PROP-001 to PROP-009): the physical fact at an
 * address, and what inventory attaches to. Phase 2 made this module for a
 * property's identity and ownership; phase 3 extends it with the model.
 */
@Module({
  imports: [AuditModule, AuthorizationModule, VerificationModule, IdentityModule],
  controllers: [PropertiesController, PropertyImagesController],
  providers: [
    PropertyDirectory,
    PropertyChangeHooks,
    CreatePropertyUseCase,
    UpdatePropertyUseCase,
    ArchivePropertyUseCase,
    GetPropertyUseCase,
    ListPropertiesUseCase,
    CreateUnitUseCase,
    UpdateUnitUseCase,
    ArchiveUnitUseCase,
    GetUnitUseCase,
    ListUnitsUseCase,
    AddPropertyImageUseCase,
    ListPropertyImagesUseCase,
    GetPropertyImageUseCase,
    ServePropertyImageUseCase,
    RemovePropertyImageUseCase,
    PropertyGallery,
  ],
  exports: [PropertyDirectory, PropertyChangeHooks, PropertyGallery],
})
export class PropertiesModule {}
