import {
  ListingIntent,
  PropertyType,
  VerificationSubjectType,
  type CreatePropertyRequest,
} from '@officialjwise/property-booking-contracts';
import { CreatePropertyUseCase } from '../../src/modules/properties/application/property.use-cases';
import { ListUnitsUseCase } from '../../src/modules/properties/application/unit.use-cases';
import { authorityWorld, grantedMandate, type AuthorityWorld } from './authority-flows';
import type { ApplicationHarness } from './identity-harness';
import { approve, submittedCase } from './verification-flows';

/** A described single dwelling in Accra. */
export const DWELLING: CreatePropertyRequest = {
  type: PropertyType.SingleDwelling,
  address: {
    streetLine: '14 Liberation Road',
    locality: 'Airport Residential Area',
    administrativeArea: 'Greater Accra',
    country: 'GH',
    nationalAddressCode: 'GA-183-8164',
  },
  coordinates: { latitude: 5.603717, longitude: -0.186964 },
  timeZone: 'Africa/Accra',
};

export interface CatalogueWorld extends AuthorityWorld {
  /** A described single dwelling the owner owns, its ownership verified. */
  readonly dwellingId: string;
  /** The dwelling's one unit. */
  readonly dwellingUnitId: string;
  /** The owner's mandate to the agency over the dwelling: sale, long-term rent and short stay. */
  readonly mandateId: string;
}

/**
 * Phase 2's authority world, plus what the catalogue needs: a described
 * property with its ownership verified, and an accepted mandate over it, so
 * the owner and the agency can each list it.
 */
export async function catalogueWorld(harness: ApplicationHarness): Promise<CatalogueWorld> {
  const world = await authorityWorld(harness);
  const dwelling = await harness.moduleRef
    .get(CreatePropertyUseCase)
    .execute(await world.owner.subject(), world.ownerOrganization, DWELLING);
  const ownershipCase = await submittedCase(
    harness,
    world.owner,
    world.ownerOrganization,
    VerificationSubjectType.PropertyAuthority,
    dwelling.id,
  );
  await approve(harness, world.officer, ownershipCase);
  const [unit] = (
    await harness.moduleRef
      .get(ListUnitsUseCase)
      .execute(await world.owner.subject(), dwelling.id, {})
  ).items;
  const mandateId = await grantedMandate(
    harness,
    { ...world, propertyId: dwelling.id },
    {
      intents: [ListingIntent.Sale, ListingIntent.LongTermRent, ListingIntent.ShortStay],
      isExclusive: false,
    },
  );
  return { ...world, dwellingId: dwelling.id, dwellingUnitId: unit!.id, mandateId };
}
