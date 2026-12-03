import { Module } from '@nestjs/common';
import { VerificationModule } from '@/modules/verification/public';
import { PropertyDirectory } from './application/property-directory';

/**
 * Properties, as far as phase 2 needs them: identity and ownership. The full
 * catalogue (address, coordinates, time zone, type, units, listings, media)
 * is phase 3's, and extends this module rather than replacing it.
 */
@Module({
  imports: [VerificationModule],
  providers: [PropertyDirectory],
  exports: [PropertyDirectory],
})
export class PropertiesModule {}
