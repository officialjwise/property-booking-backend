import { Module } from '@nestjs/common';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { VerificationModule } from '@/modules/verification/public';
import { PropertiesController } from './api/properties.controller';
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
  imports: [AuditModule, AuthorizationModule, VerificationModule],
  controllers: [PropertiesController],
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
  ],
  exports: [PropertyDirectory, PropertyChangeHooks],
})
export class PropertiesModule {}
